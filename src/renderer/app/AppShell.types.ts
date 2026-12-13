import type { NotificationsContextValue } from '@app/providers/notifications/types'
import type { DesktopInstallModRequest } from '@common/desktopApi/contract'
import type Addon from '@entities/addon/model/addon.interface'
import type { AppInfoInterface } from '@entities/appInfo/model/appinfo.interface'
import type { ModInterface } from '@entities/mod/model/modInterface'
import type SettingsInterface from '@entities/settings/model/settings.interface'
import type { WidgetStatus } from '@entities/user/model/context/types'
import type UserInterface from '@entities/user/model/user.interface'
import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { createHashRouter } from 'react-router'

export type GetMeData = {
    getMe: Partial<UserInterface> | null
}

export type GetMeVars = Record<string, never>

export type LegacyAddonRestrictionsState = {
    enabled: boolean
    loading: boolean
    overrideGroup?: string
}

export type AppProvidersProps = {
    user: UserInterface
    setUser: Dispatch<SetStateAction<UserInterface>>
    isAutonomousMode: boolean
    authorize: () => Promise<void>
    loading: boolean
    localSettingsReady: boolean
    musicInstalled: boolean | null
    setMusicInstalled: Dispatch<SetStateAction<boolean | null>>
    musicVersion: string | null
    setMusicVersion: Dispatch<SetStateAction<string | null>>
    widgetStatus: WidgetStatus
    setWidgetStatus: Dispatch<SetStateAction<WidgetStatus>>
    app: SettingsInterface
    setApp: Dispatch<SetStateAction<SettingsInterface>>
    isAppDeprecated: boolean
    setIsAppDeprecated: Dispatch<SetStateAction<boolean>>
    updateAvailable: boolean
    setUpdate: Dispatch<SetStateAction<boolean>>
    appInfo: AppInfoInterface[]
    setAddons: Dispatch<SetStateAction<Addon[]>>
    addons: Addon[]
    setMod: Dispatch<SetStateAction<ModInterface[]>>
    modInfo: ModInterface[]
    preparedModUpdate: DesktopInstallModRequest | null
    isModUpdating: boolean
    achievementCatalogRevision: number
    checkModUpdates: (app: SettingsInterface, options?: { manual?: boolean; silentNotInstalled?: boolean }) => Promise<void>
    refreshAddons: () => Promise<void>
    notificationsValue: NotificationsContextValue
    router: ReturnType<typeof createHashRouter>
    onLegacyAddonRestrictionsChange: (state: LegacyAddonRestrictionsState) => void
}

export type PlayerProps = {
    children: ReactNode
}
