import os from 'node:os'

import { app, clipboard, ipcMain, session as electronSession, session } from 'electron'

import { installExtension, updateExtensions } from 'electron-chrome-web-store'
import path from 'path'

import { isDevmark } from '@common/appConfig'
import { DESKTOP_CORE_VERSION } from '@common/desktopRuntime/version'

import MainEvents from '../../../common/types/mainEvents'
import RendererEvents from '../../../common/types/rendererEvents'
import { addMainBreadcrumb, captureMainException, setMainErrorTrackingUser } from '../../shared/errorTracking'
import { t } from '../../shared/i18n'
import logger from '../../shared/logger'
import {
    getBuildUpdateChannel,
    getEffectiveUpdateChannel,
    getUpdateChannelOverride,
    setUpdateChannelOverride,
    validateUpdateChannelOverride,
} from '../../shared/updater/updateChannel'
import { getUpdateSource, normalizeUpdateSource, setUpdateSource } from '../../shared/updater/updateSource'
import isAppDev from '../../shared/utils/isAppDev'
import { cancelBrowserAuthFlow, openBrowserAuthFlow } from '../auth/browserAuth'
import { currentAuthSessionId, deleteAuthToken, getAuthToken } from '../auth/session'
import { registerBackgroundEvents } from '../background'
import { showBackgroundNotification } from '../backgroundNotifications'
import { backgroundTasks } from '../backgroundTasks'
import { applyCloudSnapshot, readCloudLocalState, rememberCloudBaseline, setCloudPendingDelete } from '../cloudSettings'
import { inSleepMode, mainWindow } from '../createWindow'
import { get_current_track, sendAuthorizationStatus } from '../httpServer'
import { listening, registerListeningEvents } from '../listening'
import { refreshInstalledModState } from '../mod/integrity'
import { getModSourceSelection, normalizeModSourceSelection, setModSourceSelection } from '../mod/modSource'
import { getModBranchBuildSummaries, getModReleaseForSelection } from '../mod/network/releaseCatalog'
import { nativeGetHardwareIdentity } from '../nativeModules'
import { obsWidgetManager } from '../obsWidget/obsWidgetManager'
import { realtime } from '../realtime'
import { checkRendererUpdate, installRendererUpdate, publishRendererUpdateStatus } from '../rendererUpdate'
import { isAllowedRemoteRendererUrl } from '../security/remoteRendererPolicy'
import { setAutoStartEnabled } from '../startup/loginItem'
import { getStartWithMusic, setStartWithMusic } from '../startup/musicStartup'
import { updated } from '../startup/runtimeState'
import { getState } from '../state'
import { isUiReady, markUiReady } from '../uiReady'
import { UpdateStatus } from '../updater/constants/updateStatus'
import { CLIENT_REPO, listStableGitHubReleases, normalizeGitHubTagVersion } from '../updater/githubReleaseResolver'
import { getUpdater } from '../updater/updater'
import { isLinux, isMac } from '../utils/appUtils'
import { registerAddonPackageEvents } from './addonPackageEvents'
import { registerLogArchiveEvent, registerLoggingEvents } from './diagnosticsEvents'
import { registerMusicStatusEvents, registerYandexMusicEvents } from './musicEvents'
import { registerShellEvents } from './shellEvents'

import type { DesktopSetUpdateChannelOverrideRequest } from '../../../common/desktopApi/contract'
import type { BrowserWindow } from 'electron'

const updater = getUpdater()
const State = getState()
let reqModal = 0
export let authorized = false
let pendingAddonOpen: string | null = null
let updaterStartListenerBound = false
const MOD_REPO = {
    owner: 'PulseSync-LLC',
    repo: 'PulseSync-mod',
} as const
const REMOTE_RENDERER_CACHE_MISS_EXTENSIONS = new Set(['.woff', '.woff2', '.ttf', '.otf'])

const toUnixSeconds = (dateValue: string | null | undefined): number => {
    if (!dateValue) {
        return 0
    }

    const timestamp = new Date(dateValue).getTime()
    return Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : 0
}

