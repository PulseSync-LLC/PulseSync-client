import type { AddonProject, AddonProjectDocument, AddonProjectOpenRequest } from '../addons/project'
import type { DesktopAddonRecoveryRequest, DesktopAddonRecoverySnapshot } from '../addons/recovery'
import type { DesktopBackgroundApi } from '../background'
import type { CloudSettingsLocalState, CloudSettingsSession, CloudSettingsSnapshot } from '../cloudSettings'
import type { ListeningOperation, ListeningOperationResult, ListeningView } from '../listening/types'
import type { DesktopLocalizationSnapshot } from '../localization/catalog'
import type { ClientBuildIdentity } from '../types/clientBuildIdentity'
import type { ClientHardwareIdentity } from '../types/clientHardwareIdentity'
import type { ModIntegrityStatus } from '../types/modIntegrity'
import type { ModReleaseChannel, ModSourceCatalog, ModSourceSelection } from '../types/modSource'
export { DESKTOP_API_VERSION } from './version'

export type DesktopLogArchiveResult = 'complete' | 'partial' | 'failed'

export interface DesktopRuntimeInfo {
    apiVersion: string
    hostVersion: string
    coreVersion: string
    buildChannel: string | null
    platform: NodeJS.Platform
    isDev: boolean
    isLinux: boolean
    isMac: boolean
    buildIdentity: ClientBuildIdentity
    hardwareIdentity: ClientHardwareIdentity | null
}

export interface DesktopStateSnapshot {
    settings: Record<string, unknown>
    mod: Record<string, unknown> & { integrityStatus?: ModIntegrityStatus; integrityBlocked?: boolean }
    app: Record<string, unknown>
    addons: Record<string, unknown>
}

export interface DesktopAddonOrganizationCategory {
    id: string
    name: string
}

export interface DesktopAddonOrganization {
    version: 1
    favoriteAddonIds: string[]
    categories: DesktopAddonOrganizationCategory[]
    categoryByAddonId: Record<string, string>
}

export interface DesktopSettingsPatch {
    autoStartInTray?: boolean
    openWindowOnManualLaunch?: boolean
    autoStartMusic?: boolean
    autoStartApp?: boolean
    startWithMusic?: boolean
    hardwareAcceleration?: boolean
    deletePextAfterImport?: boolean
    autoUpdateStoreAddons?: boolean
    windowsNotificationSound?: boolean
    closeAppInTray?: boolean
    devSocket?: boolean
    showDevFrame?: boolean
    askSavePath?: boolean
    saveAsMp3?: boolean
    showModModalAfterInstall?: boolean
    saveWindowPositionOnRestart?: boolean
    saveWindowDimensionsOnRestart?: boolean
    modSavePath?: string
}

export type DesktopStoreReleaseChannel = 'stable' | 'dev'

export interface DesktopNotificationRequest {
    title: string
    body: string
}

export interface DesktopCheckUpdateRequest {
    hard?: boolean
    manual?: boolean
}

export interface DesktopSetUpdateChannelOverrideRequest {
    channel: string | null
    allowDevToBetaSwitch: boolean
}

export interface DesktopUpdateAvailablePayload {
    kind: 'client' | 'renderer'
    version: string
}

export interface DesktopUpdateFailurePayload {
    phase: 'check' | 'download' | 'prepare' | 'install'
    code?: string
}

export interface DesktopInstallModRequest {
    branch?: string
    channel?: ModReleaseChannel
    commit?: string
    version: string
    musicVersion?: string
    name: string
    link: string
    unpackLink?: string
    unpackedChecksum?: string
    checksum?: string
    shouldReinstall?: boolean
    source?: 'backend' | 'github'
}

export interface DesktopInstallStoreAddonRequest {
    cloudSession?: CloudSettingsSession
    openAfterInstall?: boolean
    updateOnly?: boolean
    legacyAddonRestrictionsOverrideGroup?: string
    releaseChannel?: 'stable' | 'dev'
    reviewReleaseId?: string
    id?: string
    downloadUrl?: string
    title?: string
}

export type DesktopObsWidgetStatus = 'installed' | 'missing' | 'incomplete'

