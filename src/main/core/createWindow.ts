import { fileURLToPath } from 'node:url'

import { app, BrowserWindow, ipcMain, powerMonitor, screen, shell } from 'electron'

import path from 'path'

import config from '@common/appConfig'
import { isDevmark } from '@common/appConfig'
import { BACKEND_RENDERER_ORIGIN, GITHUB_RENDERER_ORIGIN, RENDERER_ASSET_NAME, RENDERER_ENTRY_PATH } from '@common/rendererAssets'
import MainEvents from '@common/types/mainEvents'
import { MOD_INTEGRITY_REPAIR_MODAL } from '@common/types/modIntegrity'
import RendererEvents from '@common/types/rendererEvents'

import { captureBootstrapFailure } from '../shared/bootstrap/failureDiagnostic'
import { addMainBreadcrumb } from '../shared/errorTracking'
import logger from '../shared/logger'
import { isMusicStartup } from '../shared/startupVisibility'
import isAppDev from '../shared/utils/isAppDev'
import { recordAuthActivity } from './auth/session'
import { canSuspendRenderer } from './background'
import { queueAddonOpen } from './events'
import { refreshRemoteLocalization } from './localization'
import { getConfirmedModModification, isInstalledModMutationInProgress, onInstalledModBlocked } from './mod/integrity'
import { getPulseSyncUserAgent } from './mod/network/userAgent'
import { importPextFile, isPextFilePath } from './pextImporter'
import { configureRendererMemory, ensureRendererLoaded, isRendererSuspended, scheduleRendererSuspension } from './rendererMemory'
import { isTransientRendererNetworkError, type MainRendererSource, resolveMainRendererSources } from './rendererSource'
import { startRendererUpdateMonitor, stopRendererUpdateMonitor } from './rendererUpdate'
import {
    buildRemoteRendererContentSecurityPolicy,
    getRemoteRendererUrlPattern,
    getUrlOrigin,
    isAllowedRemoteRendererNavigation,
    isAllowedRemoteRendererWindowOpen,
    shouldAllowDevRemoteRenderer,
} from './security/remoteRendererPolicy'
import { getState } from './state'
import { isUiReady, runWhenUiReady } from './uiReady'
import { getUpdater } from './updater/updater'
import { isWindows } from './utils/appUtils'
import { getNativeImg } from './utils/electronNative'

import type { BootstrapUiController } from '@common/types/bootstrapEvents'

const State = getState()

export let mainWindow: BrowserWindow
export let inSleepMode = false
let isAppQuitting = false

function revealMainWindow(window: BrowserWindow, afterShow?: () => void): void {
    void ensureRendererLoaded()
        .then(() => {
            if (window.isDestroyed()) return
            if (window.isMinimized()) window.restore()
            window.show()
            window.moveTop()
            window.focus()
            afterShow?.()
        })
        .catch(error => logger.main.warn('Could not restore the main window:', error))
}

export function showMainWindow(): boolean {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    revealMainWindow(mainWindow)
    return true
}

const defaultMain = { width: 1280, height: 760 }
const minMain = { width: 1100, height: 600 }
const RENDERER_STARTUP_RETRY_DELAYS_MS = [1000, 2000]
const RENDERER_NETWORK_RETRY_DELAYS_MS = [...RENDERER_STARTUP_RETRY_DELAYS_MS, 5000, 10000, 20000, 30000]

app.on('before-quit', () => {
    isAppQuitting = true
})

const fitMainWindowBounds = (bounds: Partial<Electron.Rectangle>, area: Electron.Rectangle): Electron.Rectangle => {
    const width = Math.min(area.width, Math.max(minMain.width, bounds.width ?? defaultMain.width))
    const height = Math.min(area.height, Math.max(minMain.height, bounds.height ?? defaultMain.height))
    const x = bounds.x ?? area.x + Math.round((area.width - width) / 2)
    const y = bounds.y ?? area.y + Math.round((area.height - height) / 2)
    return {
        x: Math.min(Math.max(x, area.x), area.x + area.width - width),
        y: Math.min(Math.max(y, area.y), area.y + area.height - height),
        width,
        height,
    }
}

