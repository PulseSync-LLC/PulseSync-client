import { ipcMain } from 'electron'

import crypto from 'crypto'
import * as fs from 'original-fs'
import * as path from 'path'
import semver from 'semver'

import MainEvents from '../../../common/types/mainEvents'
import RendererEvents from '../../../common/types/rendererEvents'
import { HandleErrorsElectron } from '../../shared/handlers/handleErrorsElectron'
import { t } from '../../shared/i18n'
import logger from '../../shared/logger'
import { CACHE_DIR, TEMP_DIR } from '../constants/paths'
import { nativeRenameFile } from '../nativeModules'
import { requirePulseSyncNative } from '../nativeModules/pulsesyncNative'
import { getState } from '../state'
import { millisecondsSinceUiReady, runWhenUiReady } from '../uiReady'
import { canInstallIdleUpdate, closeMusicForIdleModUpdate, isUserIdle } from '../updater/idleUpdate'
import {
    copyFile,
    downloadYandexMusic,
    getInstalledYmMetadata,
    isLinux,
    isMac,
    isWindows,
    isYandexMusicRunning,
    launchYandexMusic,
} from '../utils/appUtils'
import { formatPkexecError, grantLinuxOwnershipWithPkexec, isLinuxAccessError } from '../utils/appUtils/elevation'
import { DownloadError, downloadToTempWithProgress, resetProgress, sendFailure, sendToRenderer, unlinkIfExists } from './download.helpers'
import { hasPendingModRecovery, installModArtifacts, recoverInterruptedModInstall } from './installTransaction'
import {
    beginInstalledModMutation,
    getConfirmedModModification,
    isInstalledModMutationInProgress,
    normalizeAsarChecksum,
    verifyInstalledModIntegrity,
} from './integrity'
import { ensureLinuxModPath, isCompressedArchiveLink, resolveBasePaths, restoreMacIntegrity, restoreWindowsIntegrity } from './mod-files'
import {
    cleanupModArtifacts,
    clearCacheOnVersionChange,
    clearModState,
    closeMusicIfRunning,
    fileExists,
    getModUpdatePreparationSignal,
    readChecksum,
    sendSuccessAfterLaunch,
    setProgressPercent,
    tryUseCacheOrDownload,
} from './mod-manager.helpers'
import { getModSourceSelection } from './modSource'
import { downloadAndExtractUnpacked } from './network'
import { ensureDir, isCachedArchiveValid, pruneCacheFiles } from './network/helpers'
import { fetchGithubBranchBuilds, getGithubModRelease, getModReleasesForSource } from './network/releaseCatalog'
import { getPulseSyncUserAgent } from './network/userAgent'

import type { ModReleaseEntry } from './network/releaseCatalog'
import type { ModDownloadFailure } from './network/types'
import type { DesktopInstallModRequest } from '@common/desktopApi/contract'
import type { BrowserWindow } from 'electron'

const State = getState()
const PROGRESS_ASAR_ONLY = { base: 0, scale: 0.95, resetOnComplete: false }
const PROGRESS_ASAR_WITH_UNPACKED = { base: 0, scale: 0.58, resetOnComplete: false }
const PROGRESS_UNPACKED = { base: 0.6, scale: 0.39, resetOnComplete: false }
const MOD_DOWNLOAD_FALLBACK_TYPES = new Set(['download_error', 'download_unpacked_error', 'checksum_mismatch', 'checksum_missing'])

type PreparedModUpdate = {
    asarPath: string
    identity: string
    request: DesktopInstallModRequest
    unpackedPath?: string
}

const getModUpdateIdentity = (request: DesktopInstallModRequest): string =>
    JSON.stringify([
        request.version,
        request.source || 'backend',
        request.channel || 'stable',
        request.branch || '',
        request.commit || '',
        request.link,
        request.checksum || '',
        request.unpackLink || '',
        request.unpackedChecksum || '',
    ])

const isUpdateForInstalledMod = (request: DesktopInstallModRequest): boolean => {
    const installedBranch = State.get('mod.sourceType') === 'branch'
    if (request.channel === 'branch') {
        if (!request.commit) return false
        return !installedBranch || State.get('mod.branch') !== request.branch || State.get('mod.commit') !== request.commit
    }
    if (installedBranch) return true
    const installedVersion = semver.valid(State.get('mod.version'))
    const nextVersion = semver.valid(request.version)
    return Boolean(installedVersion && nextVersion && semver.gt(nextVersion, installedVersion))
}

