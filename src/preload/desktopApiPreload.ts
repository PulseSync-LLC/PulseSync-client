import { contextBridge, ipcRenderer, webUtils } from 'electron'

import { BACKGROUND_IPC } from '@common/background'
import { DESKTOP_CORE_VERSION, DESKTOP_HOST_VERSION } from '@common/desktopRuntime/version'
import { LISTENING_IPC } from '@common/listening/types'

import packageJson from '../../packages/desktop-core/package.json'
import {
    DESKTOP_API_VERSION,
    type DesktopSettingsPatch,
    type DesktopStoreReleaseChannel,
    type PulseSyncDesktopApi,
} from '../common/desktopApi/contract'
import MainEvents from '../common/types/mainEvents'
import RendererEvents from '../common/types/rendererEvents'

import type { ClientBuildIdentity } from '@common/types/clientBuildIdentity'
import type { ClientHardwareIdentity } from '@common/types/clientHardwareIdentity'
import type { IpcRendererEvent } from 'electron'

export const buildPackageJson = packageJson as typeof packageJson & {
    buildInfo?: {
        VERSION?: string
        BRANCH?: string
        BUILD_TIME?: string
        SIGNATURE?: string
    }
}

export const buildIdentity = (): ClientBuildIdentity => ({
    origin: 'PulseSync-LLC/PulseSync-client',
    version: buildPackageJson.buildInfo?.VERSION || PULSESYNC_VERSION || buildPackageJson.version,
    commit: buildPackageJson.buildInfo?.BRANCH || PULSESYNC_BRANCH || 'unknown',
    builtAt: buildPackageJson.buildInfo?.BUILD_TIME || '',
    signatureAlgorithm: 'ed25519',
    signature: buildPackageJson.buildInfo?.SIGNATURE || '',
})

const subscribe = (channel: string, listener: (...args: unknown[]) => void) => {
    const wrapped = (_event: IpcRendererEvent, ...args: unknown[]) => listener(...args)
    ipcRenderer.on(channel, wrapped)

    return () => ipcRenderer.off(channel, wrapped)
}

const subscribePayload = <T>(channel: string, listener: (payload: T) => void) =>
    subscribe(channel, (...args) => listener((args.length > 1 ? args : args[0]) as T))

const subscribeVoid = (channel: string, listener: () => void) => subscribe(channel, () => listener())

const subscribePlayer = <T>(channel: string, listener: (payload: T) => void) => {
    const publish = (initialStatus = false) =>
        ipcRenderer.send(MainEvents.PLAYER_SUBSCRIPTIONS, {
            full: ipcRenderer.listenerCount(RendererEvents.TRACK_INFO) > 0,
            played: ipcRenderer.listenerCount(RendererEvents.SEND_TRACK) > 0,
            status: ipcRenderer.listenerCount(RendererEvents.PLAYBACK_STATUS) > 0,
            initialStatus,
        })
    const unsubscribe = subscribePayload(channel, listener)
    publish(channel === RendererEvents.PLAYBACK_STATUS)
    return () => {
        unsubscribe()
        publish()
    }
}

const getCollapsedSettingsSectionsKey = (addonId: string): string =>
    `addons.collapsedSettingsSections.addon_${encodeURIComponent(addonId).replace(/\./g, '%2E')}`

const normalizeCollapsedSettingsSections = (value: unknown): Record<string, boolean> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, collapsed]) => typeof collapsed === 'boolean'))
}

const trimTrailingPathSeparator = (value: string): string => value.replace(/[\\/]+$/, '')

const joinLinuxPath = (...parts: string[]): string =>
    parts.map((part, index) => (index === 0 ? trimTrailingPathSeparator(part) : part.replace(/^[\\/]+|[\\/]+$/g, ''))).join('/')

const getParentPath = (value: string): string => {
    const normalized = trimTrailingPathSeparator(value)
    const separatorIndex = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))

    return separatorIndex > 0 ? normalized.slice(0, separatorIndex) : normalized
}

