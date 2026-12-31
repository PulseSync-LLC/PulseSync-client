import { randomBytes } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'

import { promises as fs } from 'original-fs'

import { t } from '../../shared/i18n'
import logger from '../../shared/logger'
import { nativePatchWindowsIntegrity } from '../nativeModules'
import { getState } from '../state'
import { AsarPatcher, isMac, isWindows } from '../utils/appUtils'
import { readInstalledAsarChecksum } from './integrity'
import { ensureBackup, type Paths, resolveBasePaths } from './mod-files'
import { validateUnpackedArtifactInWorker } from './network/artifactWorkerClient'
import { sha256File } from './network/helpers'

const JOURNAL_KEY = 'app.modInstallation'
const State = getState()
const targets = (paths: Paths) => ({
    backup: paths.backupAsar,
    asar: paths.modAsar,
    unpacked: `${paths.modAsar}.unpacked`,
    version: join(paths.music, 'version.bin'),
    exe: resolve(paths.music, '..', 'Яндекс Музыка.exe'),
})

type Artifact = keyof ReturnType<typeof targets>
type InstallJournal = {
    id: string
    modAsar: string
    phase: 'preparing' | 'replacing' | 'signing' | 'saving' | 'complete'
    previousMod?: Record<string, unknown>
    previousExeChecksum?: string
    previousPlistChecksum?: string
    replacements: Array<{ artifact: Artifact; existed: boolean }>
}

type StagedInstall = {
    mod: Record<string, unknown> & { checksum: string }
    musicVersion?: string
    replaceUnpacked: boolean
}

function workspace(paths: Paths, id: string) {
    // Keep rename operations on the target volume. On macOS, never include the staging area in the signed bundle.
    const root = isMac() && paths.modAsar === paths.defaultAsar ? resolve(paths.music, '../../..') : dirname(paths.modAsar)
    const directory = join(root, `.pulsesync-${id}`)
    const live = targets(paths)
    const next = (key: Artifact) => join(directory, basename(live[key]))
    const previous = (key: Artifact) => join(directory, `previous-${key}`)
    return { directory, live, next, previous }
}

async function exists(file: string): Promise<boolean> {
    try {
        const stats = await fs.lstat(file)
        if (stats.isSymbolicLink()) throw new Error(`Unexpected link in mod installation: ${file}`)
        return true
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
    }
}

function recordPhase(journal: InstallJournal, phase: InstallJournal['phase']): void {
    State.set(JOURNAL_KEY, { ...journal, phase })
    journal.phase = phase
}

async function signMacBundle(paths: Paths): Promise<void> {
    const patcher = new AsarPatcher(resolve(paths.music, '..', '..'))
    if (!(await patcher.patch(undefined, false))) throw new Error(t('main.modNetwork.patchError'))
}

async function finishTransaction(paths: Paths, journal: InstallJournal, source: 'install' | 'recovery'): Promise<void> {
    if (paths.modAsar !== journal.modAsar || !/^[a-f0-9]{16}$/u.test(journal.id)) throw new Error('Mod installation path changed during recovery')
    const { directory, live, next, previous } = workspace(paths, journal.id)
    if (journal.phase !== 'preparing' && journal.phase !== 'complete') {
        if (!(await exists(directory))) {
            if (source === 'install') {
                // Preserve the original failure and keep Music closed until the next recovery attempt.
                logger.modManager.warn('Mod rollback workspace disappeared during installation', { phase: journal.phase })
                return
            }
            // An unmounted volume can leave an empty mount point. Require an archive on the target volume.
            if (!(await exists(live.asar)) && !(await exists(live.backup))) throw new Error(t('main.events.yandexNotFound'))
            if (journal.previousExeChecksum && !(await exists(live.exe)))
                throw new Error(t('main.modFiles.asarNotFound', { name: basename(live.exe) }))
            // The volume may have come back during the checks. Only discard the journal if rollback is still impossible.
            if (!(await exists(directory))) {
                logger.modManager.warn('Discarding stale mod installation journal without a rollback workspace', { phase: journal.phase })
                State.delete(JOURNAL_KEY)
                return
            }
        }
        // A crash may occur on either side of any rename. Moving the new file back to staging makes rollback itself resumable.
        for (const { artifact, existed } of journal.replacements.toReversed()) {
            if (!Object.hasOwn(live, artifact)) throw new Error('Unknown mod rollback target')
            const saved = previous(artifact)
            const staged = next(artifact)
            const target = live[artifact]
            if (existed && !(await exists(saved))) {
                if (!(await exists(target))) throw new Error(`Missing previous mod file: ${target}`)
                continue
            }
            if (await exists(target)) {
                if (await exists(staged)) {
                    if (existed) throw new Error(`Mod file changed during rollback: ${target}`)
                    continue
                }
                await fs.rename(target, staged)
            }
            if (existed) await fs.rename(saved, target)
        }
        if (journal.previousExeChecksum && (await sha256File(live.exe)) !== journal.previousExeChecksum)
            throw new Error('Failed to restore executable integrity')
        if (
            isMac() &&
            journal.previousPlistChecksum &&
            (journal.phase === 'saving' || (await sha256File(paths.infoPlist)) !== journal.previousPlistChecksum)
        ) {
            await signMacBundle(paths)
        }
        if (journal.phase === 'saving') {
            if (journal.previousMod) State.set('mod', journal.previousMod)
            else State.delete('mod')
        }
        recordPhase(journal, 'complete')
    }
    try {
        await fs.rm(directory, { recursive: true, force: true })
        State.delete(JOURNAL_KEY)
    } catch (error) {
        logger.modManager.warn('Will retry cleanup of the mod installation workspace on startup', error)
    }
}

