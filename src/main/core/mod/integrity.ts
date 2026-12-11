import { setTimeout as delay } from 'node:timers/promises'

import * as fs from 'original-fs'
import { dirname } from 'path'

import logger from '../../shared/logger'
import { getState } from '../state'
import { isModIntegrityBypassed } from './integrityExperiment'
import { resolveBasePaths } from './mod-files'
import { ArtifactWorkerError, hashArtifactInWorker, validateUnpackedArtifactInWorker } from './network/artifactWorkerClient'

import type { DesktopStateSnapshot } from '@common/desktopApi/contract'
import type { ModIntegrityStatus } from '@common/types/modIntegrity'

const State = getState()
const SHA256_PATTERN = /^[a-f0-9]{64}$/i
const CHECK_ATTEMPTS = 3
const CHECK_RETRY_DELAY_MS = 250

type ModificationReason = 'checksum-mismatch' | 'asar-missing' | 'unpacked-mismatch'
export type ModIntegrityResult =
    | { ok: true; status: 'VALID' }
    | { ok: false; status: 'MODIFIED'; reason: ModificationReason }
    | { ok: false; status: 'NOT_INSTALLED'; reason: 'mod-not-installed' }
    | { ok: false; status: 'UPDATING'; reason: 'mod-updating' }
    | {
          ok: false
          status: 'UNAVAILABLE'
          reason: 'checksum-missing' | 'asar-unavailable' | 'asar-changed' | 'unpacked-unavailable' | 'unpacked-hash-missing' | 'install-path-changed'
      }

let cachedChecksum: { fingerprint: string; checksum: string } | null = null
let pendingVerification: { epoch: number; promise: Promise<ModIntegrityResult> } | null = null
let installedModMutationCount = 0
let installedModMutationEpoch = 0
let integrityStatus: ModIntegrityStatus = 'UNKNOWN'
let confirmedModification: ModificationReason | null = null
let reportedModBlock = false
const modificationListeners = new Set<(reason: ModificationReason) => void>()
const modBlockListeners = new Set<() => void>()

export function normalizeAsarChecksum(value: unknown): string | null {
    return typeof value === 'string' && SHA256_PATTERN.test(value.trim()) ? value.trim().toLowerCase() : null
}

function invalidateInstalledModVerification(): void {
    installedModMutationEpoch += 1
    cachedChecksum = null
    pendingVerification = null
    integrityStatus = isInstalledModMutationInProgress() ? 'UPDATING' : 'UNKNOWN'
}

export const isInstalledModMutationInProgress = (): boolean => installedModMutationCount > 0

export function beginInstalledModMutation(): () => void {
    installedModMutationCount += 1
    invalidateInstalledModVerification()
    let finished = false
    return () => {
        if (finished) return
        finished = true
        installedModMutationCount -= 1
        invalidateInstalledModVerification()
    }
}

export function onInstalledModModified(listener: (reason: ModificationReason) => void): () => void {
    modificationListeners.add(listener)
    return () => {
        modificationListeners.delete(listener)
    }
}

export const getConfirmedModModification = (): ModificationReason | null => confirmedModification

export function onInstalledModBlocked(listener: () => void): () => void {
    modBlockListeners.add(listener)
    return () => {
        modBlockListeners.delete(listener)
    }
}

export function notifyInstalledModBlocked(): void {
    if (!confirmedModification || reportedModBlock || isInstalledModMutationInProgress() || !modBlockListeners.size) return
    reportedModBlock = true
    for (const listener of modBlockListeners) listener()
}

function getInstalledModSnapshot(): Record<string, unknown> {
    const mod = State.get('mod')
    return mod && typeof mod === 'object' && !Array.isArray(mod) ? structuredClone(mod) : {}
}

async function getFileFingerprint(filePath: string): Promise<string> {
    const stats = await fs.promises.stat(filePath, { bigint: true })
    if (!stats.isFile()) throw Object.assign(new Error('ASAR is not a file'), { code: 'ASAR_NOT_FILE' })
    return [filePath, stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs, stats.birthtimeNs].join(':')
}

async function hashAsar(filePath: string): Promise<string> {
    const { checksum } = await hashArtifactInWorker({ filePath })
    const normalized = normalizeAsarChecksum(checksum)
    if (!normalized) throw new Error('Artifact worker returned an invalid ASAR checksum')
    return normalized
}

export async function readInstalledAsarChecksum(filePath: string): Promise<string> {
    const epoch = installedModMutationEpoch
    for (let attempt = 1; attempt <= CHECK_ATTEMPTS; attempt++) {
        const before = await getFileFingerprint(filePath)
        const checksum = await hashAsar(filePath)
        const after = await getFileFingerprint(filePath)
        if (epoch !== installedModMutationEpoch) throw new Error('Installed mod changed while calculating ASAR checksum')
        if (before === after) return checksum
        logger.modManager.warn('ASAR changed while calculating checksum', { attempt, filePath })
        if (attempt < CHECK_ATTEMPTS) await delay(CHECK_RETRY_DELAY_MS)
    }
    throw new Error('ASAR did not stabilize while calculating checksum')
}

const asarChanged: ModIntegrityResult = { ok: false, status: 'UNAVAILABLE', reason: 'asar-changed' }
const notInstalled: ModIntegrityResult = { ok: false, status: 'NOT_INSTALLED', reason: 'mod-not-installed' }
const updating: ModIntegrityResult = { ok: false, status: 'UPDATING', reason: 'mod-updating' }