const SETTINGS_KEYS = [
    'autoStartInTray',
    'openWindowOnManualLaunch',
    'autoStartMusic',
    'autoStartApp',
    'hardwareAcceleration',
    'deletePextAfterImport',
    'autoUpdateStoreAddons',
    'windowsNotificationSound',
    'closeAppInTray',
    'devSocket',
    'showDevFrame',
    'askSavePath',
    'saveAsMp3',
    'showModModalAfterInstall',
    'saveWindowPositionOnRestart',
    'saveWindowDimensionsOnRestart',
    'modSavePath',
] as const satisfies readonly (keyof DesktopSettingsPatch)[]

const applySettingsPatch = (patch: DesktopSettingsPatch): void => {
    for (const key of SETTINGS_KEYS) {
        const value = patch[key]

        if (value !== undefined) {
            ipcRenderer.send(MainEvents.ELECTRON_STORE_SET, `settings.${key}`, value)
        }
    }

    if (patch.autoStartApp !== undefined) {
        ipcRenderer.send(MainEvents.AUTO_START_APP, patch.autoStartApp)
    }

    if (patch.devSocket !== undefined) {
        ipcRenderer.send(patch.devSocket ? MainEvents.WEBSOCKET_START : MainEvents.WEBSOCKET_STOP)
    }
}

const selectLinuxAsarPath = async (defaultPath?: string): Promise<{ canceled: boolean; path: string | null }> => {
    const selectedPath = await ipcRenderer.invoke(MainEvents.DIALOG_OPEN_DIRECTORY, {
        defaultPath: defaultPath || '/opt/Яндекс Музыка',
    })

    if (!selectedPath || typeof selectedPath !== 'string') {
        return { canceled: true, path: null }
    }

    const asarCandidates = [joinLinuxPath(selectedPath, 'app.asar'), joinLinuxPath(selectedPath, 'resources', 'app.asar')]

    for (const candidate of asarCandidates) {
        const exists = await ipcRenderer.invoke(MainEvents.FILE_EVENT, RendererEvents.CHECK_FILE_EXISTS, candidate)

        if (exists) {
            return {
                canceled: false,
                path: getParentPath(candidate),
            }
        }
    }

    return { canceled: false, path: null }
}

