import type { CloudSettingsStatus } from '@common/cloudSettings'
import type { DesktopInstallModRequest, DesktopObsWidgetStatus } from '@common/desktopApi/contract'
import type Addon from '@entities/addon/model/addon.interface'
import type { AppInfoInterface } from '@entities/appInfo/model/appinfo.interface'
import type { ModInterface } from '@entities/mod/model/modInterface'
import type SettingsInterface from '@entities/settings/model/settings.interface'
import type UserInterface from '@entities/user/model/user.interface'
import type { OutgoingGatewayEvent } from '@shared/api/socket/enums/outgoingGatewayEvents'
import type { Dispatch, SetStateAction } from 'react'

export interface CloudSettingsControl extends CloudSettingsStatus {
    available: boolean
    busy: boolean
    error: boolean
    setEnabled(enabled: boolean): Promise<void>
}

export type SettingsUpdater = SettingsInterface | ((prev: SettingsInterface) => SettingsInterface)
export type EmitGateway = (event: OutgoingGatewayEvent, payload: unknown) => void
export type CheckModUpdates = (app: SettingsInterface, options?: { manual?: boolean; silentNotInstalled?: boolean }) => Promise<void>

export type WidgetStatus = DesktopObsWidgetStatus | 'installing' | null

export type UserContextValue = {
    cloudSettings: CloudSettingsControl
    user: UserInterface
    setUser: Dispatch<SetStateAction<UserInterface>>
    isAutonomousMode: boolean
    authorize: () => Promise<void>
    loading: boolean
    musicInstalled: boolean | null
    setMusicInstalled: Dispatch<SetStateAction<boolean | null>>
    musicVersion: string | null
    setMusicVersion: Dispatch<SetStateAction<string | null>>
    widgetStatus: WidgetStatus
    setWidgetStatus: Dispatch<SetStateAction<WidgetStatus>>
    socketConnected: boolean
    app: SettingsInterface
    setApp: Dispatch<SetStateAction<SettingsInterface>>
    isAppDeprecated: boolean
    setIsAppDeprecated: Dispatch<SetStateAction<boolean>>
    setUpdate: Dispatch<SetStateAction<boolean>>
    addons: Addon[]
    setAddons: Dispatch<SetStateAction<Addon[]>>
    updateAvailable: boolean
    appInfo: AppInfoInterface[]
    modInfo: ModInterface[]
    preparedModUpdate: DesktopInstallModRequest | null
    isModUpdating: boolean
    setMod: Dispatch<SetStateAction<ModInterface[]>>
    achievementCatalogRevision: number
    checkModUpdates: CheckModUpdates
    refreshAddons: () => Promise<void>
    emitGateway: EmitGateway
}