export type DesktopPackageAddonArchiveResult =
    | { success: true; fileName: string; bytes?: ArrayBuffer; base64?: string }
    | { success: false; reason: string }

export interface DesktopPackageAddonArchiveRequest {
    format?: 'bytes'
    name?: string
    path?: string
}

export interface DesktopExportAddonRequest {
    name?: string
    path?: string
}

export interface DesktopSetAddonEnabledRequest {
    directoryName?: string
    enabled?: boolean
}

export interface DesktopAddonFileDialogFilter {
    name: string
    extensions: string[]
}

export interface DesktopAddonFileDialogRequest {
    defaultPath?: string
    filters?: DesktopAddonFileDialogFilter[]
    metadata?: boolean
}

export type DesktopAddonConfigReadResult = { status: 'ok'; text: string } | { status: 'missing' } | { status: 'error' }

export interface DesktopAddonFileWriteResult {
    error?: string
    success: boolean
}

export interface DesktopAddonFileCopyIntoRequest {
    addonPath: string
    existingRelativePath?: string
    preferredName?: string
    sourcePath: string
}

export interface DesktopAddonFileCopyIntoResult {
    error?: string
    relativePath?: string
    success: boolean
}

export interface DesktopOpenExternalRequest {
    url: string
}

export interface DesktopReactErrorPayload {
    type: 'react-error-boundary'
    message: string
    stack?: string
    componentStack?: string | null
}

export interface DesktopYandexMusicDeleteResult {
    success: boolean
    message?: string
}

export interface DesktopSelectLinuxAsarPathResult {
    canceled: boolean
    path: string | null
}

export type DesktopUnsubscribe = () => void