const resolveDroppedPextPath = (navigationUrl: string): string | null => {
    try {
        const parsed = new URL(navigationUrl)
        if (parsed.protocol !== 'file:') return null
        const filePath = path.normalize(fileURLToPath(parsed))
        return isPextFilePath(filePath) ? filePath : null
    } catch {
        return null
    }
}

const importDroppedPext = (url: string): boolean => {
    const droppedPextPath = resolveDroppedPextPath(url)
    if (!droppedPextPath) return false

    void (async () => {
        const addonName = await importPextFile(droppedPextPath)
        if (addonName) {
            queueAddonOpen(addonName)
        }
    })()
    return true
}

const getMainWindowPreloadPath = (): string => {
    return path.join(__dirname, 'mainWindowPreload.cjs')
}

const registerRemoteMainWindowSecurity = (window: BrowserWindow): void => {
    const mainWebContentsId = window.webContents.id
    window.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
        if (webContents.id === mainWebContentsId) {
            logger.main.warn('Blocked remote renderer permission request', { permission, requestingUrl: details.requestingUrl })
        }
        callback(false)
    })
    window.webContents.session.setPermissionCheckHandler(() => false)
    window.webContents.on('will-attach-webview', event => {
        event.preventDefault()
        logger.main.warn('Blocked remote renderer webview attachment')
    })
}

interface RemotePreloadSurfaceProbe {
    appInfo: string
    desktopEvents: string
    electron: string
    pulsesyncDesktop: string
}

const withOverriddenResponseHeaders = (
    responseHeaders: Record<string, string[]> | undefined,
    overriddenHeaders: Record<string, string[]>,
): Record<string, string[]> => {
    const overrideNames = new Set(Object.keys(overriddenHeaders).map(name => name.toLowerCase()))
    const preservedHeaders = Object.fromEntries(Object.entries(responseHeaders || {}).filter(([name]) => !overrideNames.has(name.toLowerCase())))

    return {
        ...preservedHeaders,
        ...overriddenHeaders,
    }
}

const assertRemotePreloadSurface = async (window: BrowserWindow): Promise<void> => {
    const surface = (await window.webContents.executeJavaScript(
        `(() => ({
            pulsesyncDesktop: typeof window.pulsesyncDesktop,
            electron: typeof window.electron,
            appInfo: typeof window.appInfo,
            desktopEvents: typeof window.desktopEvents
        }))()`,
        true,
    )) as RemotePreloadSurfaceProbe

    const hasDesktopApi = surface.pulsesyncDesktop === 'object' || surface.pulsesyncDesktop === 'function'
    if (!hasDesktopApi) {
        throw new Error('Remote preload did not expose window.pulsesyncDesktop')
    }

    const exposedLegacyGlobals = (['electron', 'appInfo', 'desktopEvents'] as const).filter(key => surface[key] !== 'undefined')
    if (exposedLegacyGlobals.length) {
        throw new Error(`Remote preload exposed legacy globals: ${exposedLegacyGlobals.join(', ')}`)
    }

    logger.main.info('Remote preload surface verified')
}