const getModUpdateCachePaths = (request: DesktopInstallModRequest) => {
    const identityHash = crypto.createHash('sha256').update(getModUpdateIdentity(request)).digest('hex')
    const asarKey = request.checksum || identityHash
    const unpackedExtension = request.unpackLink
        ? (() => {
              try {
                  return path.extname(new URL(request.unpackLink).pathname) || '.zip'
              } catch {
                  return '.zip'
              }
          })()
        : ''
    const unpackedKey = request.unpackedChecksum || identityHash

    return {
        asarPath: path.join(CACHE_DIR, `${asarKey}.asar`),
        unpackedPath: request.unpackLink ? path.join(CACHE_DIR, `${unpackedKey}${unpackedExtension}`) : undefined,
        unpackedExtension,
    }
}

const downloadModUpdateToCache = async (
    window: BrowserWindow,
    request: DesktopInstallModRequest,
    signal: AbortSignal,
    onFailure: (failure: ModDownloadFailure) => void,
): Promise<PreparedModUpdate | null> => {
    if (!normalizeAsarChecksum(request.checksum) || (request.unpackedChecksum && !normalizeAsarChecksum(request.unpackedChecksum))) {
        onFailure({ error: t('main.modNetwork.integrityError'), type: 'checksum_missing' })
        return null
    }
    const identity = getModUpdateIdentity(request)
    const { asarPath, unpackedPath, unpackedExtension } = getModUpdateCachePaths(request)
    const hasUnpacked = Boolean(request.unpackLink && unpackedPath)
    const tempAsarPath = path.join(TEMP_DIR, `mod-update-${process.pid}-${Date.now()}.asar.download`)
    const tempUnpackedPath = path.join(TEMP_DIR, `mod-update-unpacked-${process.pid}-${Date.now()}${unpackedExtension || '.download'}`)
    let stage: 'asar' | 'unpacked' = 'asar'

    try {
        await ensureDir(CACHE_DIR)
        const asarCached = await isCachedArchiveValid(asarPath, request.checksum)
        signal.throwIfAborted()
        if (asarCached) {
            setProgressPercent(window, hasUnpacked ? PROGRESS_ASAR_WITH_UNPACKED.scale : PROGRESS_ASAR_ONLY.scale, 'app.asar')
        } else {
            await downloadToTempWithProgress({
                window,
                signal,
                url: request.link,
                tempFilePath: tempAsarPath,
                expectedChecksum: request.checksum,
                userAgent: getPulseSyncUserAgent(),
                progressScale: hasUnpacked ? PROGRESS_ASAR_WITH_UNPACKED.scale : PROGRESS_ASAR_ONLY.scale,
                rejectUnauthorized: false,
                name: 'app.asar',
            })
            signal.throwIfAborted()
            await copyFile(tempAsarPath, asarPath)
            signal.throwIfAborted()
            await pruneCacheFiles(
                CACHE_DIR,
                asarPath,
                file => !signal.aborted && file.toLowerCase().endsWith('.asar'),
                'Failed to remove old asar cache:',
            )
        }

        if (request.unpackLink && unpackedPath) {
            signal.throwIfAborted()
            stage = 'unpacked'
            const unpackedCached = await isCachedArchiveValid(unpackedPath, request.unpackedChecksum)
            signal.throwIfAborted()
            if (unpackedCached) {
                setProgressPercent(window, PROGRESS_UNPACKED.base + PROGRESS_UNPACKED.scale, 'app.asar.unpacked')
            } else {
                await downloadToTempWithProgress({
                    window,
                    signal,
                    url: request.unpackLink,
                    tempFilePath: tempUnpackedPath,
                    expectedChecksum: request.unpackedChecksum,
                    userAgent: getPulseSyncUserAgent(),
                    progressBase: PROGRESS_UNPACKED.base,
                    progressScale: PROGRESS_UNPACKED.scale,
                    rejectUnauthorized: false,
                    name: 'app.asar.unpacked',
                })
                signal.throwIfAborted()
                await copyFile(tempUnpackedPath, unpackedPath)
                signal.throwIfAborted()
                await pruneCacheFiles(
                    CACHE_DIR,
                    unpackedPath,
                    file => !signal.aborted && file.toLowerCase().endsWith(unpackedExtension.toLowerCase()),
                    'Failed to remove old unpacked cache:',
                )
            }
        }

        signal.throwIfAborted()
        setProgressPercent(window, 1, hasUnpacked ? 'app.asar.unpacked' : 'app.asar')
        return { asarPath, identity, request, unpackedPath }
    } catch (error: any) {
        if (signal.aborted) return null
        logger.modManager.error('Failed to prepare mod update cache:', error)
        const type =
            error instanceof DownloadError && error.code === 'checksum_mismatch'
                ? 'checksum_mismatch'
                : stage === 'unpacked'
                  ? 'download_unpacked_error'
                  : 'download_error'
        onFailure({ error: error?.message || t('main.modDownload.networkError'), type })
        return null
    } finally {
        unlinkIfExists(tempAsarPath)
        unlinkIfExists(tempUnpackedPath)
    }
}

