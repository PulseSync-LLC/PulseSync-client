import { randomUUID } from 'node:crypto'

import { app } from 'electron'

import * as fs from 'original-fs'
import path from 'path'

import { branch } from '@common/appConfig'

import logger from '../../shared/logger'
import { extractAddonArchiveInWorker } from '../addons/addonWorkerClient'
import { downloadAddonArchive } from '../addons/download'
import { getAuthToken, isCurrentAuthToken } from '../auth/session'
import mainHttpClient from '../http/client'
import { resolveAddonStableId } from './addonIdentity'
import { getAddonsRoot, resolveExistingDirectoryInsideBase, resolveExistingFileInsideBase } from './addonPaths'
import { listAddonMetadata } from './addonRegistry'

import type Addon from '@entities/addon/model/addon.interface'
import type { StoreAddon } from '@entities/addon/model/storeAddon.interface'

const recoveryAttempts = new Map<string, number>()
let recoveryAuthToken = ''
const webHostRecoveryInFlight = new Map<string, Promise<string>>()
const webHostRecoveryAttempts = new Map<string, number>()
const STORE_ID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const PACKAGE_HASH_PATTERN = /^[a-f0-9]{64}$/

type WebHostStoreMetadata = Pick<
    Addon,
    'id' | 'type' | 'installSource' | 'storeAddonId' | 'storeReleaseChannel' | 'version' | 'packageHash' | 'script'
> & {
    storeIdentityVerified?: string
}

type WebHostRecoveryCandidate = WebHostStoreMetadata & { storeAddonId: string; packageHash: string }

function isWebHostStoreIdentityRecoveryCandidate(addon: WebHostStoreMetadata): addon is WebHostRecoveryCandidate {
    return (
        addon.type === 'web-addon' &&
        addon.installSource === 'store' &&
        typeof addon.id === 'string' &&
        addon.id === addon.storeAddonId &&
        STORE_ID_PATTERN.test(addon.id) &&
        typeof addon.version === 'string' &&
        typeof addon.packageHash === 'string' &&
        PACKAGE_HASH_PATTERN.test(addon.packageHash) &&
        addon.storeIdentityVerified !== addon.packageHash
    )
}

function requestStoreReleases(authToken: string, ids: string[], releaseChannel: 'stable' | 'dev', resolveMetadataIds = false) {
    return mainHttpClient.post<{ ok?: boolean; addons?: StoreAddon[] }>('/extensions/updates', {
        authToken,
        headers: { 'x-pulsesync-channel': branch === 'dev' ? 'dev' : 'beta' },
        body: { ids, releaseChannel, ...(resolveMetadataIds ? { resolveMetadataIds } : {}) },
        timeoutMs: 15_000,
    })
}

async function recoverWebHostIdentity(addonPath: string, addon: WebHostRecoveryCandidate, authToken: string): Promise<string> {
    const channel = addon.storeReleaseChannel ?? 'stable'
    const response = await requestStoreReleases(authToken, [addon.storeAddonId], channel)
    if (!response.ok || response.data?.ok === false) throw new Error('STORE_IDENTITY_RECOVERY_FAILED')
    if (!isCurrentAuthToken(authToken)) return addon.id

    const publication = response.data?.addons?.find(item => item.id === addon.storeAddonId)
    const downloads = new Set<string>()
    for (const release of [publication?.currentRelease, ...(publication?.releases ?? [])]) {
        if (release?.version === addon.version && release.status === 'accepted' && release.downloadUrl) downloads.add(release.downloadUrl)
    }

    for (const url of downloads) {
        if (!isCurrentAuthToken(authToken)) return addon.id
        let tempDir = ''
        try {
            const downloadUrl = new URL(url)
            if (downloadUrl.protocol !== 'https:' || downloadUrl.username || downloadUrl.password) continue
            tempDir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'addon-identity-'))
            const archivePath = path.join(tempDir, 'release.zip')
            const stagingDir = path.join(tempDir, 'staging')
            await fs.promises.mkdir(stagingDir)
            await downloadAddonArchive(downloadUrl.href, archivePath, 15_000)
            // The old client preserved the archive hash even when it replaced the addon ID.
            const packageHash = await extractAddonArchiveInWorker(archivePath, stagingDir)
            if (packageHash !== addon.packageHash || !isCurrentAuthToken(authToken)) continue

            const archiveMetadata = JSON.parse(await fs.promises.readFile(path.join(stagingDir, 'metadata.json'), 'utf8')) as WebHostStoreMetadata
            const recoveredId = typeof archiveMetadata.id === 'string' ? archiveMetadata.id.trim() : ''
            if (archiveMetadata.type !== 'web-addon' || !recoveredId || recoveredId !== resolveAddonStableId({ id: recoveredId })) continue
            const archiveScript = archiveMetadata.script && resolveExistingFileInsideBase(stagingDir, archiveMetadata.script)
            if (!archiveScript) continue
            const originalScript = await fs.promises.readFile(archiveScript)

            const metadataPath = path.join(addonPath, 'metadata.json')
            if (
                !resolveExistingDirectoryInsideBase(getAddonsRoot(), addonPath) ||
                !fs.lstatSync(addonPath).isDirectory() ||
                !resolveExistingFileInsideBase(addonPath, 'metadata.json') ||
                !fs.lstatSync(metadataPath).isFile() ||
                !isCurrentAuthToken(authToken)
            )
                return addon.id

            const current = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as WebHostStoreMetadata
            if (
                current.type !== addon.type ||
                current.installSource !== addon.installSource ||
                current.id !== addon.id ||
                current.storeAddonId !== addon.storeAddonId ||
                current.version !== addon.version ||
                current.packageHash !== addon.packageHash ||
                (current.storeReleaseChannel ?? 'stable') !== channel
            )
                return addon.id
            const scriptPath = current.script && resolveExistingFileInsideBase(addonPath, current.script)
            if (!scriptPath || !fs.readFileSync(scriptPath).equals(originalScript)) return current.id

            const directoryName = path.basename(addonPath)
            if (
                recoveredId !== current.id &&
                listAddonMetadata().some(
                    other =>
                        other.directoryName !== directoryName &&
                        [other.id, other.directoryName, other.storeAddonId, other.name].some(value => value?.toLowerCase() === recoveredId),
                )
            )
                return current.id

            if (recoveredId === current.id) current.storeIdentityVerified = packageHash
            current.id = recoveredId
            const tempMetadataPath = path.join(addonPath, `.metadata-${randomUUID()}.tmp`)
            try {
                fs.writeFileSync(tempMetadataPath, JSON.stringify(current, null, 4), { encoding: 'utf8', flag: 'wx' })
                fs.renameSync(tempMetadataPath, metadataPath)
            } finally {
                fs.rmSync(tempMetadataPath, { force: true })
            }
            return recoveredId
        } catch (error) {
            logger.main.warn('Addons: failed to verify store WebHost addon archive', error instanceof Error ? error.message : String(error))
        } finally {
            if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
        }
    }

    return addon.id
}