const getCurrentUpdateStatus = () => updater.getStatus()

const ensureUpdateSourceSwitchAllowed = () => {
    if (updater.isBusy()) {
        throw new Error('UPDATE_SOURCE_BUSY')
    }
}

function launchExtensionBackgroundWorkers(session = electronSession.defaultSession) {
    return Promise.all(
        session.extensions.getAllExtensions().map(async extension => {
            const manifest = extension.manifest
            if (manifest.manifest_version === 3 && manifest?.background?.service_worker) {
                await session.serviceWorkers.startWorkerForScope(extension.url)
            }
        }),
    )
}

function isRemoteRendererCacheMiss(details: Electron.OnErrorOccurredListenerDetails): boolean {
    if (details.error !== 'net::ERR_CACHE_MISS') {
        return false
    }

    try {
        const url = new URL(details.url)
        if (url.hostname !== 'pulsesync.dev' || !/^\/app\/[^/]+\/versions\//u.test(url.pathname)) {
            return false
        }

        return REMOTE_RENDERER_CACHE_MISS_EXTENSIONS.has(path.extname(url.pathname).toLowerCase())
    } catch {
        return false
    }
}

function getRemoteRendererResourceUrl(rawUrl: string): string | null {
    if (!isAllowedRemoteRendererUrl(rawUrl, false)) return null
    const url = new URL(rawUrl)
    if (!/\/versions\/\d+\/(?:assets\/.*\.(?:css|js)|rendererAssetWorker-[\w-]+\.js)$/u.test(url.pathname)) return null
    return `${url.origin}${url.pathname}`
}

function getRemoteRendererResponse(details?: Electron.OnResponseStartedListenerDetails) {
    const headers = Object.entries(details?.responseHeaders ?? {})
    const header = (name: string) => headers.find(([key]) => key.toLowerCase() === name)?.[1].join(', ') ?? null
    return {
        statusCode: details?.statusCode ?? null,
        contentType: header('content-type'),
        contentEncoding: header('content-encoding'),
        contentLength: header('content-length'),
        rayId: header('cf-ray'),
    }
}

async function registerAppReadyEvents(): Promise<void> {
    const filter = { urls: ['*://pulsesync.dev/*', '*://*.pulsesync.dev/*', 'https://pulsesync-llc.github.io/PulseSync-renderer/app/*'] }
    const resourceFilter = { urls: filter.urls.map(url => `${url}versions/*`) }
    const requests = new Map<number, { startedAt: number; response?: ReturnType<typeof getRemoteRendererResponse> }>()
    const { webRequest } = session.defaultSession
    webRequest.onBeforeRequest(resourceFilter, (details, callback) => {
        if (getRemoteRendererResourceUrl(details.url)) requests.set(details.id, { startedAt: performance.now() })
        callback({})
    })
    // onErrorOccurred omits response headers even when a transfer fails after the first byte.
    webRequest.onResponseStarted(resourceFilter, details => {
        const request = requests.get(details.id)
        if (request) request.response = getRemoteRendererResponse(details)
    })
    const logResourceRequest = (
        details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails | Electron.OnBeforeRedirectListenerDetails,
        error: string | null = null,
    ) => {
        const request = requests.get(details.id)
        requests.delete(details.id)
        const url = getRemoteRendererResourceUrl(details.url)
        if (!url) return null

        const resource = { url, requestId: details.id, resourceType: details.resourceType, fromCache: details.fromCache }
        const response = request?.response ?? getRemoteRendererResponse('statusCode' in details ? details : undefined)
        const durationMs = request ? Math.round(performance.now() - request.startedAt) : null
        const record = { ...resource, ...response, method: details.method, durationMs, error }
        const level = error || (response.statusCode ?? 0) >= 400 ? 'error' : 'info'
        logger.http[level](`Remote renderer resource ${JSON.stringify(record)}`)
        return error ? { ...resource, error } : { ...resource, ...response }
    }
    webRequest.onBeforeRedirect(resourceFilter, logResourceRequest)
    webRequest.onErrorOccurred(filter, details => {
        const resource = logResourceRequest(details, details.error)
        if (resource) {
            addMainBreadcrumb('pulsesync.renderer.resource', 'Remote renderer resource request failed', resource)
            if (details.resourceType === 'stylesheet' && details.error !== 'net::ERR_ABORTED') {
                captureMainException(
                    new Error(`Remote renderer stylesheet request failed (${details.error}): ${resource.url}`),
                    'renderer/stylesheet',
                )
            }
            return
        }
        if (isRemoteRendererCacheMiss(details)) {
            logger.http.debug(`HTTP CACHE MISS: ${details.method} ${details.url} (from ${details.webContentsId})`)
            return
        }

        logger.http.error(`HTTP ERROR: ${details.error} — ${details.method} ${details.url} (from ${details.webContentsId})`)
    })
    webRequest.onCompleted(filter, details => {
        const resource = logResourceRequest(details)
        if (!resource || (details.resourceType !== 'stylesheet' && details.statusCode < 400)) return
        addMainBreadcrumb('pulsesync.renderer.resource', 'Remote renderer resource response', resource)
        if (details.resourceType === 'stylesheet' && details.statusCode >= 400) {
            captureMainException(
                new Error(`Remote renderer stylesheet request failed (HTTP ${details.statusCode}): ${resource.url}`),
                'renderer/stylesheet',
            )
        }
    })
    if (isAppDev) {
        try {
            await installExtension('fmkadmapgofadopljbjfkapdkoienihi')
            await updateExtensions()
            await launchExtensionBackgroundWorkers()
        } catch (e) {
            logger.main.error(e)
        }
    }
}