const isFallbackEligibleDownloadFailure = (failure: ModDownloadFailure | null): failure is ModDownloadFailure =>
    Boolean(failure && MOD_DOWNLOAD_FALLBACK_TYPES.has(failure.type))

async function canUpdateInstalledMod(): Promise<boolean> {
    const result = await verifyInstalledModIntegrity()
    return result.ok || (result.reason === 'unpacked-hash-missing' && getConfirmedModModification() === null)
}

const toInstallRequest = (release: ModReleaseEntry): DesktopInstallModRequest => ({
    version: release.modVersion,
    musicVersion: release.realMusicVersion,
    name: release.name,
    link: release.downloadUrl,
    unpackLink: release.downloadUnpackedUrl || undefined,
    unpackedChecksum: release.unpackedChecksum || undefined,
    checksum: release.checksum_v2 || undefined,
    shouldReinstall: release.shouldReinstall,
    source: release.source,
    channel: release.channel,
    branch: release.branch,
    commit: release.commit,
})

const resolveInstallRequest = async (request: DesktopInstallModRequest): Promise<DesktopInstallModRequest | null> => {
    const source = request.source === 'github' ? 'github' : 'backend'
    const releases = request.channel === 'branch' ? await fetchGithubBranchBuilds() : await getModReleasesForSource(source)
    const release = releases.find(entry =>
        entry.channel === 'branch'
            ? entry.branch === request.branch && entry.commit === request.commit && entry.modVersion === request.version
            : entry.modVersion === request.version,
    )
    const fallback = request.channel !== 'branch' && source === 'backend' && releases[0]?.source === 'github' ? releases[0] : null
    const official = release ?? fallback
    return official?.downloadUrl ? toInstallRequest(official) : null
}

clearCacheOnVersionChange()

