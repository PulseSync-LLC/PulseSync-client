import * as fs from 'original-fs'
import * as path from 'path'

import { DESKTOP_CORE_VERSION } from '@common/desktopRuntime/version'

import { HandleErrorsElectron } from '../../shared/handlers/handleErrorsElectron'
import { t } from '../../shared/i18n'
import logger from '../../shared/logger'
import { CACHE_DIR } from '../constants/paths'
import { nativeDeleteFile, nativeFileExists } from '../nativeModules'
import { getState } from '../state'
import { closeYandexMusic, getYandexMusicProcesses, isYandexMusicRunning, launchYandexMusic } from '../utils/appUtils'
import { resetProgress, sendProgress, sendToRenderer, setProgress } from './download.helpers'
import { downloadAndPrepareAsar, prepareAsarArtifact } from './network'
import { hashArtifactInWorker } from './network/artifactWorkerClient'

import type { RendererEvent } from '../../../common/types/rendererEvents'
import type { Paths } from './mod-files'
import type { BrowserWindow } from 'electron'

const State = getState()
const MUSIC_CLOSE_TIMEOUT_MS = 5000
const MUSIC_CLOSE_POLL_INTERVAL_MS = 250
let modUpdatePreparation = new AbortController()

export const getModUpdatePreparationSignal = (): AbortSignal => modUpdatePreparation.signal

export function suspendModUpdatePreparation(): () => void {
    modUpdatePreparation.abort()
    return () => {
        modUpdatePreparation = new AbortController()
    }
}

export const fileExists = (filePath: string) => nativeFileExists(filePath) || fs.existsSync(filePath)

export function clearCacheOnVersionChange(): void {
    try {
        const currentVersion = DESKTOP_CORE_VERSION
        const savedVersion = State.get('app.version')
        if (savedVersion !== currentVersion) {
            try {
                if (fs.existsSync(CACHE_DIR)) {
                    logger.modManager.info(`App version changed (${savedVersion} -> ${currentVersion}), clearing mod cache`)
                    fs.rmSync(CACHE_DIR, { recursive: true, force: true })
                }
            } catch (err: any) {
                logger.modManager.warn('Failed to clear mod cache on version change:', err)
            }
            State.set('app.version', currentVersion)
        }
    } catch (err: any) {
        logger.modManager.warn('Failed to check/clear mod cache on startup:', err)
    }
}

export async function closeMusicIfRunning(_window: BrowserWindow | null | undefined): Promise<boolean> {
    const processes = await getYandexMusicProcesses()
    if (!processes.length) return false

    let waitingForLinuxMain = processes.some(({ isLinuxHelper }) => isLinuxHelper === false)
    await closeYandexMusic(processes)
    const deadline = Date.now() + MUSIC_CLOSE_TIMEOUT_MS
    while (Date.now() < deadline) {
        const remaining = await getYandexMusicProcesses()
        if (!remaining.length) return true
        // Let Electron shut down its helpers before signalling any that are still alive.
        if (waitingForLinuxMain && remaining.every(({ isLinuxHelper }) => isLinuxHelper === true)) {
            waitingForLinuxMain = false
            await closeYandexMusic(remaining)
        }
        await new Promise(r => setTimeout(r, MUSIC_CLOSE_POLL_INTERVAL_MS))
    }
    const remainingPids = (await getYandexMusicProcesses()).map(({ pid }) => pid)
    if (remainingPids.length) {
        logger.modManager.warn('Yandex Music is still running after close timeout', { remainingPids })
        throw new Error(t('main.appUtils.musicCloseTimeout'))
    }
    return true
}

export async function tryUseCacheOrDownload(
    window: BrowserWindow,
    cacheFile: string,
    tempFilePath: string,
    link: string,
    preparedFilePath: string,
    checksum: string,
    cacheDir: string,
    progress?: { base?: number; scale?: number; resetOnComplete?: boolean },
    onFailure?: (failure: { error: string; type: string }) => void,
    allowDownload = true,
): Promise<string | null> {
    if (fileExists(cacheFile)) {
        try {
            logger.modManager.info(`Using cached app.asar from ${cacheFile}`)
            const progressBase = progress?.base ?? 0
            const progressScale = progress?.scale ?? 1
            const processingProgress = progressBase + progressScale * 0.85
            setProgress(window, processingProgress)
            sendProgress(window, Math.round(processingProgress * 100), 'app.asar')
            const preparedChecksum = await prepareAsarArtifact(cacheFile, preparedFilePath, link, checksum)
            if (preparedChecksum) {
                const completedProgress = progressBase + progressScale
                setProgress(window, completedProgress)
                sendProgress(window, Math.round(completedProgress * 100), 'app.asar')
                logger.modManager.info('Prepared app.asar from cache')
                return preparedChecksum
            }
            logger.modManager.warn('Failed to apply cached file, redownloading')
        } catch (e: any) {
            logger.modManager.warn('Failed to use cache, redownloading:', e)
            resetProgress(window)
        }
    }
    if (!allowDownload) {
        onFailure?.({ error: t('main.modNetwork.patchError'), type: 'file_copy_error' })
        return null
    }
    return await downloadAndPrepareAsar(window, link, tempFilePath, preparedFilePath, checksum, cacheDir, progress, 'app.asar', onFailure)
}

export async function readChecksum(filePath: string): Promise<string | null> {
    try {
        const startedAt = Date.now()
        const result = await hashArtifactInWorker({ filePath })
        logger.modManager.info('Hashed artifact in worker', {
            totalMs: Date.now() - startedAt,
            workerThreadId: result.workerThreadId,
            checksum: result.durationMs,
        })
        return result.checksum
    } catch (err: any) {
        logger.modManager.warn('Failed to verify existing file:', err)
        return null
    }
}

export function clearModState(): void {
    State.delete('mod')
}

export async function cleanupModArtifacts(paths: Paths): Promise<void> {
    const versionFilePath = path.join(paths.music, 'version.bin')
    try {
        await fs.promises.rm(versionFilePath, { force: true })
    } catch (e) {
        logger.modManager.warn('Failed to delete version file:', e)
    }

    const unpackedDir = path.join(path.dirname(paths.modAsar), 'app.asar.unpacked')
    try {
        if (fs.existsSync(unpackedDir)) {
            nativeDeleteFile(unpackedDir)
        }
    } catch (e) {
        logger.modManager.warn('Failed to delete unpacked dir:', e)
    }
}

export function setProgressPercent(window: BrowserWindow, progressBase: number, name: string): void {
    setProgress(window, progressBase)
    sendProgress(window, Math.round(progressBase * 100), name)
}

export async function sendSuccessAfterLaunch(
    window: BrowserWindow | null | undefined,
    wasClosed: boolean,
    channel: RendererEvent,
    payload: { success: true },
): Promise<boolean> {
    sendToRenderer(window, channel, payload)
    resetProgress(window)

    if (!wasClosed) return false

    void (async () => {
        try {
            if (!(await isYandexMusicRunning())) {
                await launchYandexMusic()
            }
        } catch (error) {
            logger.modManager.warn('Failed to relaunch Yandex Music after mod operation:', error)
            HandleErrorsElectron.handleError('mod-manager.helpers', 'sendSuccessAfterLaunch', 'relaunch', error)
        }
    })()
    return true
}