export async function recoverWebHostStoreAddonIdentity(addonPath: string, addon: WebHostStoreMetadata): Promise<string> {
    if (!isWebHostStoreIdentityRecoveryCandidate(addon)) return addon.id

    const key = JSON.stringify([addonPath, addon.id, addon.version, addon.storeReleaseChannel ?? 'stable', addon.packageHash])
    const pending = webHostRecoveryInFlight.get(key)
    if (pending) return pending
    if (Date.now() - (webHostRecoveryAttempts.get(key) ?? 0) <= 60_000) return addon.id

    const recovery = (async () => {
        const authToken = await getAuthToken().catch(() => '')
        if (typeof authToken !== 'string' || !authToken) return addon.id
        webHostRecoveryAttempts.set(key, Date.now())

        try {
            return await recoverWebHostIdentity(addonPath, addon, authToken)
        } catch (error) {
            logger.main.warn('Addons: failed to recover original store WebHost addon ID', error)
            return addon.id
        }
    })().finally(() => webHostRecoveryInFlight.delete(key))
    webHostRecoveryInFlight.set(key, recovery)
    return recovery
}

export async function recoverStoreAddonIdentities(addons: Addon[]): Promise<void> {
    const authToken = await getAuthToken().catch(() => '')
    if (typeof authToken !== 'string' || !authToken) return
    if (authToken !== recoveryAuthToken) {
        recoveryAttempts.clear()
        recoveryAuthToken = authToken
    }

    await Promise.all(
        (['stable', 'dev'] as const).map(async channel => {
            const candidates = addons.filter(addon => {
                if (addon.installSource !== 'store' || addon.type === 'web-addon' || !addon.storeAddonId || addon.id !== addon.storeAddonId)
                    return false
                if ((addon.storeReleaseChannel ?? 'stable') !== channel) return false
                const key = JSON.stringify([addon.storeAddonId, addon.version, channel])
                return Date.now() - (recoveryAttempts.get(key) ?? 0) > 60_000
            })
            if (!candidates.length) return
            candidates.forEach(addon => recoveryAttempts.set(JSON.stringify([addon.storeAddonId, addon.version, channel]), Date.now()))

            try {
                const response = await requestStoreReleases(
                    authToken,
                    Array.from(new Set(candidates.map(addon => addon.storeAddonId!))),
                    channel,
                    true,
                )
                if (!response.ok || response.data?.ok === false) throw new Error('STORE_IDENTITY_RECOVERY_FAILED')
                if (!isCurrentAuthToken(authToken)) return

                for (const addon of candidates) {
                    const publication = response.data?.addons?.find(item => item.id === addon.storeAddonId)
                    const release = [publication?.currentRelease, ...(publication?.releases || [])].find(
                        item => item?.version === addon.version && item.status === 'accepted' && item.metadataId,
                    )
                    if (!release?.metadataId) continue
                    const metadataId = resolveAddonStableId({ id: release.metadataId })
                    const metadataPath = path.join(addon.path, 'metadata.json')
                    const current = JSON.parse(await fs.promises.readFile(metadataPath, 'utf8')) as Addon
                    if (current.id !== addon.id || current.storeAddonId !== addon.storeAddonId || current.version !== addon.version) continue
                    if (metadataId !== current.id) {
                        current.id = metadataId
                        await fs.promises.writeFile(metadataPath, JSON.stringify(current, null, 4), 'utf8')
                        addon.id = metadataId
                    }
                    recoveryAttempts.set(JSON.stringify([addon.storeAddonId, addon.version, channel]), Infinity)
                }
            } catch (error) {
                logger.main.warn('Addons: failed to recover original store addon IDs', error)
            }
        }),
    )
}