export const queueAddonOpen = (addonName: string): void => {
    pendingAddonOpen = addonName
    tryOpenPendingAddon()
}

const tryOpenPendingAddon = (): void => {
    if (!authorized || !isUiReady() || !pendingAddonOpen || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(RendererEvents.OPEN_ADDON, pendingAddonOpen)
    pendingAddonOpen = null
}

const registerWindowEvents = (): void => {
    ipcMain.handle(MainEvents.ELECTRON_WINDOW_IS_MAXIMIZED, () => mainWindow.isMaximized())

    mainWindow.on('maximize', () => {
        mainWindow.webContents.send(MainEvents.ELECTRON_WINDOW_MAXIMIZED)
    })

    mainWindow.on('unmaximize', () => {
        mainWindow.webContents.send(MainEvents.ELECTRON_WINDOW_UNMAXIMIZED)
    })

    ipcMain.on(MainEvents.ELECTRON_WINDOW_MINIMIZE, () => {
        mainWindow.minimize()
    })
    ipcMain.on(MainEvents.ELECTRON_WINDOW_EXIT, () => {
        logger.main.info(t('main.events.exitApp'))
        app.quit()
    })
    ipcMain.on(MainEvents.ELECTRON_WINDOW_MAXIMIZE, () => {
        if (mainWindow.isMaximized()) {
            mainWindow.unmaximize()
        } else {
            mainWindow.maximize()
        }
    })
    ipcMain.on(MainEvents.ELECTRON_WINDOW_CLOSE, (_event, val: boolean) => {
        if (val) {
            mainWindow.hide()
            return
        }

        app.quit()
    })
}

const registerSystemEvents = (window: BrowserWindow): void => {
    ipcMain.handle(MainEvents.WRITE_CLIPBOARD_TEXT, (event, text: unknown) => {
        if (event.sender.id !== window.webContents.id) {
            throw new Error('Blocked clipboard write from an untrusted renderer')
        }
        if (typeof text !== 'string') {
            throw new TypeError('Clipboard text must be a string')
        }

        clipboard.writeText(text)
    })
    ipcMain.on(MainEvents.ELECTRON_ISDEV, event => {
        event.returnValue = isAppDev || isDevmark
    })
    ipcMain.on(MainEvents.ELECTRON_ISMAC, async event => {
        event.returnValue = isMac()
    })
    ipcMain.on(MainEvents.ELECTRON_ISLINUX, async event => {
        event.returnValue = isLinux()
    })
    ipcMain.on(MainEvents.GET_CLIENT_HARDWARE_IDENTITY, event => {
        event.returnValue = nativeGetHardwareIdentity()
    })
    ipcMain.handle(MainEvents.GET_BUILD_CHANNEL, async () => getBuildUpdateChannel())
    ipcMain.handle(MainEvents.GET_EFFECTIVE_UPDATE_CHANNEL, async () => getEffectiveUpdateChannel())
    ipcMain.handle(MainEvents.GET_UPDATE_CHANNEL_OVERRIDE, async () => getUpdateChannelOverride())
    ipcMain.handle(MainEvents.GET_UPDATE_SOURCE, async () => getUpdateSource())
    ipcMain.handle(MainEvents.GET_UPDATE_STATUS, async () => getCurrentUpdateStatus())
    ipcMain.handle(MainEvents.GET_MOD_RELEASES, async () => {
        const stableSource = getUpdateSource()
        const selection = getModSourceSelection()
        const release = await getModReleaseForSelection(selection, stableSource)
        return release ? [release] : []
    })
    ipcMain.handle(MainEvents.GET_INSTALLED_MOD_STATE, () => refreshInstalledModState())
    ipcMain.handle(MainEvents.GET_MOD_SOURCES, async () => {
        const branches = await getModBranchBuildSummaries()
        const selected = getModSourceSelection()

        return { branches, selected }
    })
    ipcMain.handle(MainEvents.SET_MOD_SOURCE, async (_event, value) => {
        const selection = normalizeModSourceSelection(value)
        if (!selection) throw new Error('INVALID_MOD_SOURCE')

        const release = await getModReleaseForSelection(selection, getUpdateSource())
        if (!release) throw new Error('MOD_SOURCE_UNAVAILABLE')

        return {
            release,
            selection: setModSourceSelection(selection),
        }
    })
    ipcMain.handle(MainEvents.GET_CLIENT_CHANGELOG, async () => {
        const releases = await listStableGitHubReleases(CLIENT_REPO)

        return releases.map(release => ({
            id: release.id,
            version: normalizeGitHubTagVersion(release.tag_name),
            changelog: release.body ?? '',
            createdAt: toUnixSeconds(release.published_at),
        }))
    })
    ipcMain.handle(MainEvents.GET_MOD_CHANGELOG, async () => {
        const releases = await listStableGitHubReleases(MOD_REPO)

        return releases.map(release => ({
            id: String(release.id),
            version: normalizeGitHubTagVersion(release.tag_name),
            description: release.body ?? '',
            createdAt: toUnixSeconds(release.published_at),
        }))
    })
    ipcMain.handle(MainEvents.SET_UPDATE_CHANNEL_OVERRIDE, async (_event, request: DesktopSetUpdateChannelOverrideRequest | string | null) => {
        ensureUpdateSourceSwitchAllowed()
        const isLegacyRequest = typeof request === 'string' || request === null
        const channel = isLegacyRequest ? request : request.channel
        const allowDevToBetaSwitch = !isLegacyRequest && request.allowDevToBetaSwitch === true
        const previousEffectiveChannel = getEffectiveUpdateChannel()
        const nextOverride = validateUpdateChannelOverride(channel, allowDevToBetaSwitch)
        const nextEffectiveChannel = nextOverride ?? getBuildUpdateChannel()

        if (previousEffectiveChannel !== nextEffectiveChannel) {
            await updater.changePreferences(
                () => setUpdateChannelOverride(nextOverride, allowDevToBetaSwitch),
                `channel-switch:${previousEffectiveChannel}->${nextEffectiveChannel}`,
            )
        } else {
            setUpdateChannelOverride(nextOverride, allowDevToBetaSwitch)
        }

        updater.reloadFeed()

        return {
            buildChannel: getBuildUpdateChannel(),
            overrideChannel: nextOverride,
            effectiveChannel: nextEffectiveChannel,
        }
    })
    ipcMain.handle(MainEvents.SET_UPDATE_SOURCE, async (_event, source: string | null) => {
        ensureUpdateSourceSwitchAllowed()

        const previousSource = getUpdateSource()
        const nextSource = normalizeUpdateSource(source) ?? 'backend'

        if (previousSource !== nextSource) {
            await updater.changePreferences(() => setUpdateSource(nextSource), `source-switch:${previousSource}->${nextSource}`)
        } else {
            setUpdateSource(nextSource)
        }

        updater.reloadFeed()
        if (previousSource !== nextSource) {
            await checkRendererUpdate()
        }

        return {
            source: nextSource,
        }
    })
    ipcMain.on(MainEvents.ELECTRON_STORE_GET, (event, val) => {
        event.returnValue = val === 'tokens' || (typeof val === 'string' && val.startsWith('tokens.')) ? undefined : State.get(val)
    })
    ipcMain.handle(MainEvents.READ_CLOUD_LOCAL_STATE, (_event, session, remote) => readCloudLocalState(session, remote))
    ipcMain.handle(MainEvents.SET_CLOUD_PENDING_DELETE, (_event, session, pending) => setCloudPendingDelete(session, pending))
    ipcMain.handle(MainEvents.REMEMBER_CLOUD_BASELINE, (_event, session, snapshot) => rememberCloudBaseline(session, snapshot))
    ipcMain.handle(MainEvents.APPLY_CLOUD_SNAPSHOT, (_event, session, snapshot, expected) => applyCloudSnapshot(session, snapshot, expected))
    ipcMain.on(MainEvents.ELECTRON_STORE_SET, (_event, key, val) => {
        if (typeof key !== 'string' || /^(tokens|mod)(\.|$)/u.test(key)) return
        State.set(key, val)
    })
    ipcMain.on(MainEvents.ELECTRON_STORE_DELETE, (_event, key) => {
        if (typeof key !== 'string' || /^(tokens|mod)(\.|$)/u.test(key)) return
        State.delete(key)
    })
    ipcMain.handle(MainEvents.MARK_APP_PATCH_NOTES_SEEN, (_event, ids: unknown) => {
        if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) throw new Error('Invalid patch note IDs')
        const storedIds: unknown = State.get('app.seenAppPatchNotes')
        const seenIds = Array.isArray(storedIds) ? storedIds.filter((id): id is string => typeof id === 'string') : []
        State.set('app.seenAppPatchNotes', [...new Set([...seenIds, ...ids])])
    })
    ipcMain.handle(MainEvents.SET_STORE_RELEASE_CHANNEL, (_event, channel: unknown) => {
        if (channel !== 'stable' && channel !== 'dev') throw new Error('Invalid store release channel')
        State.set('settings.storeReleaseChannel', channel)
    })
    ipcMain.handle(MainEvents.GET_SYSTEM_INFO, async () => ({
        appVersion: DESKTOP_CORE_VERSION,
        osType: os.type(),
        osRelease: os.release(),
        cpu: os.cpus(),
        memory: os.totalmem(),
        freeMemory: os.freemem(),
        arch: os.arch(),
    }))
    ipcMain.on(MainEvents.UI_READY, () => {
        markUiReady()
        publishRendererUpdateStatus()
        tryOpenPendingAddon()
        get_current_track()
    })
}

