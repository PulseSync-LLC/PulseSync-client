import { type FSWatcher, watch } from 'node:fs'

import path from 'path'

import { HANDLE_EVENTS_FILENAME, HANDLE_EVENTS_SETTINGS_FILENAME } from '@common/addons/handleEvents'

import logger from '../../shared/logger'
import { refreshAddons, sendAddonSettings, sendAllAddonSettings } from '../httpServer'
import { isAddonInventoryEntry } from '../utils/addonPaths'
import { markBackgroundAddonsChanged, setBackgroundAddonWatchRoot } from '../utils/backgroundAddonFiles'
import { loadPulseSyncNative } from './pulsesyncNative'

const nativeModule = loadPulseSyncNative()
if (nativeModule) {
    logger.nativeModuleManager.info(`Loaded pulsesyncNative v${nativeModule.nativeVersion()}`)
} else {
    logger.nativeModuleManager.error('pulsesyncNative addon was not found')
}

const handleSettingsFilenames = new Set([HANDLE_EVENTS_FILENAME.toLowerCase(), HANDLE_EVENTS_SETTINGS_FILENAME.toLowerCase()])
const ADDON_REFRESH_DEBOUNCE_MS = 250
const ADDON_WATCH_RECHECK_MS = 30_000
let addonRefreshTimer: ReturnType<typeof setTimeout> | null = null
let themeWatcher: FSWatcher | null = null
let themeWatcherRetryTimer: ReturnType<typeof setInterval> | null = null
const nativeWatchedRoots = new Set<string>()

const scheduleAddonRefresh = (): void => {
    if (addonRefreshTimer) clearTimeout(addonRefreshTimer)
    addonRefreshTimer = setTimeout(() => {
        addonRefreshTimer = null
        void refreshAddons('files').catch(error => logger.main.warn('Could not refresh addons after a filesystem change:', error))
    }, ADDON_REFRESH_DEBOUNCE_MS)
}

const refreshWatchedAddonSettings = (addonName?: string): void => {
    try {
        if (addonName) sendAddonSettings({ addonName, force: true })
        else sendAllAddonSettings({ force: true })
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            logger.main.warn('Could not refresh addon settings after a filesystem change:', error)
        }
        scheduleAddonRefresh()
    }
}

const tryExtractAddonNameFromWatchPath = (filename: string): string | null => {
    if (!filename) return null

    const normalized = path.normalize(filename)
    if (!handleSettingsFilenames.has(path.basename(normalized).toLowerCase())) return null

    const parts = normalized.split(/[\\/]+/).filter(Boolean)
    if (parts.length < 2) return null
    return parts[parts.length - 2] || null
}