const registerRemoteRendererResponseHeaders = (window: BrowserWindow, source: MainRendererSource): void => {
    const { origin: activeRemoteOrigin } = source
    // GitHub Pages already serves public assets with CORS. PulseSync needs a grant for this build only.
    const entry = new URL(source.url)
    const fallbackAssets =
        activeRemoteOrigin === GITHUB_RENDERER_ORIGIN && RENDERER_ENTRY_PATH.exec(entry.pathname)?.[1] === source.manifest.buildNumber
            ? new URL(new URL('./assets/', entry).pathname, BACKEND_RENDERER_ORIGIN).href
            : null
    const allowDevRemoteRenderer = shouldAllowDevRemoteRenderer(isAppDev, isDevmark)
    const csp = buildRemoteRendererContentSecurityPolicy(allowDevRemoteRenderer, `http://127.0.0.1:${config.MAIN_PORT}`)
    const apiOrigins = Array.from(
        new Set([config.SERVER_URL, config.SERVER_v2_URL].map(rawUrl => getUrlOrigin(rawUrl)).filter((origin): origin is string => Boolean(origin))),
    )
    const apiUrlPatterns = apiOrigins.map(origin => getRemoteRendererUrlPattern(origin))
    const apiCorsRequestHeaders = new Map<number, string>()
    const devCacheHeaders: Record<string, string[]> = allowDevRemoteRenderer
        ? {
              'Cache-Control': ['no-store'],
              Pragma: ['no-cache'],
          }
        : {}

    window.webContents.session.webRequest.onBeforeSendHeaders({ urls: apiUrlPatterns }, (details, callback) => {
        const userAgentHeader = Object.keys(details.requestHeaders).find(header => header.toLowerCase() === 'user-agent') ?? 'User-Agent'
        details.requestHeaders[userAgentHeader] = getPulseSyncUserAgent()

        const requestOrigin = details.requestHeaders.Origin || details.requestHeaders.origin
        if (requestOrigin === activeRemoteOrigin) {
            const requestedHeaders =
                details.requestHeaders['Access-Control-Request-Headers'] || details.requestHeaders['access-control-request-headers']
            if (typeof requestedHeaders === 'string' && requestedHeaders.trim()) {
                apiCorsRequestHeaders.set(details.id, requestedHeaders)
            }
        }

        callback({ requestHeaders: details.requestHeaders })
    })

    window.webContents.session.webRequest.onHeadersReceived(
        { urls: [getRemoteRendererUrlPattern(activeRemoteOrigin), ...apiUrlPatterns, ...(fallbackAssets ? [`${fallbackAssets}*`] : [])] },
        (details, callback) => {
            if (
                fallbackAssets &&
                details.method === 'GET' &&
                details.initiatorOrigin === activeRemoteOrigin &&
                details.url.startsWith(fallbackAssets) &&
                RENDERER_ASSET_NAME.test(details.url.slice(fallbackAssets.length))
            ) {
                callback({
                    responseHeaders: withOverriddenResponseHeaders(details.responseHeaders, { 'Access-Control-Allow-Origin': [activeRemoteOrigin] }),
                })
                return
            }

            const detailsOrigin = getUrlOrigin(details.url)
            const isRemoteRendererResponse = detailsOrigin === activeRemoteOrigin
            const isApiResponse = Boolean(detailsOrigin && apiOrigins.includes(detailsOrigin))

            if (!isRemoteRendererResponse && !isApiResponse) {
                callback({ responseHeaders: details.responseHeaders })
                return
            }

            const corsHeaders: Record<string, string[]> = isApiResponse
                ? {
                      'Access-Control-Allow-Origin': [activeRemoteOrigin],
                      'Access-Control-Allow-Credentials': ['true'],
                      'Access-Control-Allow-Methods': ['GET, POST, PUT, PATCH, DELETE, OPTIONS'],
                      'Access-Control-Allow-Headers': [apiCorsRequestHeaders.get(details.id) || 'Authorization, Content-Type, Accept'],
                      Vary: ['Origin, Access-Control-Request-Headers'],
                  }
                : {}
            apiCorsRequestHeaders.delete(details.id)

            callback({
                responseHeaders: withOverriddenResponseHeaders(details.responseHeaders, {
                    ...corsHeaders,
                    ...(isRemoteRendererResponse
                        ? {
                              ...devCacheHeaders,
                              'Content-Security-Policy': [csp],
                              'Cross-Origin-Opener-Policy': ['same-origin'],
                              'Referrer-Policy': ['no-referrer'],
                              'X-Content-Type-Options': ['nosniff'],
                              'X-Frame-Options': ['DENY'],
                          }
                        : {}),
                }),
            })
        },
    )
    logger.main.info('Remote renderer response headers enforced', { origin: activeRemoteOrigin })
}