const registerAutoStartEvent = (): void => {
    ipcMain.handle(MainEvents.GET_START_WITH_MUSIC, () => getStartWithMusic())
    ipcMain.handle(MainEvents.SET_START_WITH_MUSIC, (_event, enabled: unknown) => setStartWithMusic(enabled))
    ipcMain.on(MainEvents.AUTO_START_APP, (_event, enabled: boolean) => {
        setAutoStartEnabled(enabled)
    })
}

const registerUpdateEvents = (): void => {
    ipcMain.on(MainEvents.UPDATE_INSTALL, async () => {
        if (updater.getStatus() === UpdateStatus.DOWNLOADED) {
            await updater.install()
            return
        }
        if (!(await installRendererUpdate()) && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(RendererEvents.DOWNLOAD_UPDATE_FAILED, { phase: 'install', code: 'renderer-install-failed' })
        }
    })

    ipcMain.on(MainEvents.CHECK_UPDATE, async (_event, args: { hard?: boolean; manual?: boolean }) => {
        updater.reloadFeed()
        await checkOrFindUpdate(args?.hard, args?.manual)
    })

    ipcMain.on(MainEvents.UPDATER_START, async () => {
        if (!updaterStartListenerBound) {
            updaterStartListenerBound = true
            updater.onUpdate(version => {
                mainWindow.webContents.send(RendererEvents.UPDATE_AVAILABLE, { kind: 'client', version })
            })
        }
        updater.start()
        if (updater.getStatus() === UpdateStatus.DOWNLOADED) await updater.check(true)
    })
}