export const modManager = (window: BrowserWindow): (() => Promise<boolean>) => {
    let preparedModUpdate: PreparedModUpdate | null = null
    let preparedRequestIdentity: string | null = null
    let queuedModUpdate: DesktopInstallModRequest | null = null
    let preparingModUpdate = false
    let preparingModUpdateIdentity: string | null = null
    let installingMod: 'manual' | 'automatic' | null = null
    let queuedManualInstall: DesktopInstallModRequest | null = null
    let lastAutomaticAttempt: string | null = null

    const discardPendingUpdate = () => {
        if (preparingModUpdateIdentity) resetProgress(window)
        queuedModUpdate = null
        queuedManualInstall = null
        preparingModUpdateIdentity = null
        preparedModUpdate = null
        preparedRequestIdentity = null
        lastAutomaticAttempt = null
    }

    const processModUpdateQueue = async () => {
        if (preparingModUpdate) return
        preparingModUpdate = true

        try {
            while (queuedModUpdate) {
                const requested = queuedModUpdate
                queuedModUpdate = null
                const signal = getModUpdatePreparationSignal()
                const requestedIdentity = getModUpdateIdentity(requested)
                preparingModUpdateIdentity = requestedIdentity

                sendToRenderer(window, RendererEvents.MOD_UPDATE_DOWNLOAD_STARTED, { version: requested.version })
                const request = await resolveInstallRequest(requested).catch(error => {
                    if (!signal.aborted) logger.modManager.warn('Could not resolve official mod update', error)
                    return null
                })
                if (signal.aborted) continue
                if (!request) {
                    sendFailure(window, { error: t('main.modManager.modVersionNotFoundByChecksum'), type: 'release_unavailable' })
                    continue
                }

                let primaryFailure: ModDownloadFailure | null = null
                let prepared = await downloadModUpdateToCache(window, request, signal, failure => {
                    primaryFailure = failure
                })

                if (signal.aborted) continue
                if (!prepared && request.source !== 'github' && isFallbackEligibleDownloadFailure(primaryFailure)) {
                    try {
                        logger.modManager.warn('Backend mod update preparation failed, trying GitHub fallback', primaryFailure)
                        const fallbackRelease = await getGithubModRelease()
                        if (!signal.aborted && fallbackRelease?.downloadUrl) {
                            prepared = await downloadModUpdateToCache(window, toInstallRequest(fallbackRelease), signal, failure => {
                                primaryFailure = failure
                            })
                        }
                    } catch (fallbackError) {
                        logger.modManager.error('GitHub fallback for mod update preparation failed', fallbackError)
                    }
                }

                if (signal.aborted || (queuedModUpdate && getModUpdateIdentity(queuedModUpdate) !== requestedIdentity)) {
                    continue
                }

                if (!prepared) {
                    sendFailure(window, primaryFailure ?? { error: t('main.modDownload.networkError'), type: 'download_error' })
                    continue
                }

                preparedModUpdate = prepared
                preparedRequestIdentity = requestedIdentity
                sendToRenderer(window, RendererEvents.MOD_UPDATE_READY, { release: prepared.request })
                resetProgress(window)
            }
        } finally {
            preparingModUpdate = false
            preparingModUpdateIdentity = null
        }
    }

    ipcMain.on(MainEvents.PREPARE_MOD_UPDATE, (_event, request: DesktopInstallModRequest) => {
        const signal = getModUpdatePreparationSignal()
        if (signal.aborted || installingMod || isInstalledModMutationInProgress()) return
        const replacingPreparation = Boolean(queuedModUpdate || preparingModUpdateIdentity || preparedModUpdate)
        if (!replacingPreparation && State.get('mod.installed') && !isUpdateForInstalledMod(request)) return
        const identity = getModUpdateIdentity(request)
        const currentPreparedUpdate = preparedModUpdate
        if (
            currentPreparedUpdate &&
            (currentPreparedUpdate.identity === identity || preparedRequestIdentity === identity) &&
            fileExists(currentPreparedUpdate.asarPath) &&
            (!currentPreparedUpdate.unpackedPath || fileExists(currentPreparedUpdate.unpackedPath))
        ) {
            sendToRenderer(window, RendererEvents.MOD_UPDATE_READY, { release: currentPreparedUpdate.request })
            return
        }
        if (preparingModUpdateIdentity === identity) return
        if (queuedModUpdate && getModUpdateIdentity(queuedModUpdate) === identity) return

        const shouldStartQueue = !queuedModUpdate && !preparingModUpdate
        signal.addEventListener('abort', discardPendingUpdate, { once: true })
        queuedModUpdate = request
        logger.modManager.info('Accepted PREPARE_MOD_UPDATE', { version: request.version, sinceUiReadyMs: millisecondsSinceUiReady() })
        if (shouldStartQueue) runWhenUiReady(() => void processModUpdateQueue())
    })

    ipcMain.handle(MainEvents.FIX_LINUX_MUSIC_PERMISSIONS, async () => {
        if (!isLinux()) {
            return { success: false, error: 'Linux only' }
        }
        try {
            const paths = await ensureLinuxModPath(await resolveBasePaths())
            const targets = Array.from(new Set([paths.music, path.dirname(paths.modAsar)].filter(Boolean))).map(target => path.resolve(target))
            const forbiddenTargets = new Set(['/', '/opt', '/home'])
            for (const target of targets) {
                if (forbiddenTargets.has(target)) {
                    throw new Error(`Refusing to change ownership for unsafe path: ${target}`)
                }
                await grantLinuxOwnershipWithPkexec(target)
            }
            return { success: true, targets }
        } catch (error: any) {
            logger.modManager.error('Failed to fix Linux permissions:', error)
            return {
                success: false,
                error: formatPkexecError(error),
            }
        }
    })

    const installMod = async (requested: DesktopInstallModRequest, automatic = false): Promise<void> => {
        if (installingMod) return
        if (isInstalledModMutationInProgress()) {
            if (!automatic) sendFailure(window, { error: t('main.modNetwork.patchError'), type: 'install_already_running' })
            return
        }
        installingMod = automatic ? 'automatic' : 'manual'
        let finishMutation = automatic ? undefined : beginInstalledModMutation()
        let wasClosed = false
        let installSucceeded = false
        try {
            const requestedIdentity = getModUpdateIdentity(requested)
            const prepared = preparedModUpdate
            const request =
                prepared && (prepared.identity === requestedIdentity || preparedRequestIdentity === requestedIdentity)
                    ? prepared.request
                    : automatic
                      ? null
                      : await resolveInstallRequest(requested)
            if (!request) {
                sendFailure(window, { error: t('main.modManager.modVersionNotFoundByChecksum'), type: 'release_unavailable' })
                return
            }
            const { unpackLink, unpackedChecksum, checksum, shouldReinstall } = request
            const requestIdentity = getModUpdateIdentity(request)
            const preparedArtifacts = preparedModUpdate?.identity === requestIdentity ? preparedModUpdate : null

            const sendInstallStarted = () =>
                sendToRenderer(window, RendererEvents.MOD_INSTALL_STARTED, {
                    isUpdate: Boolean(State.get('mod.installed') && State.get('mod.version')),
                    prepared: Boolean(preparedArtifacts),
                })
            if (!automatic) sendInstallStarted()

            if (!automatic && shouldReinstall && !State.get('settings.musicReinstalled') && isWindows()) {
                State.set('settings.musicReinstalled', true)
                await downloadYandexMusic('reinstall')
                return
            }

            const paths = await ensureLinuxModPath(await resolveBasePaths())
            if (automatic) {
                if (
                    !preparedArtifacts ||
                    paths.modAsar !== paths.defaultAsar ||
                    !fileExists(paths.backupAsar) ||
                    !fileExists(paths.modAsar) ||
                    !(await canUpdateInstalledMod()) ||
                    !(await isCachedArchiveValid(preparedArtifacts.asarPath, checksum)) ||
                    (unpackLink &&
                        (!unpackedChecksum ||
                            !preparedArtifacts.unpackedPath ||
                            !(await isCachedArchiveValid(preparedArtifacts.unpackedPath, unpackedChecksum)))) ||
                    preparedModUpdate !== preparedArtifacts ||
                    isInstalledModMutationInProgress()
                ) {
                    return
                }
                finishMutation = beginInstalledModMutation()
                lastAutomaticAttempt = requestIdentity
                sendInstallStarted()
            }

            const ymMetadata = await getInstalledYmMetadata()
            let finalProgressName = 'app.asar'

            if (isMac()) {
                try {
                    if (fileExists(paths.modAsar)) await copyFile(paths.modAsar, paths.modAsar)
                    await copyFile(paths.infoPlist, paths.infoPlist)
                } catch {
                    window.webContents.send(RendererEvents.REQUEST_MAC_PERMISSIONS)
                    return sendFailure(window, { error: t('main.modManager.fullDiskAccessRequired'), type: 'file_copy_error' })
                }
            }

            const beforeReplace = async (): Promise<boolean> => {
                if (!automatic) {
                    wasClosed = await closeMusicIfRunning(window)
                    return true
                }
                const closure = preparedModUpdate === preparedArtifacts ? await closeMusicForIdleModUpdate() : null
                wasClosed = closure?.wasRunning ?? false
                if (closure && isUserIdle() && preparedModUpdate === preparedArtifacts) return true
                lastAutomaticAttempt = null
                if (preparedModUpdate) sendToRenderer(window, RendererEvents.MOD_UPDATE_READY, { release: preparedModUpdate.request })
                resetProgress(window)
                return false
            }

            const applyReleaseArtifacts = async (
                release: DesktopInstallModRequest,
                onFailure: (failure: ModDownloadFailure) => void,
            ): Promise<boolean> => {
                if (release.unpackLink && typeof requirePulseSyncNative().validateAsarUnpacked !== 'function') {
                    logger.modManager.error('NATIVE_MODULE_UPDATE_REQUIRED: update pulsesyncNative before installing ASAR/unpacked artifacts')
                    onFailure({ error: t('main.modNetwork.patchError'), type: 'native_module_update_required' })
                    return false
                }
                const releaseChecksum = normalizeAsarChecksum(release.checksum)
                const unpackedChecksum = normalizeAsarChecksum(release.unpackedChecksum)
                if (!releaseChecksum || (release.unpackedChecksum && !unpackedChecksum)) {
                    onFailure({ error: t('main.modNetwork.integrityError'), type: 'checksum_missing' })
                    return false
                }
                const prepared = preparedArtifacts?.identity === getModUpdateIdentity(release) ? preparedArtifacts : null
                finalProgressName = release.unpackLink ? 'app.asar.unpacked' : 'app.asar'
                const progress = release.unpackLink ? PROGRESS_ASAR_WITH_UNPACKED : PROGRESS_ASAR_ONLY
                return await installModArtifacts(
                    paths,
                    async (asar, unpacked) => {
                        let expectedChecksum: string | null
                        const directory = path.dirname(asar)
                        const currentHash =
                            !automatic && !isCompressedArchiveLink(release.link) && fileExists(paths.modAsar)
                                ? await readChecksum(paths.modAsar)
                                : null
                        if (currentHash === releaseChecksum) {
                            await copyFile(paths.modAsar, asar)
                            expectedChecksum = releaseChecksum
                            setProgressPercent(window, progress.scale, 'app.asar')
                        } else {
                            expectedChecksum = await tryUseCacheOrDownload(
                                window,
                                prepared?.asarPath ?? path.join(CACHE_DIR, `${releaseChecksum}.asar`),
                                path.join(directory, 'asar.download'),
                                release.link,
                                asar,
                                releaseChecksum,
                                CACHE_DIR,
                                progress,
                                onFailure,
                                !automatic,
                            )
                            if (!expectedChecksum) return null
                        }

                        if (release.unpackLink) {
                            setProgressPercent(window, PROGRESS_UNPACKED.base, 'app.asar.unpacked')
                            const unpackedOk = await downloadAndExtractUnpacked(
                                window,
                                release.unpackLink,
                                path.join(directory, 'unpacked.download'),
                                path.join(directory, 'extract'),
                                unpacked,
                                unpackedChecksum ?? undefined,
                                CACHE_DIR,
                                PROGRESS_UNPACKED,
                                onFailure,
                                prepared?.unpackedPath,
                                !automatic,
                            )
                            if (!unpackedOk) return null
                        }

                        return {
                            replaceUnpacked: Boolean(release.unpackLink),
                            musicVersion: ymMetadata?.version ?? release.musicVersion,
                            mod: {
                                version: release.version,
                                musicVersion: ymMetadata?.version ?? '',
                                realMusicVersion: release.musicVersion ?? '',
                                name: release.name,
                                checksum: expectedChecksum,
                                releaseChecksum,
                                releaseSource: release.source ?? 'backend',
                                asarPath: paths.modAsar,
                                unpackedChecksum: unpackedChecksum ?? '',
                                installed: true,
                                sourceType: release.channel === 'branch' ? 'branch' : 'stable',
                                branch: release.channel === 'branch' ? release.branch || '' : '',
                                commit: release.channel === 'branch' ? release.commit || '' : '',
                            },
                        }
                    },
                    beforeReplace,
                )
            }

            let failure: ModDownloadFailure | null = null
            const recordFailure = (reason: ModDownloadFailure) => {
                failure = reason
            }
            let installed = await applyReleaseArtifacts(request, recordFailure)
            if (!installed && !automatic && request.source !== 'github' && isFallbackEligibleDownloadFailure(failure)) {
                logger.modManager.warn('Backend mod download failed, trying GitHub fallback', failure)
                const fallback = await getGithubModRelease().catch(error => {
                    logger.modManager.error('GitHub fallback for mod update failed', error)
                    return null
                })
                if (fallback?.downloadUrl) installed = await applyReleaseArtifacts(toInstallRequest(fallback), recordFailure)
            }
            if (!installed) {
                if (failure) sendFailure(window, failure)
                return
            }

            setProgressPercent(window, 1, finalProgressName)
            if (preparedModUpdate?.identity === requestIdentity) {
                preparedModUpdate = null
                preparedRequestIdentity = null
            }
            installSucceeded = true
            finishMutation?.()
            if (await sendSuccessAfterLaunch(window, wasClosed, RendererEvents.DOWNLOAD_SUCCESS, { success: true })) return
        } catch (error: any) {
            logger.modManager.error('Failed to install mod:', error)
            if (error?.code === 'file_not_found') {
                sendFailure(window, { error: error.message, type: 'file_not_found' })
                if (!automatic) await downloadYandexMusic('reinstall')
                return
            }
            if (isLinuxAccessError(error)) {
                sendFailure(window, { error: t('main.modManager.linuxPermissionsRequired'), type: 'linux_permissions_required' })
                return
            }
            HandleErrorsElectron.handleError('modManager', 'install', 'unexpected', error)
            sendFailure(window, { error: error.message, type: 'unexpected_error' })
        } finally {
            finishMutation?.()
            if (wasClosed && !installSucceeded && !hasPendingModRecovery()) {
                try {
                    if (!(await isYandexMusicRunning())) await launchYandexMusic()
                } catch (error) {
                    logger.modManager.warn('Failed to reopen Yandex Music after mod update', error)
                }
            }
            installingMod = null
            const pendingManualInstall = queuedManualInstall
            queuedManualInstall = null
            if (pendingManualInstall && (!installSucceeded || getModUpdateIdentity(pendingManualInstall) !== getModUpdateIdentity(requested))) {
                void installMod(pendingManualInstall)
            }
        }
    }

    ipcMain.on(MainEvents.INSTALL_MOD, (_event, request: DesktopInstallModRequest) => {
        if (getModUpdatePreparationSignal().aborted) return
        if (installingMod === 'automatic') {
            queuedManualInstall = request
            return
        }
        void installMod(request)
    })

    ipcMain.on(MainEvents.REMOVE_MOD, async () => {
        if (installingMod || isInstalledModMutationInProgress()) return
        const finishMutation = beginInstalledModMutation()
        try {
            await recoverInterruptedModInstall()
            const paths = await resolveBasePaths()
            const wasClosed = await closeMusicIfRunning(window)

            const backupExists = fileExists(paths.backupAsar)

            if (backupExists) {
                const renamed = nativeRenameFile(paths.backupAsar, paths.modAsar)
                if (!renamed) {
                    fs.renameSync(paths.backupAsar, paths.modAsar)
                }
            } else {
                await downloadYandexMusic('reinstall')
                return
            }

            if (isWindows()) await restoreWindowsIntegrity(paths)
            else if (isMac()) await restoreMacIntegrity(paths)

            clearModState()

            await cleanupModArtifacts(paths)

            await sendSuccessAfterLaunch(window, wasClosed, RendererEvents.REMOVE_MOD_SUCCESS, { success: true })
        } catch (error: any) {
            logger.modManager.error('Failed to remove mod:', error)
            if (isLinuxAccessError(error)) {
                sendToRenderer(window, RendererEvents.REMOVE_MOD_FAILURE, {
                    success: false,
                    error: t('main.modManager.linuxPermissionsRequired'),
                    type: 'linux_permissions_required',
                })
                return
            }
            HandleErrorsElectron.handleError('modManager', 'remove', 'unexpected', error)
            sendToRenderer(window, RendererEvents.REMOVE_MOD_FAILURE, { success: false, error: error.message, type: 'remove_mod_error' })
        } finally {
            finishMutation()
        }
    })
    ipcMain.on(MainEvents.CLEAR_MOD_CACHE, async () => {
        if (installingMod) return
        try {
            await fs.promises.rm(CACHE_DIR, { recursive: true, force: true })
            sendToRenderer(window, RendererEvents.CLEAR_MOD_CACHE_SUCCESS, { success: true })
        } catch (error: any) {
            logger.modManager.error('Failed to clear mod cache:', error)
            HandleErrorsElectron.handleError('modManager', 'clear_cache', 'unexpected', error)
            sendToRenderer(window, RendererEvents.CLEAR_MOD_CACHE_FAILURE, {
                success: false,
                error: error?.message || 'Failed to clear mod cache',
            })
        }
    })

    return async () => {
        const prepared = preparedModUpdate
        if (!isWindows() || !prepared || preparingModUpdate || installingMod || prepared.identity === lastAutomaticAttempt) return false
        const { request } = prepared
        if (!State.get('mod.installed') || (request.shouldReinstall && !State.get('settings.musicReinstalled'))) return false

        const selected = getModSourceSelection()
        if (selected.type !== (request.channel ?? 'stable') || (selected.type === 'branch' && selected.branch !== request.branch)) return false
        if (!isUpdateForInstalledMod(request)) return false
        if (!(await canInstallIdleUpdate(true)) || preparedModUpdate !== prepared) return false
        await installMod(request, true)
        return lastAutomaticAttempt === prepared.identity
    }
}