export function startThemeWatcher(themesPath: string, intervalMs: number = 1000): void {
    setBackgroundAddonWatchRoot()
    themeWatcher?.close()
    themeWatcher = null
    if (themeWatcherRetryTimer) clearInterval(themeWatcherRetryTimer)
    const onChange = (eventType: string, filename: string) => {
        markBackgroundAddonsChanged(filename)
        const watchedAddonName = tryExtractAddonNameFromWatchPath(filename)
        if (watchedAddonName) {
            refreshWatchedAddonSettings(watchedAddonName)
            return
        }
        if (handleSettingsFilenames.has(path.basename(path.normalize(filename)).toLowerCase())) {
            refreshWatchedAddonSettings()
            return
        }

        switch (eventType) {
            case 'add':
                logger.main.info(`File ${filename} has been added`)
                scheduleAddonRefresh()
                break
            case 'change':
                logger.main.info(`File ${filename} has been changed`)
                scheduleAddonRefresh()
                break
            case 'unlink':
                logger.main.info(`File ${filename} has been removed`)
                scheduleAddonRefresh()
                break
            default:
                logger.main.warn(`Unknown event ${eventType} on ${filename}`)
        }
    }
    const root = path.resolve(themesPath)
    const recheckMs = Math.max(ADDON_WATCH_RECHECK_MS, intervalMs)
    const useNativeFallback = (): void => {
        if (!nativeModule || nativeWatchedRoots.has(root)) return
        try {
            nativeModule.watch(root, recheckMs, (eventType, filename) => {
                if (isAddonInventoryEntry(path.relative(root, filename).split(path.sep)[0])) onChange(eventType, filename)
            })
            nativeWatchedRoots.add(root)
            if (themeWatcherRetryTimer) clearInterval(themeWatcherRetryTimer)
            themeWatcherRetryTimer = null
            logger.main.info(`Watching addons using native polling every ${recheckMs}ms`)
        } catch (error) {
            logger.main.warn('Native addon filesystem watcher unavailable:', error)
        }
    }
    const connectWatcher = () => {
        if (themeWatcher || nativeWatchedRoots.has(root)) return
        try {
            const watcher = watch(themesPath, { recursive: true, persistent: false }, (eventType, filename) => {
                if (!filename) {
                    markBackgroundAddonsChanged()
                    refreshWatchedAddonSettings()
                    scheduleAddonRefresh()
                    return
                }
                if (!isAddonInventoryEntry(filename.split(/[\\/]/)[0])) return
                const target = path.join(themesPath, filename)
                const basename = path.basename(target).toLowerCase()
                if (
                    eventType === 'rename' ||
                    ['.js', '.css', '.wasm'].includes(path.extname(target).toLowerCase()) ||
                    handleSettingsFilenames.has(basename) ||
                    basename === 'metadata.json' ||
                    basename === 'modules.local.json'
                ) {
                    onChange('change', target)
                } else {
                    markBackgroundAddonsChanged(target)
                }
            })
            watcher.on('error', error => {
                watcher.close()
                if (themeWatcher === watcher) {
                    themeWatcher = null
                    setBackgroundAddonWatchRoot()
                }
                logger.main.warn('Addon filesystem watcher failed; switching to the fallback:', error)
                useNativeFallback()
            })
            watcher.on('close', () => {
                if (themeWatcher === watcher) {
                    themeWatcher = null
                    setBackgroundAddonWatchRoot()
                }
            })
            themeWatcher = watcher
            setBackgroundAddonWatchRoot(root)
        } catch (error) {
            logger.main.warn('Addon filesystem watcher unavailable:', error)
            useNativeFallback()
        }
    }
    connectWatcher()
    if (!nativeWatchedRoots.has(root)) {
        themeWatcherRetryTimer = setInterval(connectWatcher, recheckMs)
        themeWatcherRetryTimer.unref()
        logger.main.info(`Watching addons using filesystem events with a ${recheckMs}ms recheck`)
    }
}

export const nativeGetHardwareIdentity = (): { hash: string; source: string; algorithm: 'sha256' } | null => {
    if (!nativeModule) return null
    try {
        return nativeModule.getHardwareIdentity()
    } catch (err) {
        logger.nativeModuleManager.error(`Error in nativeGetHardwareIdentity: ${err}`)
        return null
    }
}

export const nativeDeleteFile = (filePath: string): boolean => {
    if (!nativeModule) return false
    try {
        nativeModule.deleteFile(filePath)
        return true
    } catch (err) {
        logger.nativeModuleManager.error(`Error in nativeDeleteFile for '${filePath}': ${err}`)
        return false
    }
}

export const nativeRenameFile = (oldPath: string, newPath: string): boolean => {
    if (!nativeModule) return false
    try {
        nativeModule.renameFile(oldPath, newPath)
        return true
    } catch (err) {
        logger.nativeModuleManager.error(`Error in nativeRenameFile from '${oldPath}' to '${newPath}': ${err}`)
        return false
    }
}

export const nativeCopyFile = (source: string, destination: string): boolean => {
    if (!nativeModule) return false
    try {
        nativeModule.copyFile(source, destination)
        return true
    } catch (err) {
        logger.nativeModuleManager.error(`Error in nativeCopyFile from '${source}' to '${destination}': ${err}`)
        return false
    }
}

export const nativeFileExists = (filePath: string): boolean => {
    if (!nativeModule) return false
    try {
        return nativeModule.fileExists(filePath)
    } catch (err) {
        logger.nativeModuleManager.error(`Error in nativeFileExists for '${filePath}': ${err}`)
        return false
    }
}

export const nativePatchWindowsIntegrity = (exePath: string, asarPath: string): string => {
    if (!nativeModule) throw new Error('pulsesyncNative addon is not available')
    return nativeModule.patchWindowsIntegrity(exePath, asarPath)
}

export const nativeReadAsarVersion = (filePath: string): string => {
    if (!nativeModule) throw new Error('pulsesyncNative addon is not available')
    return nativeModule.readAsarVersion(filePath)
}

export const nativePatchMacIntegrity = (appBundlePath: string, asarPath: string, entitlementsPath: string): string => {
    if (!nativeModule) throw new Error('pulsesyncNative addon is not available')
    return nativeModule.patchMacIntegrity(appBundlePath, asarPath, entitlementsPath)
}

export default { pulsesyncNative: nativeModule }