export function hasPendingModRecovery(): boolean {
    const journal: InstallJournal | undefined = State.get(JOURNAL_KEY)
    return Boolean(journal && journal.phase !== 'preparing' && journal.phase !== 'complete')
}

export async function recoverInterruptedModInstall(): Promise<void> {
    const journal: InstallJournal | undefined = State.get(JOURNAL_KEY)
    if (!journal) return
    logger.modManager.warn('Recovering interrupted mod installation', { phase: journal.phase })
    await finishTransaction(await resolveBasePaths(), journal, 'recovery')
}

export async function installModArtifacts(
    paths: Paths,
    prepare: (asar: string, unpacked: string) => Promise<StagedInstall | null>,
    beforeReplace: () => Promise<boolean>,
): Promise<boolean> {
    await recoverInterruptedModInstall()
    const journal: InstallJournal = { id: randomBytes(8).toString('hex'), modAsar: paths.modAsar, phase: 'preparing', replacements: [] }
    const { directory, live, next, previous } = workspace(paths, journal.id)
    await fs.mkdir(dirname(directory), { recursive: true })
    await fs.mkdir(directory)
    try {
        recordPhase(journal, 'preparing')
        const staged = await prepare(next('asar'), next('unpacked'))
        if (!staged) return false
        const { mod, musicVersion, replaceUnpacked } = staged
        if ((await readInstalledAsarChecksum(next('asar'))) !== mod.checksum) throw new Error(t('main.modNetwork.integrityError'))
        const complete = await validateUnpackedArtifactInWorker({
            asarPath: next('asar'),
            unpackedPath: replaceUnpacked ? next('unpacked') : live.unpacked,
        })
        // Legacy ASARs without per-file hashes require a verified unpacked archive.
        if (replaceUnpacked && !complete && !mod.unpackedChecksum) throw new Error(t('main.modNetwork.integrityError'))

        const artifacts: Artifact[] = []
        if (!(await exists(live.backup))) {
            await ensureBackup({ ...paths, backupAsar: next('backup') })
            artifacts.push('backup')
        }
        artifacts.push('asar')
        if (replaceUnpacked) artifacts.push('unpacked')
        if (musicVersion) {
            await fs.writeFile(next('version'), musicVersion)
            artifacts.push('version')
        }
        let nextExeChecksum: string | undefined
        if (isWindows() && paths.modAsar === paths.defaultAsar) {
            // Patch a private copy. A failed patch must never trigger a music reinstall or modify the live executable.
            await fs.copyFile(live.exe, next('exe'))
            journal.previousExeChecksum = await sha256File(next('exe'))
            nativePatchWindowsIntegrity(next('exe'), next('asar'))
            nextExeChecksum = await sha256File(next('exe'))
            artifacts.push('exe')
        }
        if (!(await beforeReplace())) return false
        if (journal.previousExeChecksum && (await sha256File(live.exe)) !== journal.previousExeChecksum)
            throw new Error('Yandex Music executable changed during mod installation')
        journal.previousMod = State.get('mod')
        for (const artifact of artifacts) journal.replacements.push({ artifact, existed: await exists(live[artifact]) })
        recordPhase(journal, 'replacing')
        for (const { artifact, existed } of journal.replacements) {
            if (existed) await fs.rename(live[artifact], previous(artifact))
            await fs.rename(next(artifact), live[artifact])
        }
        if ((await readInstalledAsarChecksum(live.asar)) !== mod.checksum || (nextExeChecksum && (await sha256File(live.exe)) !== nextExeChecksum))
            throw new Error(t('main.modNetwork.integrityError'))
        await validateUnpackedArtifactInWorker({ asarPath: live.asar, unpackedPath: live.unpacked, installed: true })
        if (isMac() && paths.modAsar === paths.defaultAsar) {
            journal.previousPlistChecksum = await sha256File(paths.infoPlist)
            recordPhase(journal, 'signing')
            await signMacBundle(paths)
        }
        recordPhase(journal, 'saving')
        State.set('mod', mod)
        recordPhase(journal, 'complete')
        return true
    } finally {
        await finishTransaction(paths, journal, 'install')
    }
}