const registerAuthEvents = (): void => {
    ipcMain.on(MainEvents.AUTH_STATUS, (_event, data: any) => {
        // Rehydrating the UI can fail temporarily while the main-owned session remains valid.
        // Confirmed logout and revocation clear it through authSessionEvents.
        if (!data.status && authorized && realtime.userId && currentAuthSessionId()) return
        authorized = data.status
        backgroundTasks.setUser(data.status && typeof data.user?.id === 'string' ? data.user.id : '')
        if (!data.status) realtime.stop()
        setMainErrorTrackingUser(data.status ? data.user : null)
        sendAuthorizationStatus(authorized)
        tryOpenPendingAddon()
    })
    ipcMain.handle(MainEvents.AUTH_GET_TOKEN, () => getAuthToken())
    ipcMain.handle(MainEvents.AUTH_DELETE_TOKEN, () => {
        listening.stop()
        return deleteAuthToken()
    })
    ipcMain.handle(MainEvents.START_BROWSER_AUTH, () => openBrowserAuthFlow())
    ipcMain.handle(MainEvents.CANCEL_BROWSER_AUTH, async () => {
        cancelBrowserAuthFlow()
        await deleteAuthToken()
        authorized = false
        sendAuthorizationStatus(false)
        return { success: true }
    })
}

