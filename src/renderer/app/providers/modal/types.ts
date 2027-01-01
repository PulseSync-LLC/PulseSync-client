import type { Modals } from '@app/providers/modal/modals'
import type { ConnectionResult } from '@common/settingsDeepLink'
import type Addon from '@entities/addon/model/addon.interface'
import type { StoreAddon, StoreAddonVisibility } from '@entities/addon/model/storeAddon.interface'
import type { SettingsSectionId } from '@widgets/modalContainer/modals/SettingsModal/model/types'
import type { ReactNode } from 'react'

export type ModalName = (typeof Modals)[keyof typeof Modals]

export type ModalAdditionalStateMap = {
    [Modals.YANDEX_MUSIC_CHANGELOG]: {
        currentVersion?: string | null
    }
    [Modals.PEXT_DND_MODAL]: {
        isValidFileType: boolean
    }
    [Modals.EXTENSION_PUBLICATION_MODAL]: {
        addon: Addon | null
        authorsDisplay: string
        publication: StoreAddon | null
        publicationBusy: boolean
        changelogText: string
        githubUrlText: string
        onPromote?: (() => void) | null
        onChangeChangelog?: ((value: string) => void) | null
        onChangeGithubUrl?: ((value: string) => void) | null
        onPublish?:
            | ((
                  changelogText: string,
                  githubUrl: string,
                  usedAiDuringDevelopment: boolean,
                  previewPath: string,
                  visibility?: StoreAddonVisibility,
                  releaseChannel?: 'stable' | 'dev',
              ) => void)
            | null
        onUpdate?:
            | ((
                  changelogText: string,
                  githubUrl: string,
                  usedAiDuringDevelopment: boolean,
                  previewPath: string,
                  visibility?: StoreAddonVisibility,
                  releaseChannel?: 'stable' | 'dev',
              ) => void)
            | null
    }
    [Modals.UNTRUSTED_LOCAL_ADDON_MODAL]: {
        addonName: string
        onConfirm?: (() => void) | null
    }
    [Modals.SETTINGS]: {
        activeSection?: SettingsSectionId
        connectionResult?: ConnectionResult
    }
    [Modals.BASIC_CONFIRMATION]: {
        title: string
        description?: string | null
        confirmLabel?: string | null
        confirmVariant?: 'primary' | 'danger'
        confirmDisabled?: boolean
        onConfirm?: (() => void) | null
    }
    [Modals.USER_PROFILE]: {
        profileName: string
    }
}

type EmptyObject = {}

export type ModalState<T extends ModalName = ModalName> = {
    isOpen: boolean
} & (T extends keyof ModalAdditionalStateMap ? ModalAdditionalStateMap[T] : EmptyObject)

export type ModalStatePatch<T extends ModalName> = Partial<Omit<ModalState<T>, 'isOpen'>>
export type ModalsState = { [K in ModalName]: ModalState<K> }

export type ModalsContextValue = {
    Modals: typeof Modals
    openModal: <T extends ModalName>(modal: T, state?: ModalStatePatch<T>) => void
    closeModal: (modal: ModalName) => void
    isModalOpen: (modal: ModalName) => boolean
    getModalState: <T extends ModalName>(modal: T) => ModalState<T>
    setModalState: <T extends ModalName>(modal: T, state: Partial<ModalState<T>>) => void
}

export type ModalProviderProps = {
    children: ReactNode
}
