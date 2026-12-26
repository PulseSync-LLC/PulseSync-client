import type { PulseSyncDesktopApi } from '@common/desktopApi/contract'

function requireDesktopApi(): PulseSyncDesktopApi {
    const api = window.pulsesyncDesktop
    if (!api) {
        throw new Error('PulseSync desktop API is unavailable')
    }
    return api
}

export const desktopApi = {
    get background() {
        return requireDesktopApi().background
    },
    get apiVersion() {
        return requireDesktopApi().apiVersion
    },
    getRuntimeInfo() {
        return requireDesktopApi().getRuntimeInfo()
    },
    listening: {
        supported: () => typeof requireDesktopApi().listening?.get === 'function',
        get: () => requireDesktopApi().listening.get(),
        run: (operation: Parameters<PulseSyncDesktopApi['listening']['run']>[0]) => requireDesktopApi().listening.run(operation),
        stop: () => requireDesktopApi().listening.stop(),
        onChange: (listener: Parameters<PulseSyncDesktopApi['listening']['onChange']>[0]) => requireDesktopApi().listening.onChange(listener),
    },
    lifecycle: {
        ready: () => requireDesktopApi().lifecycle.ready(),
    },
    window: {
        minimize: () => requireDesktopApi().window.minimize(),
        maximize: () => requireDesktopApi().window.maximize(),
        close: (closeToTray: boolean) => requireDesktopApi().window.close(closeToTray),
        exit: () => requireDesktopApi().window.exit(),
        isMaximized: () => requireDesktopApi().window.isMaximized(),
        onMaximized: (listener: () => void) => requireDesktopApi().window.onMaximized(listener),
        onUnmaximized: (listener: () => void) => requireDesktopApi().window.onUnmaximized(listener),
    },
    updates: {
        start: () => requireDesktopApi().updates.start(),
        check: (request?: Parameters<PulseSyncDesktopApi['updates']['check']>[0]) => requireDesktopApi().updates.check(request),
        install: () => requireDesktopApi().updates.install(),
        getStatus: () => requireDesktopApi().updates.getStatus(),
        getBuildChannel: () => requireDesktopApi().updates.getBuildChannel(),
        getEffectiveChannel: () => requireDesktopApi().updates.getEffectiveChannel(),
        getChannelOverride: () => requireDesktopApi().updates.getChannelOverride(),
        setChannelOverride: (request: Parameters<PulseSyncDesktopApi['updates']['setChannelOverride']>[0]) =>
            requireDesktopApi().updates.setChannelOverride(request),
        getSource: () => requireDesktopApi().updates.getSource(),
        setSource: (source: string | null) => requireDesktopApi().updates.setSource(source),
        getClientChangelog: () => requireDesktopApi().updates.getClientChangelog(),
        getSeenAppPatchNotes: () => requireDesktopApi().updates.getSeenAppPatchNotes(),
        markAppPatchNotesSeen: (ids: string[]) => requireDesktopApi().updates.markAppPatchNotesSeen(ids),
        getModChangelog: () => requireDesktopApi().updates.getModChangelog(),
        needModalUpdate: () => requireDesktopApi().updates.needModalUpdate(),
        onCheck: (listener: (payload: unknown) => void) => requireDesktopApi().updates.onCheck(listener),
        onAvailable: (listener: Parameters<PulseSyncDesktopApi['updates']['onAvailable']>[0]) => requireDesktopApi().updates.onAvailable(listener),
        onDownloadProgress: (listener: (progress: unknown) => void) => requireDesktopApi().updates.onDownloadProgress(listener),
        onDownloadFinished: (listener: () => void) => requireDesktopApi().updates.onDownloadFinished(listener),
        onDownloadFailed: (listener: Parameters<PulseSyncDesktopApi['updates']['onDownloadFailed']>[0]) =>
            requireDesktopApi().updates.onDownloadFailed(listener),
    },
    settings: {
        supportsCloudSync: () => typeof requireDesktopApi().settings.readCloudLocalState === 'function',
        readCloudLocalState: (...args: Parameters<PulseSyncDesktopApi['settings']['readCloudLocalState']>) =>
            requireDesktopApi().settings.readCloudLocalState(...args),
        setCloudPendingDelete: (...args: Parameters<PulseSyncDesktopApi['settings']['setCloudPendingDelete']>) =>
            requireDesktopApi().settings.setCloudPendingDelete(...args),
        rememberCloudBaseline: (...args: Parameters<PulseSyncDesktopApi['settings']['rememberCloudBaseline']>) =>
            requireDesktopApi().settings.rememberCloudBaseline(...args),
        applyCloudSnapshot: (...args: Parameters<PulseSyncDesktopApi['settings']['applyCloudSnapshot']>) =>
            requireDesktopApi().settings.applyCloudSnapshot(...args),
        onAddonSettingsChanged: (listener: (addonId: string) => void) =>
            requireDesktopApi().settings.onAddonSettingsChanged?.(listener) ?? (() => {}),
        getSnapshot: () => requireDesktopApi().settings.getSnapshot(),
        updatePreferences: (patch: Parameters<PulseSyncDesktopApi['settings']['updatePreferences']>[0]) =>
            requireDesktopApi().settings.updatePreferences(patch),
        getStoreReleaseChannel: () => requireDesktopApi().settings.getStoreReleaseChannel(),
        setStoreReleaseChannel: (channel: Parameters<PulseSyncDesktopApi['settings']['setStoreReleaseChannel']>[0]) =>
            requireDesktopApi().settings.setStoreReleaseChannel(channel),
        setLanguage: (language: string) => requireDesktopApi().settings.setLanguage(language),
        resetModState: () => requireDesktopApi().settings.resetModState(),
    },
    auth: {
        getToken: () => requireDesktopApi().auth.getToken(),
        deleteToken: () => requireDesktopApi().auth.deleteToken(),
        startBrowserAuth: () => requireDesktopApi().auth.startBrowserAuth(),
        cancelBrowserAuth: () => requireDesktopApi().auth.cancelBrowserAuth(),
        setStatus: (payload: unknown) => requireDesktopApi().auth.setStatus(payload),
        sendPremiumToken: (payload: unknown) => requireDesktopApi().auth.sendPremiumToken(payload),
        onSuccess: (listener: () => void) => requireDesktopApi().auth.onSuccess(listener),
        onBanned: (listener: (payload: unknown) => void) => requireDesktopApi().auth.onBanned(listener),
        onPremiumTokenRequested: (listener: () => void) => requireDesktopApi().auth.onPremiumTokenRequested(listener),
    },
    system: {
        writeClipboardText: (text: string) => requireDesktopApi().system.writeClipboardText(text),
        openExternal: (url: string) => requireDesktopApi().system.openExternal({ url }),
        showNotification: (payload: Parameters<PulseSyncDesktopApi['system']['showNotification']>[0]) =>
            requireDesktopApi().system.showNotification(payload),
        getInfo: () => requireDesktopApi().system.getInfo(),
        getSubcomponentsMeta: () => requireDesktopApi().system.getSubcomponentsMeta(),
        createLogArchive: () => requireDesktopApi().system.createLogArchive(),
        startWebsocket: () => requireDesktopApi().system.startWebsocket(),
        openAppDirectory: () => requireDesktopApi().system.openAppDirectory(),
        openObsWidgetDirectory: () => requireDesktopApi().system.openObsWidgetDirectory(),
        openApplicationsDirectory: () => requireDesktopApi().system.openApplicationsDirectory(),
        openPrivacySettings: () => requireDesktopApi().system.openPrivacySettings(),
        openTextFile: (markdownContent: string) => requireDesktopApi().system.openMarkdownText(markdownContent),
        checkSleepMode: () => requireDesktopApi().system.checkSleepMode(),
        onOpenModal: (listener: (modalName: unknown) => void) => requireDesktopApi().system.onOpenModal(listener),
        onMacPermissionsRequired: (listener: () => void) => requireDesktopApi().system.onMacPermissionsRequired(listener),
        onShowModModal: (listener: () => void) => requireDesktopApi().system.onShowModModal(listener),
    },
    logs: {
        rendererError: (text: string) => requireDesktopApi().logs.rendererError(text),
        reactError: (payload: Parameters<PulseSyncDesktopApi['logs']['reactError']>[0]) => requireDesktopApi().logs.reactError(payload),
    },
    music: {
        getStatus: () => requireDesktopApi().music.getStatus(),
        getRunningStatus: () => requireDesktopApi().music.getRunningStatus(),
        getVersion: () => requireDesktopApi().music.getVersion(),
        requestInstall: () => requireDesktopApi().music.requestInstall(),
        fixLinuxPermissions: () => requireDesktopApi().music.fixLinuxPermissions(),
        selectLinuxAsarPath: (defaultPath?: string) => requireDesktopApi().music.selectLinuxAsarPath(defaultPath),
        refreshModInfo: () => requireDesktopApi().music.refreshModInfo(),
        requestTrackInfo: () => requireDesktopApi().music.requestTrackInfo(),
        get onPlaybackStatus() {
            return requireDesktopApi().music.onPlaybackStatus
        },
        deleteYandexMusicApp: () => requireDesktopApi().music.deleteYandexMusicApp(),
        onClientReady: (listener: () => void) => requireDesktopApi().music.onClientReady(listener),
        onYandexMusicUpdateRequired: (listener: () => void) => requireDesktopApi().music.onYandexMusicUpdateRequired(listener),
        onYandexMusicDeleteResult: (listener: Parameters<PulseSyncDesktopApi['music']['onYandexMusicDeleteResult']>[0]) =>
            requireDesktopApi().music.onYandexMusicDeleteResult(listener),
        onTrackInfo: (listener: (payload: unknown) => void) => requireDesktopApi().music.onTrackInfo(listener),
        onTrackPlayedEnough: (listener: (payload: unknown) => void) => requireDesktopApi().music.onTrackPlayedEnough(listener),
    },
    mods: {
        getInstalledState: async () => {
            const api = requireDesktopApi()
            return api.mods.getInstalledState ? api.mods.getInstalledState() : (await api.settings.getSnapshot()).mod
        },
        getReleases: () => requireDesktopApi().mods.getReleases(),
        getSources: () => requireDesktopApi().mods.getSources(),
        selectSource: (selection: Parameters<PulseSyncDesktopApi['mods']['selectSource']>[0]) => requireDesktopApi().mods.selectSource(selection),
        prepareUpdate: (request: Parameters<PulseSyncDesktopApi['mods']['prepareUpdate']>[0]) => requireDesktopApi().mods.prepareUpdate(request),
        install: (request: Parameters<PulseSyncDesktopApi['mods']['install']>[0]) => requireDesktopApi().mods.install(request),
        remove: () => requireDesktopApi().mods.remove(),
        clearCache: () => requireDesktopApi().mods.clearCache(),
        onUpdateCheckRequested: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onUpdateCheckRequested(listener),
        onInstallStarted: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onInstallStarted(listener),
        onUpdateDownloadStarted: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onUpdateDownloadStarted(listener),
        onUpdateReady: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onUpdateReady(listener),
        onDownloadProgress: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onDownloadProgress(listener),
        onDownloadSuccess: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onDownloadSuccess(listener),
        onDownloadFailure: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onDownloadFailure(listener),
        onRemoveSuccess: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onRemoveSuccess(listener),
        onRemoveFailure: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onRemoveFailure(listener),
        onClearCacheSuccess: (listener: () => void) => requireDesktopApi().mods.onClearCacheSuccess(listener),
        onClearCacheFailure: (listener: (payload: unknown) => void) => requireDesktopApi().mods.onClearCacheFailure(listener),
    },
    addons: {
        runSettingsAction: (addonId: string, actionId: string) => requireDesktopApi().addons.runSettingsAction(addonId, actionId),
        setSettingsSecret: (addonId: string, key: string, value: string | null) => requireDesktopApi().addons.setSettingsSecret(addonId, key, value),
        getRecoverySnapshot: () =>
            requireDesktopApi().addons.getRecoverySnapshot?.() ?? Promise.resolve({ connection: 'unsupported' as const, entries: [] }),
        retryRecovery: (request: Parameters<PulseSyncDesktopApi['addons']['retryRecovery']>[0]) => requireDesktopApi().addons.retryRecovery(request),
        onRecoveryChange: (listener: Parameters<PulseSyncDesktopApi['addons']['onRecoveryChange']>[0]) =>
            requireDesktopApi().addons.onRecoveryChange?.(listener) ?? (() => {}),
        list: () => requireDesktopApi().addons.list(),
        setEnabled: (request: Parameters<PulseSyncDesktopApi['addons']['setEnabled']>[0]) => requireDesktopApi().addons.setEnabled(request),
        saveOrganization: (organization: Parameters<PulseSyncDesktopApi['addons']['saveOrganization']>[0]) =>
            requireDesktopApi().addons.saveOrganization(organization),
        getCollapsedSettingsSections: (addonId: string) => requireDesktopApi().addons.getCollapsedSettingsSections(addonId),
        saveCollapsedSettingsSections: (addonId: string, sections: Record<string, boolean>) =>
            requireDesktopApi().addons.saveCollapsedSettingsSections(addonId, sections),
        importPext: (source: string | File, fallbackUri?: string) => requireDesktopApi().addons.importPext(source, fallbackUri),
        installStore: (request: Parameters<PulseSyncDesktopApi['addons']['installStore']>[0]) => requireDesktopApi().addons.installStore(request),
        packageArchive: (request: Parameters<PulseSyncDesktopApi['addons']['packageArchive']>[0]) =>
            requireDesktopApi().addons.packageArchive(request),
        exportArchive: (request: Parameters<PulseSyncDesktopApi['addons']['exportArchive']>[0]) => requireDesktopApi().addons.exportArchive(request),
        deleteDirectory: (path: string) => requireDesktopApi().addons.deleteDirectory(path),
        openDirectory: (directoryName: string) => requireDesktopApi().addons.openDirectory(directoryName),
        openRootDirectory: () => requireDesktopApi().addons.openRootDirectory(),
        refreshClients: () => requireDesktopApi().addons.refreshClients(),
        createNew: () => requireDesktopApi().addons.createNew(),
        projects: {
            open: (...args: Parameters<PulseSyncDesktopApi['addons']['projects']['open']>) => requireDesktopApi().addons.projects.open(...args),
            close: (id: string) => requireDesktopApi().addons.projects.close(id),
            resetLink: (id: string) => requireDesktopApi().addons.projects.resetLink(id),
            readText: (...args: Parameters<PulseSyncDesktopApi['addons']['projects']['readText']>) =>
                requireDesktopApi().addons.projects.readText(...args),
            writeText: (...args: Parameters<PulseSyncDesktopApi['addons']['projects']['writeText']>) =>
                requireDesktopApi().addons.projects.writeText(...args),
            pickImage: (id: string, name: string) => requireDesktopApi().addons.projects.pickImage(id, name),
            imageDataUrl: (id: string, relativePath: string) => requireDesktopApi().addons.projects.imageDataUrl(id, relativePath),
        },
        files: {
            exists: (path: string) => requireDesktopApi().addons.files.exists(path),
            readConfigText: (path: string) => requireDesktopApi().addons.files.readConfigText(path),
            createSchema: (path: string, content: string) => requireDesktopApi().addons.files.createSchema(path, content),
            readText: (path: string, encoding?: string) => requireDesktopApi().addons.files.readText(path, encoding),
            writeText: (path: string, content: string, mergeSettings?: boolean) =>
                requireDesktopApi().addons.files.writeText(path, content, mergeSettings),
            readBase64: (path: string) => requireDesktopApi().addons.files.readBase64(path),
            writeBase64: (path: string, base64: string) => requireDesktopApi().addons.files.writeBase64(path, base64),
            asDataUrl: (path: string) => requireDesktopApi().addons.files.asDataUrl(path),
            copyInto: (request: Parameters<PulseSyncDesktopApi['addons']['files']['copyInto']>[0]) =>
                requireDesktopApi().addons.files.copyInto(request),
            openDialog: (request?: Parameters<PulseSyncDesktopApi['addons']['files']['openDialog']>[0]) =>
                requireDesktopApi().addons.files.openDialog(request),
        },
        onOpenRequested: (listener: (payload: unknown) => void) => requireDesktopApi().addons.onOpenRequested(listener),
    },
    widgets: {
        getObsStatus: () => requireDesktopApi().widgets.getObsStatus(),
        checkObsInstalled: () => requireDesktopApi().widgets.checkObsInstalled(),
        downloadObs: () => requireDesktopApi().widgets.downloadObs(),
        removeObs: () => requireDesktopApi().widgets.removeObs(),
        getObsPath: () => requireDesktopApi().widgets.getObsPath(),
        openObsPreview: () => requireDesktopApi().widgets.openObsPreview(),
        onDownloadProgress: (listener: (payload: unknown) => void) => requireDesktopApi().widgets.onDownloadProgress(listener),
        onDownloadSuccess: (listener: () => void) => requireDesktopApi().widgets.onDownloadSuccess(listener),
        onDownloadFailure: (listener: (payload: unknown) => void) => requireDesktopApi().widgets.onDownloadFailure(listener),
        onRemoveSuccess: (listener: () => void) => requireDesktopApi().widgets.onRemoveSuccess(listener),
        onRemoveFailure: (listener: (payload: unknown) => void) => requireDesktopApi().widgets.onRemoveFailure(listener),
    },
}