const loadMainWindowRenderer = async (
    window: BrowserWindow,
    {
        source: resolvedSource,
        update,
        onSourceError,
        restoreHash,
        setStartupOverlayVisible,
    }: {
        source?: MainRendererSource
        update?: MainRendererSource
        onSourceError?: (error: unknown) => void
        restoreHash?: string
        setStartupOverlayVisible?: (visible: boolean) => void
    } = {},
): Promise<MainRendererSource> => {
    const sources = resolvedSource ? [resolvedSource] : resolveMainRendererSources(onSourceError, update)
    let lastError: unknown
    let sourceIndex = 0

    for await (const source of sources) {
        let stage = 'cache'
        try {
            if (isAppDev) {
                await window.webContents.session.clearCache()
            }
            stage = 'localization'
            await refreshRemoteLocalization(source, Boolean(resolvedSource && restoreHash !== undefined))
            stage = 'response-headers'
            registerRemoteRendererResponseHeaders(window, source)
            stage = 'navigation'
            const expectedUrl = new URL(source.url)
            expectedUrl.hash = ''
            const showStartupOverlay = () => {
                if (!window.isDestroyed() && window.webContents.getURL().split('#', 1)[0] === expectedUrl.href) {
                    setStartupOverlayVisible?.(true)
                }
            }
            // The local Vite server serves this checkout as build 0.
            const hasStartupOverlay = source.manifest.startupOverlay || (isAppDev && source.manifest.buildNumber === '0')
            if (hasStartupOverlay && setStartupOverlayVisible) window.once('ready-to-show', showStartupOverlay)
            let onUiReady!: (event: Electron.IpcMainEvent) => void
            const uiReady = new Promise<void>(resolve => {
                onUiReady = event => {
                    if (window.isDestroyed() || event.sender.id !== window.webContents.id || event.senderFrame !== window.webContents.mainFrame)
                        return
                    try {
                        const senderUrl = new URL(event.senderFrame.url)
                        senderUrl.hash = ''
                        if (senderUrl.href === expectedUrl.href) resolve()
                    } catch {
                        // Ignore readiness from an obsolete or incomplete navigation.
                    }
                }
                ipcMain.on(MainEvents.UI_READY, onUiReady)
            })
            let readyTimeout!: NodeJS.Timeout
            const timeout = new Promise<never>((_resolve, reject) => {
                readyTimeout = setTimeout(() => reject(new Error('Remote renderer did not become ready within 20 seconds')), 20_000)
                readyTimeout.unref()
            })
            try {
                await Promise.race([
                    (async () => {
                        const rendererUrl = new URL(source.url)
                        if (restoreHash !== undefined) rendererUrl.hash = restoreHash
                        await window.loadURL(rendererUrl.href)
                        stage = 'preload'
                        await assertRemotePreloadSurface(window)
                        stage = 'ui-ready'
                        await uiReady
                    })(),
                    timeout,
                ])
            } finally {
                clearTimeout(readyTimeout)
                ipcMain.removeListener(MainEvents.UI_READY, onUiReady)
                window.removeListener('ready-to-show', showStartupOverlay)
            }
            if (sourceIndex > 0) {
                logger.main.warn('Remote renderer fallback selected', {
                    buildNumber: source.manifest.buildNumber,
                    url: source.url,
                })
            }
            return source
        } catch (error) {
            setStartupOverlayVisible?.(false)
            if (window.isDestroyed()) throw error
            lastError = error
            onSourceError?.(error)
            logger.main.warn('Failed to load remote renderer candidate', {
                url: source.url,
                message: error instanceof Error ? error.message : String(error),
            })
            addMainBreadcrumb('pulsesync.renderer.load', 'Remote renderer candidate failed', {
                stage,
                url: source.url,
                localizationUrl: source.manifest.localizationUrl,
                buildNumber: source.manifest.buildNumber,
                requiresDesktopApi: source.manifest.requiresDesktopApi,
                message: error instanceof Error ? error.message : String(error),
            })
            sourceIndex += 1
        }
    }

    logger.main.error('Failed to load all remote renderer candidates', lastError)
    throw lastError instanceof Error ? lastError : new Error('Failed to load all remote renderer candidates')
}

export type MainWindowStartupHandle = {
    ready: Promise<void>
    window: BrowserWindow
}