const createPulseSyncDesktopApi = (): PulseSyncDesktopApi => ({
    background: {
        start: configuration => ipcRenderer.invoke(BACKGROUND_IPC.start, configuration),
        setPreferences: preferences => ipcRenderer.invoke(BACKGROUND_IPC.preferences, preferences),
        send: (event, payload) => ipcRenderer.send(BACKGROUND_IPC.send, event, payload),
        synchronizeCloud: (userId, enabled) => ipcRenderer.invoke(BACKGROUND_IPC.syncCloud, userId, enabled),
        getCloudState: userId => ipcRenderer.invoke(BACKGROUND_IPC.cloudState, userId),
        trayPageState: (page, userId, snapshot) => ipcRenderer.sendSync(BACKGROUND_IPC.trayPageState, page, userId, snapshot),
        checkAddonUpdates: () => ipcRenderer.invoke(BACKGROUND_IPC.checkAddons),
        onChange: listener => subscribePayload(BACKGROUND_IPC.changed, listener),
    },
    listening: {
        get: () => ipcRenderer.invoke(LISTENING_IPC.get),
        run: operation => ipcRenderer.invoke(LISTENING_IPC.run, operation),
        stop: () => ipcRenderer.invoke(LISTENING_IPC.stop),
        onChange: listener => subscribePayload(LISTENING_IPC.changed, listener),
    },
    apiVersion: DESKTOP_API_VERSION,

    async getRuntimeInfo() {
        const hardwareIdentity = (ipcRenderer.sendSync(MainEvents.GET_CLIENT_HARDWARE_IDENTITY) ?? null) as ClientHardwareIdentity | null

        const buildChannel = await ipcRenderer.invoke(MainEvents.GET_BUILD_CHANNEL).catch(() => null)

        return {
            apiVersion: DESKTOP_API_VERSION,
            hostVersion: DESKTOP_HOST_VERSION,
            coreVersion: DESKTOP_CORE_VERSION,
            buildChannel,
            platform: process.platform,
            isDev: Boolean(ipcRenderer.sendSync(MainEvents.ELECTRON_ISDEV)),
            isLinux: Boolean(ipcRenderer.sendSync(MainEvents.ELECTRON_ISLINUX)),
            isMac: Boolean(ipcRenderer.sendSync(MainEvents.ELECTRON_ISMAC)),
            buildIdentity: buildIdentity(),
            hardwareIdentity,
        }
    },

    lifecycle: {
        ready: () => ipcRenderer.send(MainEvents.UI_READY),
    },

    localization: {
        getSnapshot: () => ipcRenderer.sendSync(MainEvents.GET_LOCALIZATION_SNAPSHOT) ?? null,
    },

    window: {
        minimize: () => ipcRenderer.send(MainEvents.ELECTRON_WINDOW_MINIMIZE),

        maximize: () => ipcRenderer.send(MainEvents.ELECTRON_WINDOW_MAXIMIZE),

        close: closeToTray => ipcRenderer.send(MainEvents.ELECTRON_WINDOW_CLOSE, closeToTray),

        exit: () => ipcRenderer.send(MainEvents.ELECTRON_WINDOW_EXIT),

        isMaximized: () => ipcRenderer.invoke(MainEvents.ELECTRON_WINDOW_IS_MAXIMIZED),

        onMaximized: listener => subscribeVoid(MainEvents.ELECTRON_WINDOW_MAXIMIZED, listener),

        onUnmaximized: listener => subscribeVoid(MainEvents.ELECTRON_WINDOW_UNMAXIMIZED, listener),
    },

    updates: {
        start: () => ipcRenderer.send(MainEvents.UPDATER_START),

        check: request => ipcRenderer.send(MainEvents.CHECK_UPDATE, request ?? {}),

        install: () => ipcRenderer.send(MainEvents.UPDATE_INSTALL),

        getStatus: () => ipcRenderer.invoke(MainEvents.GET_UPDATE_STATUS),

        getBuildChannel: () => ipcRenderer.invoke(MainEvents.GET_BUILD_CHANNEL),

        getEffectiveChannel: () => ipcRenderer.invoke(MainEvents.GET_EFFECTIVE_UPDATE_CHANNEL),

        getChannelOverride: () => ipcRenderer.invoke(MainEvents.GET_UPDATE_CHANNEL_OVERRIDE),

        setChannelOverride: request => ipcRenderer.invoke(MainEvents.SET_UPDATE_CHANNEL_OVERRIDE, request),

        getSource: () => ipcRenderer.invoke(MainEvents.GET_UPDATE_SOURCE),

        setSource: source => ipcRenderer.invoke(MainEvents.SET_UPDATE_SOURCE, source),

        getClientChangelog: () => ipcRenderer.invoke(MainEvents.GET_CLIENT_CHANGELOG),

        getSeenAppPatchNotes: () => {
            const ids: unknown = ipcRenderer.sendSync(MainEvents.ELECTRON_STORE_GET, 'app.seenAppPatchNotes')
            return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
        },

        markAppPatchNotesSeen: ids => ipcRenderer.invoke(MainEvents.MARK_APP_PATCH_NOTES_SEEN, ids),

        getModChangelog: () => ipcRenderer.invoke(MainEvents.GET_MOD_CHANGELOG),

        needModalUpdate: () => ipcRenderer.invoke(MainEvents.NEED_MODAL_UPDATE),

        onCheck: listener => subscribePayload(RendererEvents.CHECK_UPDATE, listener),

        onAvailable: listener => subscribePayload(RendererEvents.UPDATE_AVAILABLE, listener),

        onDownloadProgress: listener => subscribePayload(RendererEvents.DOWNLOAD_UPDATE_PROGRESS, listener),

        onDownloadFinished: listener => subscribeVoid(RendererEvents.DOWNLOAD_UPDATE_FINISHED, listener),

        onDownloadFailed: listener => subscribePayload(RendererEvents.DOWNLOAD_UPDATE_FAILED, listener),
    },

    settings: {
        readCloudLocalState: (session, remote) => ipcRenderer.invoke(MainEvents.READ_CLOUD_LOCAL_STATE, session, remote),
        setCloudPendingDelete: (session, pending) => ipcRenderer.invoke(MainEvents.SET_CLOUD_PENDING_DELETE, session, pending),
        rememberCloudBaseline: (session, snapshot) => ipcRenderer.invoke(MainEvents.REMEMBER_CLOUD_BASELINE, session, snapshot),
        applyCloudSnapshot: (session, snapshot, expected) => ipcRenderer.invoke(MainEvents.APPLY_CLOUD_SNAPSHOT, session, snapshot, expected),
        onAddonSettingsChanged: listener => subscribePayload(RendererEvents.ADDON_SETTINGS_CHANGED, listener),
        getSnapshot: async () => {
            const [mod, startWithMusic] = await Promise.all([
                ipcRenderer.invoke(MainEvents.GET_INSTALLED_MOD_STATE),
                ipcRenderer.invoke(MainEvents.GET_START_WITH_MUSIC),
            ])
            return {
                settings: { ...ipcRenderer.sendSync(MainEvents.ELECTRON_STORE_GET, 'settings'), startWithMusic },
                mod: mod ?? {},
                app: ipcRenderer.sendSync(MainEvents.ELECTRON_STORE_GET, 'app') ?? {},
                addons: ipcRenderer.sendSync(MainEvents.ELECTRON_STORE_GET, 'addons') ?? {},
            }
        },

        updatePreferences: async patch => {
            if (patch.startWithMusic !== undefined) await ipcRenderer.invoke(MainEvents.SET_START_WITH_MUSIC, patch.startWithMusic)
            applySettingsPatch(patch)
        },

        getStoreReleaseChannel: (): DesktopStoreReleaseChannel | null => {
            const channel: unknown = ipcRenderer.sendSync(MainEvents.ELECTRON_STORE_GET, 'settings.storeReleaseChannel')
            return channel === 'stable' || channel === 'dev' ? channel : null
        },

        setStoreReleaseChannel: async channel => {
            await ipcRenderer.invoke(MainEvents.SET_STORE_RELEASE_CHANNEL, channel)
        },

        setLanguage: async language => {
            ipcRenderer.send(MainEvents.ELECTRON_STORE_SET, 'settings.language', language)
        },

        resetModState: async () => {
            ipcRenderer.send(MainEvents.ELECTRON_STORE_DELETE, 'mod')
        },
    },

    auth: {
        getToken: () => ipcRenderer.invoke(MainEvents.AUTH_GET_TOKEN),

        deleteToken: () => ipcRenderer.invoke(MainEvents.AUTH_DELETE_TOKEN),

        startBrowserAuth: () => ipcRenderer.invoke(MainEvents.START_BROWSER_AUTH),

        cancelBrowserAuth: () => ipcRenderer.invoke(MainEvents.CANCEL_BROWSER_AUTH),

        setStatus: payload => ipcRenderer.send(MainEvents.AUTH_STATUS, payload),

        sendPremiumToken: payload => ipcRenderer.send(MainEvents.SEND_PREMIUM_USER, payload),

        onSuccess: listener => subscribeVoid(RendererEvents.AUTH_SUCCESS, listener),

        onBanned: listener => subscribePayload(RendererEvents.AUTH_BANNED, listener),

        onPremiumTokenRequested: listener => subscribeVoid(RendererEvents.IS_PREMIUM_USER, listener),
    },

    system: {
        writeClipboardText: text => ipcRenderer.invoke(MainEvents.WRITE_CLIPBOARD_TEXT, text),

        openExternal: request => ipcRenderer.send(MainEvents.OPEN_EXTERNAL, request.url),

        showNotification: request => ipcRenderer.send(MainEvents.SHOW_NOTIFICATION, request),

        getInfo: () => ipcRenderer.invoke(MainEvents.GET_SYSTEM_INFO),

        getSubcomponentsMeta: () => ipcRenderer.invoke(MainEvents.GET_SUBCOMPONENTS_META),

        createLogArchive: () => ipcRenderer.invoke(MainEvents.GET_LOG_ARCHIVE),

        startWebsocket: () => ipcRenderer.send(MainEvents.WEBSOCKET_START),

        openAppDirectory: () =>
            ipcRenderer.send(MainEvents.OPEN_PATH, {
                action: 'appPath',
            }),

        openObsWidgetDirectory: () =>
            ipcRenderer.send(MainEvents.OPEN_PATH, {
                action: 'obsWidgetPath',
            }),

        openApplicationsDirectory: () =>
            ipcRenderer.send(MainEvents.OPEN_PATH, {
                action: 'openApplications',
            }),

        openPrivacySettings: () =>
            ipcRenderer.send(MainEvents.OPEN_PATH, {
                action: 'privacySettings',
            }),

        openMarkdownText: markdownContent => ipcRenderer.send(MainEvents.OPEN_FILE, markdownContent),

        checkSleepMode: () => ipcRenderer.invoke(MainEvents.CHECK_SLEEP_MODE),

        onOpenModal: listener => subscribePayload(RendererEvents.OPEN_MODAL, listener),

        onMacPermissionsRequired: listener => subscribeVoid(RendererEvents.REQUEST_MAC_PERMISSIONS, listener),

        onShowModModal: listener => subscribeVoid(RendererEvents.SHOW_MOD_MODAL, listener),
    },

    logs: {
        rendererError: text =>
            ipcRenderer.send(MainEvents.RENDERER_LOG, {
                error: true,
                text,
            }),

        reactError: payload => ipcRenderer.send(MainEvents.LOG_ERROR, payload),
    },

    music: {
        getStatus: () => ipcRenderer.invoke(MainEvents.GET_MUSIC_STATUS),

        getRunningStatus: () => ipcRenderer.invoke(MainEvents.GET_MUSIC_RUNNING_STATUS),

        getVersion: () => ipcRenderer.invoke(MainEvents.GET_MUSIC_VERSION),

        requestInstall: () => ipcRenderer.send(MainEvents.REQUEST_MUSIC_INSTALL),

        fixLinuxPermissions: () => ipcRenderer.invoke(MainEvents.FIX_LINUX_MUSIC_PERMISSIONS),

        selectLinuxAsarPath,

        refreshModInfo: () => ipcRenderer.send(MainEvents.REFRESH_MOD_INFO),

        requestTrackInfo: () => ipcRenderer.send(MainEvents.GET_TRACK_INFO),

        deleteYandexMusicApp: () => ipcRenderer.send(MainEvents.DELETE_YANDEX_MUSIC_APP),

        onClientReady: listener => subscribeVoid(RendererEvents.CLIENT_READY, listener),

        onYandexMusicUpdateRequired: listener => subscribeVoid(RendererEvents.SHOW_YANDEX_MUSIC_UPDATE_DIALOG, listener),

        onYandexMusicDeleteResult: listener =>
            subscribePayload(RendererEvents.DELETE_YANDEX_MUSIC_RESULT, payload => {
                const result = payload && typeof payload === 'object' ? payload : { success: false }

                listener(
                    result as {
                        success: boolean
                        message?: string
                    },
                )
            }),

        onPlaybackStatus: listener => subscribePlayer(RendererEvents.PLAYBACK_STATUS, listener),
        onTrackInfo: listener => subscribePlayer(RendererEvents.TRACK_INFO, listener),

        onTrackPlayedEnough: listener => subscribePlayer(RendererEvents.SEND_TRACK, listener),
    },

    mods: {
        getInstalledState: () => ipcRenderer.invoke(MainEvents.GET_INSTALLED_MOD_STATE),
        getReleases: () => ipcRenderer.invoke(MainEvents.GET_MOD_RELEASES),

        getSources: () => ipcRenderer.invoke(MainEvents.GET_MOD_SOURCES),

        selectSource: selection => ipcRenderer.invoke(MainEvents.SET_MOD_SOURCE, selection),

        prepareUpdate: request => ipcRenderer.send(MainEvents.PREPARE_MOD_UPDATE, request),

        install: request => ipcRenderer.send(MainEvents.INSTALL_MOD, request),

        remove: () => ipcRenderer.send(MainEvents.REMOVE_MOD),

        clearCache: () => ipcRenderer.send(MainEvents.CLEAR_MOD_CACHE),

        onUpdateCheckRequested: listener => subscribePayload(RendererEvents.CHECK_MOD_UPDATE, listener),

        onInstallStarted: listener => subscribePayload(RendererEvents.MOD_INSTALL_STARTED, listener),

        onUpdateDownloadStarted: listener => subscribePayload(RendererEvents.MOD_UPDATE_DOWNLOAD_STARTED, listener),

        onUpdateReady: listener => subscribePayload(RendererEvents.MOD_UPDATE_READY, listener),

        onDownloadProgress: listener => subscribePayload(RendererEvents.DOWNLOAD_PROGRESS, listener),

        onDownloadSuccess: listener => subscribePayload(RendererEvents.DOWNLOAD_SUCCESS, listener),

        onDownloadFailure: listener => subscribePayload(RendererEvents.DOWNLOAD_FAILURE, listener),

        onRemoveSuccess: listener => subscribePayload(RendererEvents.REMOVE_MOD_SUCCESS, listener),

        onRemoveFailure: listener => subscribePayload(RendererEvents.REMOVE_MOD_FAILURE, listener),

        onClearCacheSuccess: listener => subscribeVoid(RendererEvents.CLEAR_MOD_CACHE_SUCCESS, listener),

        onClearCacheFailure: listener => subscribePayload(RendererEvents.CLEAR_MOD_CACHE_FAILURE, listener),
    },

    addons: {
        runSettingsAction: (addonId, actionId) => ipcRenderer.invoke(MainEvents.RUN_ADDON_SETTINGS_ACTION, addonId, actionId),
        setSettingsSecret: (addonId, key, value) => ipcRenderer.invoke(MainEvents.SET_ADDON_SETTINGS_SECRET, addonId, key, value),
        getRecoverySnapshot: () => ipcRenderer.invoke(MainEvents.GET_ADDON_RECOVERY),
        retryRecovery: request => ipcRenderer.invoke(MainEvents.RETRY_ADDON_RECOVERY, request),
        onRecoveryChange: listener => subscribePayload(RendererEvents.ADDON_RECOVERY_CHANGED, listener),
        list: () => ipcRenderer.invoke(MainEvents.GET_ADDONS),

        setEnabled: request => ipcRenderer.invoke(MainEvents.SET_ADDON_ENABLED, request),

        saveOrganization: async organization => {
            ipcRenderer.send(MainEvents.ELECTRON_STORE_SET, 'addons.organization', organization)
        },

        getCollapsedSettingsSections: addonId =>
            normalizeCollapsedSettingsSections(ipcRenderer.sendSync(MainEvents.ELECTRON_STORE_GET, getCollapsedSettingsSectionsKey(addonId))),

        saveCollapsedSettingsSections: async (addonId, sections) => {
            ipcRenderer.send(MainEvents.ELECTRON_STORE_SET, getCollapsedSettingsSectionsKey(addonId), normalizeCollapsedSettingsSections(sections))
        },

        importPext: (source, fallbackUri) => {
            const filePath = typeof source === 'string' ? source : webUtils.getPathForFile(source) || fallbackUri
            return ipcRenderer.invoke(MainEvents.IMPORT_PEXT_FILE, filePath ?? '')
        },

        installStore: request => ipcRenderer.invoke(MainEvents.INSTALL_STORE_ADDON, request),

        packageArchive: request => ipcRenderer.invoke(MainEvents.PACKAGE_ADDON_ARCHIVE, request),

        exportArchive: request => ipcRenderer.invoke(MainEvents.EXPORT_ADDON, request),

        deleteDirectory: path => ipcRenderer.invoke(MainEvents.DELETE_ADDON_DIRECTORY, path),

        openDirectory: directoryName =>
            ipcRenderer.send(MainEvents.OPEN_PATH, {
                action: 'theme',
                themeName: directoryName,
            }),

        openRootDirectory: () =>
            ipcRenderer.send(MainEvents.OPEN_PATH, {
                action: 'addonsPath',
            }),

        refreshClients: () => ipcRenderer.send(MainEvents.REFRESH_EXTENSIONS),

        createNew: () => ipcRenderer.invoke(MainEvents.CREATE_NEW_EXTENSION),

        projects: {
            open: request => ipcRenderer.invoke(MainEvents.ADDON_PROJECT_OPEN, request),
            close: id => ipcRenderer.invoke(MainEvents.ADDON_PROJECT_CLOSE, id),
            resetLink: id => ipcRenderer.invoke(MainEvents.ADDON_PROJECT_RESET_LINK, id),
            readText: (id, document) => ipcRenderer.invoke(MainEvents.ADDON_PROJECT_READ_TEXT, id, document),
            writeText: (id, document, content, expectedContent) =>
                ipcRenderer.invoke(MainEvents.ADDON_PROJECT_WRITE_TEXT, id, document, content, expectedContent),
            pickImage: (id, name) => ipcRenderer.invoke(MainEvents.ADDON_PROJECT_PICK_IMAGE, id, name),
            imageDataUrl: (id, relativePath) => ipcRenderer.invoke(MainEvents.ADDON_PROJECT_IMAGE_DATA_URL, id, relativePath),
        },

        files: {
            exists: targetPath => ipcRenderer.invoke(MainEvents.ADDON_FILE_EXISTS, targetPath),

            readConfigText: targetPath => ipcRenderer.invoke(MainEvents.ADDON_CONFIG_READ, targetPath),
            createSchema: (targetPath, content) => ipcRenderer.invoke(MainEvents.ADDON_SCHEMA_CREATE, targetPath, content),
            readText: (targetPath, encoding) => ipcRenderer.invoke(MainEvents.ADDON_FILE_READ_TEXT, targetPath, encoding),

            writeText: (targetPath, content, mergeSettings) =>
                ipcRenderer.invoke(MainEvents.ADDON_FILE_WRITE_TEXT, targetPath, content, mergeSettings),

            readBase64: targetPath => ipcRenderer.invoke(MainEvents.ADDON_FILE_READ_BASE64, targetPath),

            writeBase64: (targetPath, base64) => ipcRenderer.invoke(MainEvents.ADDON_FILE_WRITE_BASE64, targetPath, base64),

            asDataUrl: targetPath => ipcRenderer.invoke(MainEvents.ADDON_FILE_AS_DATA_URL, targetPath),

            copyInto: request => ipcRenderer.invoke(MainEvents.ADDON_FILE_COPY_INTO, request),

            openDialog: request => ipcRenderer.invoke(MainEvents.ADDON_FILE_OPEN_DIALOG, request),
        },

        onOpenRequested: listener => subscribePayload(RendererEvents.OPEN_ADDON, listener),
    },

    widgets: {
        getObsStatus: () => ipcRenderer.invoke(MainEvents.CHECK_OBS_WIDGET_INSTALLED, 'status'),
        checkObsInstalled: () => ipcRenderer.invoke(MainEvents.CHECK_OBS_WIDGET_INSTALLED),

        downloadObs: () => ipcRenderer.send(MainEvents.DOWNLOAD_OBS_WIDGET),

        removeObs: () => ipcRenderer.send(MainEvents.REMOVE_OBS_WIDGET),

        getObsPath: () => ipcRenderer.invoke(MainEvents.GET_OBS_WIDGET_PATH),

        openObsPreview: () => ipcRenderer.invoke(MainEvents.OPEN_OBS_WIDGET_PREVIEW),

        onDownloadProgress: listener => subscribePayload(RendererEvents.DOWNLOAD_OBS_WIDGET_PROGRESS, listener),

        onDownloadSuccess: listener => subscribeVoid(RendererEvents.DOWNLOAD_OBS_WIDGET_SUCCESS, listener),

        onDownloadFailure: listener => subscribePayload(RendererEvents.DOWNLOAD_OBS_WIDGET_FAILURE, listener),

        onRemoveSuccess: listener => subscribeVoid(RendererEvents.REMOVE_OBS_WIDGET_SUCCESS, listener),

        onRemoveFailure: listener => subscribePayload(RendererEvents.REMOVE_OBS_WIDGET_FAILURE, listener),
    },
})

export const exposePulseSyncDesktop = (): void => {
    contextBridge.exposeInMainWorld('pulsesyncDesktop', createPulseSyncDesktopApi())
}