const registerNotificationEvents = (): void => {
    ipcMain.on(MainEvents.SHOW_NOTIFICATION, (_event, data: any) => {
        showBackgroundNotification(data.title, data.body)
    })
    ipcMain.handle(MainEvents.NEED_MODAL_UPDATE, async () => {
        if (reqModal <= 0) {
            reqModal++
            return updated
        }
        return false
    })
}

const registerSleepModeEvent = (): void => {
    ipcMain.handle(MainEvents.CHECK_SLEEP_MODE, async () => inSleepMode)
}

export const handleEvents = (window: BrowserWindow): void => {
    registerBackgroundEvents(window, {
        authorized: () => authorized,
        clearAuthorization: () => {
            authorized = false
            setMainErrorTrackingUser(null)
            sendAuthorizationStatus(false)
        },
    })
    registerListeningEvents(window)
    registerWindowEvents()
    registerAppReadyEvents()
    registerSystemEvents(window)
    registerShellEvents()
    registerAutoStartEvent()
    registerMusicStatusEvents()
    registerUpdateEvents()
    registerAuthEvents()
    registerLoggingEvents()
    registerNotificationEvents()
    registerLogArchiveEvent()
    registerSleepModeEvent()
    registerAddonPackageEvents({ isAuthorized: () => authorized, queueAddonOpen })
    registerYandexMusicEvents(window)
    obsWidgetManager(window, app)
}

export const checkOrFindUpdate = async (hard?: boolean, manual = false) => {
    logger.updater.info('Check update')
    const status = await updater.check(manual, { suppressUpToDateEvent: true })
    if (status === UpdateStatus.DOWNLOADED && hard) {
        await updater.install()
    } else if (status === UpdateStatus.IDLE || status === null) {
        const rendererUpdateAvailable = await checkRendererUpdate(manual)
        if (!rendererUpdateAvailable && status === null) {
            mainWindow.webContents.send(RendererEvents.CHECK_UPDATE, { updateAvailable: false, manual })
        }
    }
}