async function verifyInstalledFiles(snapshot: Record<string, unknown>): Promise<ModIntegrityResult> {
    const { modAsar } = await resolveBasePaths()
    const changedPath = Boolean(snapshot.asarPath && snapshot.asarPath !== modAsar)
    let fingerprint: string
    try {
        fingerprint = await getFileFingerprint(modAsar)
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ASAR_NOT_FILE') throw error
        if (changedPath) return notInstalled
        // A missing installation directory can also mean the volume is offline.
        if (code === 'ENOENT' && !(await fs.promises.stat(dirname(modAsar))).isDirectory()) throw error
        try {
            await getFileFingerprint(modAsar)
            return asarChanged
        } catch (secondError) {
            if ((secondError as NodeJS.ErrnoException).code !== code) return asarChanged
        }
        return { ok: false, status: 'MODIFIED', reason: 'asar-missing' }
    }

    const expectedChecksum = normalizeAsarChecksum(snapshot.checksum)
    if (!expectedChecksum) return { ok: false, status: 'UNAVAILABLE', reason: 'checksum-missing' }
    const actualChecksum = cachedChecksum?.fingerprint === fingerprint ? cachedChecksum.checksum : await hashAsar(modAsar)
    if (fingerprint !== (await getFileFingerprint(modAsar))) return asarChanged
    cachedChecksum = { fingerprint, checksum: actualChecksum }
    if (expectedChecksum !== actualChecksum) {
        return changedPath
            ? { ok: false, status: 'UNAVAILABLE', reason: 'install-path-changed' }
            : { ok: false, status: 'MODIFIED', reason: 'checksum-mismatch' }
    }

    let result: ModIntegrityResult
    try {
        const complete = await validateUnpackedArtifactInWorker({
            asarPath: modAsar,
            unpackedPath: `${modAsar}.unpacked`,
            installed: true,
        })
        result =
            complete === true
                ? { ok: true, status: 'VALID' }
                : { ok: false, status: 'UNAVAILABLE', reason: complete === false ? 'unpacked-hash-missing' : 'unpacked-unavailable' }
    } catch (error) {
        const code = error instanceof ArtifactWorkerError ? error.code : undefined
        if (code === 'UNPACKED_CHANGED') return asarChanged
        if (code === 'INSTALLED_UNPACKED_MISMATCH') {
            logger.modManager.warn('Installed unpacked file does not match ASAR', error)
            result = { ok: false, status: 'MODIFIED', reason: 'unpacked-mismatch' }
        } else {
            result = { ok: false, status: 'UNAVAILABLE', reason: 'unpacked-unavailable' }
        }
    }

    return fingerprint === (await getFileFingerprint(modAsar)) ? result : asarChanged
}

async function verifyInstalledMod(epoch: number): Promise<ModIntegrityResult> {
    if (epoch !== installedModMutationEpoch) return isInstalledModMutationInProgress() ? updating : asarChanged
    const snapshot = getInstalledModSnapshot()
    const savePath = State.get('settings.modSavePath')
    const isCurrent = () =>
        epoch === installedModMutationEpoch &&
        State.get('settings.modSavePath') === savePath &&
        JSON.stringify(getInstalledModSnapshot()) === JSON.stringify(snapshot)

    let result: ModIntegrityResult = notInstalled
    if (snapshot.installed === true) {
        for (let attempt = 1; attempt <= CHECK_ATTEMPTS; attempt++) {
            result = await verifyInstalledFiles(snapshot).catch((): ModIntegrityResult => ({
                ok: false,
                status: 'UNAVAILABLE',
                reason: 'asar-unavailable',
            }))
            if (!isCurrent()) return isInstalledModMutationInProgress() ? updating : asarChanged
            if (result.ok || result.reason !== 'asar-changed' || attempt === CHECK_ATTEMPTS) break
            await delay(CHECK_RETRY_DELAY_MS)
            if (!isCurrent()) return isInstalledModMutationInProgress() ? updating : asarChanged
        }
    }

    integrityStatus = result.status
    if (result.status === 'VALID' || result.status === 'NOT_INSTALLED') {
        confirmedModification = null
        reportedModBlock = false
    }
    if (result.status === 'MODIFIED' && confirmedModification !== result.reason) {
        confirmedModification = result.reason
        for (const listener of modificationListeners) listener(result.reason)
    }
    return result
}

export async function verifyInstalledModIntegrity(): Promise<ModIntegrityResult> {
    if (isInstalledModMutationInProgress()) return updating
    if (pendingVerification?.epoch !== installedModMutationEpoch) {
        const epoch = installedModMutationEpoch
        // Start on a microtask so subscribers always see the pending verification.
        integrityStatus = 'CHECKING'
        pendingVerification = { epoch, promise: Promise.resolve().then(() => verifyInstalledMod(epoch)) }
    }
    const pending = pendingVerification
    try {
        return await pending.promise
    } finally {
        if (pendingVerification === pending) {
            pendingVerification = null
            if (integrityStatus === 'CHECKING') integrityStatus = 'UNKNOWN'
        }
    }
}

export async function refreshInstalledModState(): Promise<DesktopStateSnapshot['mod']> {
    const result = await verifyInstalledModIntegrity()
    const blocked = confirmedModification !== null && !(await isModIntegrityBypassed())
    if (blocked) notifyInstalledModBlocked()
    const snapshot = getInstalledModSnapshot()
    if (
        integrityStatus === result.status &&
        (result.status === 'NOT_INSTALLED' ||
            (result.status === 'MODIFIED' && result.reason === 'asar-missing') ||
            (result.status === 'UNAVAILABLE' && result.reason === 'install-path-changed'))
    ) {
        snapshot.installed = false
    }
    return {
        ...snapshot,
        integrityStatus,
        integrityBlocked: blocked && confirmedModification !== null,
    }
}
