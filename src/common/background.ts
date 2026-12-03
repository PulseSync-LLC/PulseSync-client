import type { CloudSettingsStatus } from './cloudSettings'
import type { ClientBuildIdentity } from './types/clientBuildIdentity'
import type { ClientHardwareIdentity } from './types/clientHardwareIdentity'

export const BACKGROUND_IPC = {
    start: 'background:start',
    preferences: 'background:preferences',
    send: 'background:send',
    syncCloud: 'background:sync-cloud',
    cloudState: 'background:cloud-state',
    trayPageState: 'background:tray-page-state',
    checkAddons: 'background:check-addons',
    changed: 'background:changed',
} as const

export type GatewayFrame = { e?: string; d?: any }

export type BackgroundConnection = {
    connected: boolean
    revision: number
    failures: number
    userId: string
}

export type BackgroundConfiguration = {
    userId: string
    version: string
    page: string
    buildIdentity: ClientBuildIdentity
    hardwareIdentity: ClientHardwareIdentity | null
}

export type BackgroundPreferences = {
    userId: string
    trackSendingEnabled: boolean
    metricsSendingEnabled: boolean
    listeningEnabled: boolean
    legacyAddonRestrictionsEnabled: boolean
    legacyAddonRestrictionsOverrideGroup?: string
    suspendAllowed: boolean
}

export type BackgroundEvent =
    | { type: 'addons-changed' }
    | { type: 'cloud-settings-changed'; state: BackgroundCloudState }
    | { type: 'connection'; connection: BackgroundConnection }
    | { type: 'gateway'; frame: GatewayFrame }
    | { type: 'notice'; tone: 'success' | 'info'; title: string; body: string }

export type TrayPage = 'store' | 'users'
export const MAX_TRAY_PAGE_STATE_LENGTH = 128 * 1024

export interface DesktopBackgroundApi {
    start(configuration: BackgroundConfiguration): Promise<BackgroundConnection>
    setPreferences(preferences: BackgroundPreferences): Promise<void>
    send(event: string, payload: unknown): void
    synchronizeCloud(userId: string, enabled?: boolean): Promise<CloudSettingsStatus>
    getCloudState?(userId: string): Promise<BackgroundCloudState | null>
    trayPageState?(page: TrayPage, userId: string, snapshot?: string | null): string | null
    checkAddonUpdates(): Promise<void>
    onChange(listener: (event: BackgroundEvent) => void): () => void
}

export type BackgroundCloudState = {
    userId: string
    revision: number
    status: CloudSettingsStatus | null
    error: boolean
}