export async function createWindow(
    options: {
        bootstrapUi?: BootstrapUiController
        bootstrapWindow?: BrowserWindow
        startHidden?: boolean
        activationPending?: boolean
        beforeRendererLoad?: (window: BrowserWindow) => void
    } = {},
): Promise<MainWindowStartupHandle> {
    const restorePos = State.get('settings.saveWindowPositionOnRestart') ?? true
    const restoreDim = State.get('settings.saveWindowDimensionsOnRestart') ?? true
    const persistWindowState = restorePos && restoreDim
    const windowName = 'pulsesync-main-window'
    if (!persistWindowState) BrowserWindow.clearPersistedState(windowName)
    const savedPosition = restorePos ? State.get('settings.windowPosition') : undefined
    const savedDimensions = restoreDim ? State.get('settings.windowDimensions') : undefined

    const position: { x: number; y: number } | undefined =
        savedPosition && Number.isFinite(savedPosition.x) && Number.isFinite(savedPosition.y) ? { x: savedPosition.x, y: savedPosition.y } : undefined

    const dimensions: { width: number; height: number } | undefined =
        savedDimensions &&
        Number.isFinite(savedDimensions.width) &&
        savedDimensions.width > 0 &&
        Number.isFinite(savedDimensions.height) &&
        savedDimensions.height > 0
            ? { width: savedDimensions.width, height: savedDimensions.height }
            : undefined

    const lastDisplayId: number | undefined = State.get('settings.lastDisplayId')
    const displays = screen.getAllDisplays()
    let usedDisplay: Electron.Display

    if (restorePos && position) {
        usedDisplay = screen.getDisplayNearestPoint(position)
    } else if (lastDisplayId) {
        usedDisplay = displays.find(d => d.id === lastDisplayId) || screen.getPrimaryDisplay()
    } else {
        usedDisplay = screen.getPrimaryDisplay()
    }

    State.set('settings.lastDisplayId', usedDisplay.id)
    const windowBounds = fitMainWindowBounds({ ...position, ...dimensions }, usedDisplay.workArea)
    const iconExt = isWindows() ? '.ico' : '.png'
    const icon = getNativeImg('App', iconExt, 'icon').resize({ width: 40, height: 40 })
    mainWindow = new BrowserWindow({
        name: windowName,
        windowStatePersistence: persistWindowState,
        show: false,
        frame: false,
        backgroundColor: '#16181E',
        ...windowBounds,
        minWidth: Math.min(minMain.width, usedDisplay.workArea.width),
        minHeight: Math.min(minMain.height, usedDisplay.workArea.height),
        titleBarStyle: 'hidden',
        trafficLightPosition: { x: 15, y: 18 },
        icon,
        webPreferences: {
            preload: getMainWindowPreloadPath(),
            contextIsolation: true,
            nodeIntegration: false,
            devTools: isAppDev || isDevmark,
        },
    })
    registerRemoteMainWindowSecurity(mainWindow)
    const rendererWindow = mainWindow
    const unsubscribeModBlock = onInstalledModBlocked(() => {
        if (isAppQuitting) return
        revealMainWindow(rendererWindow, () => {
            runWhenUiReady(() => {
                if (isAppQuitting || rendererWindow.isDestroyed() || isInstalledModMutationInProgress() || !getConfirmedModModification()) return
                rendererWindow.webContents.send(RendererEvents.OPEN_MODAL, MOD_INTEGRITY_REPAIR_MODAL)
            })
        })
    })
    rendererWindow.once('closed', unsubscribeModBlock)
    rendererWindow.on('focus', () => rendererWindow.flashFrame(false))
    const fitNormalWindowToDisplay = (): void => {
        if (rendererWindow.isDestroyed() || rendererWindow.isMaximized() || rendererWindow.isFullScreen() || rendererWindow.isMinimized()) return
        const bounds = rendererWindow.getBounds()
        const { workArea } = screen.getDisplayMatching(bounds)
        const fitted = fitMainWindowBounds(bounds, workArea)
        rendererWindow.setMinimumSize(Math.min(minMain.width, workArea.width), Math.min(minMain.height, workArea.height))
        if (fitted.x !== bounds.x || fitted.y !== bounds.y || fitted.width !== bounds.width || fitted.height !== bounds.height) {
            rendererWindow.setBounds(fitted)
        }
    }
    rendererWindow.once('persisted-state-restored', fitNormalWindowToDisplay)
    mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
        logger.main.error('Main window preload failed', { preloadPath, error })
    })

    let resolveReady!: () => void
    const ready = new Promise<void>(resolve => {
        resolveReady = resolve
    })
    let mainWindowReadyHandled = false
    let startupOverlayShown = false
    const shouldShowWindow = () =>
        !options.startHidden || Boolean(options.bootstrapWindow && !options.bootstrapWindow.isDestroyed() && options.bootstrapWindow.isVisible())
    const setStartupOverlayVisible = (visible: boolean): void => {
        if (isAppQuitting || rendererWindow.isDestroyed()) return
        if (visible) {
            if (!shouldShowWindow() || startupOverlayShown) return
            startupOverlayShown = true
            fitNormalWindowToDisplay()
            rendererWindow.show()
            if (options.bootstrapWindow && !options.bootstrapWindow.isDestroyed()) options.bootstrapWindow.hide()
        } else if (startupOverlayShown) {
            startupOverlayShown = false
            rendererWindow.hide()
            if (options.bootstrapWindow && !options.bootstrapWindow.isDestroyed()) options.bootstrapWindow.show()
        }
    }
    const handleMainWindowReady = () => {
        if (mainWindowReadyHandled) {
            return
        }
        mainWindowReadyHandled = true
        fitNormalWindowToDisplay()
        const showWindow = !startupOverlayShown && shouldShowWindow()
        if (options.bootstrapWindow && !options.bootstrapWindow.isDestroyed()) {
            options.bootstrapWindow.destroy()
        }
        if (showWindow) {
            mainWindow.show()
            mainWindow.moveTop()
        }
        resolveReady()
        scheduleRendererSuspension()
    }
    let mainRendererSource: MainRendererSource | null = null
    let rendererRetryTimer: NodeJS.Timeout | null = null
    let rendererLoading = false
    let rendererAttempts = 0
    const activateMainRenderer = async (source: MainRendererSource): Promise<boolean> => {
        if (isRendererSuspended() || rendererLoading) {
            return false
        }
        rendererLoading = true
        const previousSource = mainRendererSource
        try {
            mainRendererSource = await loadMainWindowRenderer(rendererWindow, { update: source })
        } catch (error) {
            if (previousSource && !rendererWindow.isDestroyed()) {
                logger.main.warn('Restoring previous renderer after update failure', { buildNumber: previousSource.manifest.buildNumber })
                mainRendererSource = await loadMainWindowRenderer(rendererWindow, { source: previousSource })
            }
            throw error
        } finally {
            rendererLoading = false
        }
        return true
    }
    configureRendererMemory(rendererWindow, {
        canSuspend: () =>
            canSuspendRenderer() &&
            isUiReady() &&
            !rendererLoading &&
            !isAppQuitting &&
            !getUpdater().isBusy() &&
            !isInstalledModMutationInProgress(),
        canRecover: () => mainRendererSource !== null && !rendererLoading && !isAppQuitting,
        recover: async hash => {
            const source = mainRendererSource
            if (!source) throw new Error('No active main renderer to restore')
            await loadMainWindowRenderer(rendererWindow, { source, restoreHash: hash })
        },
        restore: async hash => {
            try {
                await loadMainWindowRenderer(rendererWindow, { source: mainRendererSource ?? undefined, restoreHash: hash })
            } catch (error) {
                logger.main.warn('Retrying renderer restoration with the available sources:', error)
                mainRendererSource = await loadMainWindowRenderer(rendererWindow, { restoreHash: hash })
            }
        },
    })
    const loadMainRenderer = async (): Promise<void> => {
        if (isAppQuitting || rendererLoading || rendererWindow.isDestroyed() || mainWindowReadyHandled) return
        rendererLoading = true
        rendererAttempts += 1
        if (rendererRetryTimer) {
            clearTimeout(rendererRetryTimer)
            rendererRetryTimer = null
        }
        let transientNetworkFailure = false
        try {
            const source = await loadMainWindowRenderer(rendererWindow, {
                onSourceError: error => {
                    transientNetworkFailure ||= isTransientRendererNetworkError(error)
                },
                setStartupOverlayVisible,
            })
            mainRendererSource = source
            logger.main.info('Main renderer loaded', { source: source.kind })
            startRendererUpdateMonitor({
                activate: activateMainRenderer,
                getActiveSource: () => mainRendererSource,
                window: rendererWindow,
            })
            handleMainWindowReady()
        } catch (error) {
            logger.main.error('Failed to load main renderer', error)
            if (!isAppQuitting && !rendererWindow.isDestroyed()) {
                if (!isMusicStartup() && options.bootstrapWindow && !options.bootstrapWindow.isDestroyed()) options.bootstrapWindow.show()
                const retryIndex = rendererAttempts - 1
                const retryDelay =
                    transientNetworkFailure && !options.activationPending
                        ? RENDERER_NETWORK_RETRY_DELAYS_MS[Math.min(retryIndex, RENDERER_NETWORK_RETRY_DELAYS_MS.length - 1)]
                        : RENDERER_STARTUP_RETRY_DELAYS_MS[retryIndex]
                const exhausted = retryDelay === undefined
                options.bootstrapUi?.publish({
                    schemaVersion: 1,
                    phase: exhausted ? 'error' : 'launching',
                    statusKey: exhausted ? 'renderer-unavailable' : 'launching-client',
                    progress: { kind: 'indeterminate' },
                    actions: [],
                    ...(exhausted ? { diagnostic: captureBootstrapFailure(error, 'LF-RENDERER', 'renderer/load') } : {}),
                })
                if (!exhausted) {
                    rendererRetryTimer = setTimeout(() => void loadMainRenderer(), retryDelay)
                    rendererRetryTimer.unref()
                }
            }
        } finally {
            rendererLoading = false
        }
    }
    options.bootstrapUi?.setActionHandlers({})
    options.beforeRendererLoad?.(rendererWindow)
    void loadMainRenderer()
    rendererWindow.once('closed', () => {
        if (rendererRetryTimer) clearTimeout(rendererRetryTimer)
        stopRendererUpdateMonitor()
        if (startupOverlayShown && !mainWindowReadyHandled && !isAppQuitting) app.quit()
    })

    mainWindow.webContents.on('before-mouse-event', (_event, input) => {
        if (mainWindow.isFocused() && input.type === 'mouseDown') recordAuthActivity()
    })
    mainWindow.webContents.on('before-input-event', (e, input) => {
        if (mainWindow.isFocused() && input.type === 'keyDown' && !input.isAutoRepeat) recordAuthActivity()
        if (input.control && (input.key === '+' || input.key === '-')) {
            e.preventDefault()
        }
    })

    mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
        if (importDroppedPext(navigationUrl)) {
            event.preventDefault()
            return
        }

        if (mainRendererSource && !isAllowedRemoteRendererNavigation(navigationUrl, mainRendererSource.origin)) {
            event.preventDefault()
            logger.main.warn('Blocked remote renderer navigation', { navigationUrl })
            return
        }
    })

    mainWindow.webContents.setWindowOpenHandler(data => {
        const url = data.url
        if (importDroppedPext(url)) {
            return { action: 'deny' }
        }

        if (mainRendererSource) {
            if (!isAllowedRemoteRendererWindowOpen(url, mainRendererSource.origin)) {
                logger.main.warn('Blocked remote renderer window open', { url })
                return { action: 'deny' }
            }

            shell.openExternal(url)
            return { action: 'deny' }
        }

        shell.openExternal(url)
        return { action: 'deny' }
    })

    mainWindow.on('resized', (): void => {
        const { width, height } = mainWindow.getNormalBounds()
        State.set('settings.windowDimensions', { width, height })
    })

    mainWindow.on('moved', (): void => {
        const { x, y } = mainWindow.getNormalBounds()
        State.set('settings.windowPosition', { x, y })
    })

    mainWindow.on('close', event => {
        if (!isAppQuitting && State.get('settings.closeAppInTray')) {
            event.preventDefault()
            mainWindow.hide()
            return
        }

        const bounds = mainWindow.getBounds()
        const disp = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
        State.set('settings.lastDisplayId', disp.id)
    })

    powerMonitor.on('suspend', () => {
        inSleepMode = true
    })
    powerMonitor.on('resume', () => {
        inSleepMode = false
    })

    return { ready, window: mainWindow }
}
