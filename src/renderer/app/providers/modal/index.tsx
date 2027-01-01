import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

import { isConnectionResult, isSettingsDeepLinkSection } from '@common/settingsDeepLink'
import { Modals } from '@app/providers/modal/modals'
import { desktopApi } from '@shared/desktop/desktopApi'

import type { ModalName, ModalProviderProps, ModalsContextValue, ModalsState, ModalState, ModalStatePatch } from '@app/providers/modal/types'

const initialModalsState: ModalsState = {
    [Modals.MOD_CHANGELOG]: { isOpen: false },
    [Modals.MOD_INTEGRITY_REPAIR]: { isOpen: false },
    [Modals.DESKTOP_ANNOUNCEMENT]: { isOpen: false },
    [Modals.APP_CHANGELOG]: { isOpen: false },
    [Modals.YANDEX_MUSIC_CHANGELOG]: { isOpen: false, currentVersion: null },
    [Modals.LINUX_ASAR_PATH]: { isOpen: false },
    [Modals.APP_UPDATE_DIALOG]: { isOpen: false },
    [Modals.YANDEX_MUSIC_UPDATE_DIALOG]: { isOpen: false },
    [Modals.PREMIUM_PROMO]: { isOpen: false },
    [Modals.MAC_PERMISSIONS_MODAL]: { isOpen: false },
    [Modals.PREMIUM_UNLOCKED]: { isOpen: false },
    [Modals.LINUX_PERMISSIONS_MODAL]: { isOpen: false },
    [Modals.PEXT_DND_MODAL]: { isOpen: false, isValidFileType: true },
    [Modals.EXTENSION_PUBLICATION_MODAL]: {
        isOpen: false,
        addon: null,
        authorsDisplay: '',
        publication: null,
        publicationBusy: false,
        changelogText: '',
        githubUrlText: '',
        onChangeChangelog: null,
        onChangeGithubUrl: null,
    },
    [Modals.UNTRUSTED_LOCAL_ADDON_MODAL]: { isOpen: false, addonName: '', onConfirm: null },
    [Modals.SETTINGS]: { isOpen: false, activeSection: undefined },
    [Modals.SUBSCRIPTION_GIVEAWAYS]: { isOpen: false },
    [Modals.BASIC_CONFIRMATION]: {
        isOpen: false,
        title: '',
        description: '',
        confirmLabel: undefined,
        onConfirm: undefined,
    },
    [Modals.USER_PROFILE]: { isOpen: false, profileName: '' },
}

export const ModalsContext = createContext<ModalsContextValue>({
    Modals,
    openModal: <T extends ModalName>(_modal: T, _state?: ModalStatePatch<T>) => void 0,
    closeModal: () => void 0,
    isModalOpen: () => false,
    getModalState: <T extends ModalName>(_modal: T) => ({ isOpen: false }) as ModalState<T>,
    setModalState: <T extends ModalName>(_modal: T, _state: Partial<ModalState<T>>) => void 0,
})

export const ModalProvider: React.FC<ModalProviderProps> = ({ children }) => {
    const [openedModals, setOpenedModals] = useState<ModalsState>(initialModalsState)

    const openModal = useCallback(<T extends ModalName>(modal: T, state?: ModalStatePatch<T>) => {
        setOpenedModals(
            prev =>
                ({
                    ...prev,
                    [modal]: {
                        ...prev[modal],
                        ...state,
                        isOpen: true,
                    },
                }) as ModalsState,
        )
    }, [])

    const closeModal = useCallback((modal: ModalName) => {
        setOpenedModals(
            prev =>
                ({
                    ...prev,
                    [modal]: {
                        ...prev[modal],
                        isOpen: false,
                    },
                }) as ModalsState,
        )
    }, [])

    const isModalOpen = useCallback((modal: ModalName) => openedModals[modal].isOpen, [openedModals])

    const getModalState = useCallback(<T extends ModalName>(modal: T) => openedModals[modal] as ModalState<T>, [openedModals])

    const setModalState = useCallback(<T extends ModalName>(modal: T, state: Partial<ModalState<T>>) => {
        setOpenedModals(prev => {
            const currentState = prev[modal] as ModalState<T>
            const hasChanges = Object.entries(state).some(([key, value]) => currentState[key as keyof ModalState<T>] !== value)

            if (!hasChanges) {
                return prev
            }

            return {
                ...prev,
                [modal]: {
                    ...currentState,
                    ...state,
                },
            } as ModalsState
        })
    }, [])

    const openModalByName = useCallback(
        (modalName: string) => {
            const modalValues = Object.values(Modals) as string[]
            if (!modalValues.includes(modalName)) {
                return false
            }
            openModal(modalName as ModalName)
            return true
        },
        [openModal],
    )

    const openModalFromPayload = useCallback(
        (payload: unknown) => {
            if (typeof payload === 'string') {
                return openModalByName(payload)
            }
            if (!payload || typeof payload !== 'object') {
                return false
            }

            const { activeSection, modalName, connectionResult } = payload as {
                activeSection?: unknown
                modalName?: unknown
                connectionResult?: unknown
            }
            if (modalName !== Modals.SETTINGS || !isSettingsDeepLinkSection(activeSection)) {
                return false
            }

            openModal(Modals.SETTINGS, {
                activeSection,
                connectionResult: activeSection === 'connections' && isConnectionResult(connectionResult) ? connectionResult : undefined,
            })
            return true
        },
        [openModal, openModalByName],
    )

    useEffect(() => {
        const unsubscribe = desktopApi.system.onOpenModal(payload => {
            const ok = openModalFromPayload(payload)
            if (!ok) {
                console.warn('[ModalProvider] Unknown modal request:', payload)
            }
        })

        return () => {
            unsubscribe()
        }
    }, [openModalFromPayload])

    const value = useMemo<ModalsContextValue>(
        () => ({
            Modals,
            openModal,
            closeModal,
            isModalOpen,
            getModalState,
            setModalState,
        }),
        [closeModal, getModalState, isModalOpen, openModal, setModalState],
    )

    return <ModalsContext.Provider value={value}>{children}</ModalsContext.Provider>
}

export const useModalContext = () => useContext(ModalsContext)