export interface PulseSyncDesktopApi {
    readonly apiVersion: string
    background?: DesktopBackgroundApi
    getRuntimeInfo(): Promise<DesktopRuntimeInfo>
    listening: {
        get(): Promise<ListeningView>
        run(operation: ListeningOperation): Promise<ListeningOperationResult>
        stop(): Promise<void>
        onChange(listener: (view: ListeningView & { open?: boolean }) => void): DesktopUnsubscribe
    }
    lifecycle: {
        ready(): void
    }
    localization: {
        getSnapshot(): DesktopLocalizationSnapshot | null
    }
    window: {
        minimize(): void
        maximize(): void
        close(closeToTray: boolean): void
        exit(): void
        isMaximized(): Promise<boolean>
        onMaximized(listener: () => void): DesktopUnsubscribe
        onUnmaximized(listener: () => void): DesktopUnsubscribe
    }
    updates: {
        start(): void
        check(request?: DesktopCheckUpdateRequest): void
        install(): void
        getStatus(): Promise<string>
        getBuildChannel(): Promise<string>
        getEffectiveChannel(): Promise<string>
        getChannelOverride(): Promise<string | null>
        setChannelOverride(request: DesktopSetUpdateChannelOverrideRequest): Promise<unknown>
        getSource(): Promise<string>
        setSource(source: string | null): Promise<unknown>
        getClientChangelog(): Promise<unknown>
        getSeenAppPatchNotes(): string[]
        markAppPatchNotesSeen(ids: string[]): Promise<void>
        getModChangelog(): Promise<unknown>
        needModalUpdate(): Promise<boolean>
        onCheck(listener: (payload: unknown) => void): DesktopUnsubscribe
        onAvailable(listener: (payload: DesktopUpdateAvailablePayload) => void): DesktopUnsubscribe
        onDownloadProgress(listener: (progress: unknown) => void): DesktopUnsubscribe
        onDownloadFinished(listener: () => void): DesktopUnsubscribe
        onDownloadFailed(listener: (failure?: DesktopUpdateFailurePayload) => void): DesktopUnsubscribe
    }
    settings: {
        readCloudLocalState(session: CloudSettingsSession, remote?: CloudSettingsSnapshot): Promise<CloudSettingsLocalState>
        setCloudPendingDelete(session: CloudSettingsSession, pending: boolean): Promise<void>
        rememberCloudBaseline(session: CloudSettingsSession, snapshot: CloudSettingsSnapshot | null): Promise<void>
        applyCloudSnapshot(
            session: CloudSettingsSession,
            snapshot: CloudSettingsSnapshot,
            expected: CloudSettingsSnapshot,
        ): Promise<CloudSettingsSnapshot>
        onAddonSettingsChanged(listener: (addonId: string) => void): DesktopUnsubscribe
        getSnapshot(): Promise<DesktopStateSnapshot>
        updatePreferences(patch: DesktopSettingsPatch): Promise<void>
        getStoreReleaseChannel(): DesktopStoreReleaseChannel | null
        setStoreReleaseChannel(channel: DesktopStoreReleaseChannel): Promise<void>
        setLanguage(language: string): Promise<void>
        resetModState(): Promise<void>
    }
    auth: {
        getToken(): Promise<string>
        deleteToken(): Promise<void>
        startBrowserAuth(): Promise<boolean>
        cancelBrowserAuth(): Promise<unknown>
        setStatus(payload: unknown): void
        sendPremiumToken(payload: unknown): void
        onSuccess(listener: () => void): DesktopUnsubscribe
        onBanned(listener: (payload: unknown) => void): DesktopUnsubscribe
        onPremiumTokenRequested(listener: () => void): DesktopUnsubscribe
    }
    system: {
        writeClipboardText(text: string): Promise<void>
        openExternal(request: DesktopOpenExternalRequest): void
        showNotification(request: DesktopNotificationRequest): void
        getInfo(): Promise<unknown>
        getSubcomponentsMeta(): Promise<unknown>
        createLogArchive(): Promise<DesktopLogArchiveResult>
        startWebsocket(): void
        openAppDirectory(): void
        openObsWidgetDirectory(): void
        openApplicationsDirectory(): void
        openPrivacySettings(): void
        openMarkdownText(markdownContent: string): void
        checkSleepMode(): Promise<boolean>
        onOpenModal(listener: (modalName: unknown) => void): DesktopUnsubscribe
        onMacPermissionsRequired(listener: () => void): DesktopUnsubscribe
        onShowModModal(listener: () => void): DesktopUnsubscribe
    }
    logs: {
        rendererError(text: string): void
        reactError(payload: DesktopReactErrorPayload): void
    }
    music: {
        getStatus(): Promise<boolean>
        getRunningStatus(): Promise<boolean>
        getVersion(): Promise<string | undefined>
        requestInstall(): void
        fixLinuxPermissions(): Promise<unknown>
        selectLinuxAsarPath(defaultPath?: string): Promise<DesktopSelectLinuxAsarPathResult>
        refreshModInfo(): void
        requestTrackInfo(): void
        onPlaybackStatus?(listener: (status: string) => void): DesktopUnsubscribe
        deleteYandexMusicApp(): void
        onClientReady(listener: () => void): DesktopUnsubscribe
        onYandexMusicUpdateRequired(listener: () => void): DesktopUnsubscribe
        onYandexMusicDeleteResult(listener: (payload: DesktopYandexMusicDeleteResult) => void): DesktopUnsubscribe
        onTrackInfo(listener: (payload: unknown) => void): DesktopUnsubscribe
        onTrackPlayedEnough(listener: (payload: unknown) => void): DesktopUnsubscribe
    }
    mods: {
        getInstalledState?(): Promise<DesktopStateSnapshot['mod']>
        getReleases(): Promise<unknown>
        getSources(): Promise<ModSourceCatalog>
        selectSource(selection: ModSourceSelection): Promise<{ release: unknown; selection: ModSourceSelection }>
        prepareUpdate(request: DesktopInstallModRequest): void
        install(request: DesktopInstallModRequest): void
        remove(): void
        clearCache(): void
        onUpdateCheckRequested(listener: (payload: unknown) => void): DesktopUnsubscribe
        onInstallStarted(listener: (payload: unknown) => void): DesktopUnsubscribe
        onUpdateDownloadStarted(listener: (payload: unknown) => void): DesktopUnsubscribe
        onUpdateReady(listener: (payload: unknown) => void): DesktopUnsubscribe
        onDownloadProgress(listener: (payload: unknown) => void): DesktopUnsubscribe
        onDownloadSuccess(listener: (payload: unknown) => void): DesktopUnsubscribe
        onDownloadFailure(listener: (payload: unknown) => void): DesktopUnsubscribe
        onRemoveSuccess(listener: (payload: unknown) => void): DesktopUnsubscribe
        onRemoveFailure(listener: (payload: unknown) => void): DesktopUnsubscribe
        onClearCacheSuccess(listener: () => void): DesktopUnsubscribe
        onClearCacheFailure(listener: (payload: unknown) => void): DesktopUnsubscribe
    }
    addons: {
        runSettingsAction(addonId: string, actionId: string): Promise<boolean>
        setSettingsSecret(addonId: string, key: string, value: string | null): Promise<boolean>
        getRecoverySnapshot(): Promise<DesktopAddonRecoverySnapshot>
        retryRecovery(request: DesktopAddonRecoveryRequest): Promise<void>
        onRecoveryChange(listener: (snapshot: DesktopAddonRecoverySnapshot) => void): DesktopUnsubscribe
        list(): Promise<unknown>
        setEnabled(request: DesktopSetAddonEnabledRequest): Promise<unknown>
        saveOrganization(organization: DesktopAddonOrganization): Promise<void>
        getCollapsedSettingsSections(addonId: string): Record<string, boolean>
        saveCollapsedSettingsSections(addonId: string, sections: Record<string, boolean>): Promise<void>
        importPext(source: string | File, fallbackUri?: string): Promise<{ success: true; addonName: string } | { success: false; reason: string }>
        installStore(request: DesktopInstallStoreAddonRequest): Promise<unknown>
        packageArchive(request: DesktopPackageAddonArchiveRequest): Promise<DesktopPackageAddonArchiveResult>
        exportArchive(request: DesktopExportAddonRequest): Promise<unknown>
        deleteDirectory(path: string): Promise<unknown>
        openDirectory(directoryName: string): void
        openRootDirectory(): void
        refreshClients(): void
        createNew(): Promise<unknown>
        projects: {
            open(request?: AddonProjectOpenRequest): Promise<AddonProject | null>
            close(id: string): Promise<void>
            resetLink(id: string): Promise<void>
            readText(id: string, document: AddonProjectDocument): Promise<string>
            writeText(id: string, document: AddonProjectDocument, content: string, expectedContent: string): Promise<void>
            pickImage(id: string, name: string): Promise<string | null>
            imageDataUrl(id: string, relativePath: string): Promise<string | null>
        }
        files: {
            exists(path: string): Promise<boolean>
            readConfigText(path: string): Promise<DesktopAddonConfigReadResult>
            createSchema(path: string, content: string): Promise<DesktopAddonFileWriteResult>
            readText(path: string, encoding?: string): Promise<string | null>
            writeText(path: string, content: string, mergeSettings?: boolean): Promise<DesktopAddonFileWriteResult>
            readBase64(path: string): Promise<string | null>
            writeBase64(path: string, base64: string): Promise<boolean>
            asDataUrl(path: string): Promise<string | null>
            copyInto(request: DesktopAddonFileCopyIntoRequest): Promise<DesktopAddonFileCopyIntoResult>
            openDialog(request?: DesktopAddonFileDialogRequest): Promise<string | null>
        }
        onOpenRequested(listener: (payload: unknown) => void): DesktopUnsubscribe
    }
    widgets: {
        checkObsInstalled(): Promise<boolean>
        getObsStatus(): Promise<DesktopObsWidgetStatus>
        downloadObs(): void
        removeObs(): void
        getObsPath(): Promise<string | null>
        openObsPreview(): Promise<boolean>
        onDownloadProgress(listener: (payload: unknown) => void): DesktopUnsubscribe
        onDownloadSuccess(listener: () => void): DesktopUnsubscribe
        onDownloadFailure(listener: (payload: unknown) => void): DesktopUnsubscribe
        onRemoveSuccess(listener: () => void): DesktopUnsubscribe
        onRemoveFailure(listener: (payload: unknown) => void): DesktopUnsubscribe
    }
}
