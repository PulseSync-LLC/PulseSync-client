import React, { lazy, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { SearchBox } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { IoCloseSharp } from 'react-icons/io5'

import { isDev } from '@common/appConfig'
import { useModalContext } from '@app/providers/modal'
import SettingsNavigation from '@widgets/modalContainer/modals/SettingsModal/components/SettingsNavigation'
import SettingsSection from '@widgets/modalContainer/modals/SettingsModal/components/SettingsSection'
import { useConnectionRequests } from '@widgets/modalContainer/modals/SettingsModal/model/useConnectionRequests'
import { useProfileNames } from '@widgets/modalContainer/modals/SettingsModal/model/useProfileNames'
import { useProfilePrivacy } from '@widgets/modalContainer/modals/SettingsModal/model/useProfilePrivacy'
import { useSettingsSchema } from '@widgets/modalContainer/modals/SettingsModal/model/useSettingsSchema'
import { useSettingsActions } from '@features/settings/model/useSettingsActions'
import userContext from '@entities/user/model/context'
import userInitials from '@entities/user/model/user.initials'
import client from '@shared/api/apolloClient'
import { desktopApi } from '@shared/desktop/desktopApi'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import toast from '@shared/ui/toast'

import * as styles from '@widgets/modalContainer/modals/SettingsModal/SettingsModal.module.scss'

import type {
    DeveloperSetting,
    SettingsCategorySchema,
    SettingsGroupSchema,
    SettingsSectionId,
} from '@widgets/modalContainer/modals/SettingsModal/model/types'

interface SettingsModalProps {
    onNavigate: (path: string, options?: { replace: boolean }) => void
}

const ProfileSettings = lazy(() => import('./components/ProfileSettings'))
const PrivacySettings = lazy(() => import('./components/PrivacySettings'))
const ConnectionSettings = lazy(() => import('./components/ConnectionSettings'))
const SessionSettings = lazy(() => import('./components/SessionSettings'))

const filterSettingsCategories = (categories: SettingsCategorySchema[], query: string): SettingsCategorySchema[] => {
    const normalizedQuery = query.trim().toLocaleLowerCase()
    if (!normalizedQuery) return categories

    const matches = (...values: Array<string | undefined>) => values.some(value => value?.toLocaleLowerCase().includes(normalizedQuery))

    return categories.flatMap(category => {
        const categoryMatches = matches(category.label)
        const sections = category.sections.flatMap(section => {
            const sectionMatches = categoryMatches || matches(section.label, section.title, section.searchLabel)
            if (section.content.kind === 'custom') return sectionMatches ? [section] : []

            const groups = section.content.groups.flatMap<SettingsGroupSchema>(group => {
                if (sectionMatches || matches(group.title, group.meta, group.searchLabel)) return [group]
                if (group.kind === 'segmented' || group.kind === 'dropdown') {
                    return group.items.some(item => matches(item.label, item.description)) ? [group] : []
                }
                const items = group.items.filter(item => matches(item.label, 'description' in item ? item.description : undefined))
                return items.length ? [{ ...group, items }] : []
            })

            return groups.length
                ? [
                      {
                          ...section,
                          content: { kind: 'groups' as const, groups },
                      },
                  ]
                : []
        })

        return sections.length ? [{ ...category, sections }] : []
    })
}

const SettingsModal: React.FC<SettingsModalProps> = ({ onNavigate }) => {
    const { t } = useTranslation()
    const { app, setApp, user, setUser, isAutonomousMode, loading: authorizing } = useContext(userContext)
    const { Modals, isModalOpen, closeModal, getModalState, setModalState } = useModalContext()
    const [isLocalDev, setIsLocalDev] = useState(false)
    const [selectedSection, setSelectedSection] = useState<SettingsSectionId>('general')
    const [searchQuery, setSearchQuery] = useState('')
    const [pendingClose, setPendingClose] = useState<{ path?: string } | null>(null)

    const isOpen = isModalOpen(Modals.SETTINGS)
    const requestedSection = getModalState(Modals.SETTINGS).activeSection
    const activeSection = requestedSection ?? selectedSection
    const profile = useProfileNames()
    const hasAccount = !isAutonomousMode && user.id !== '-1'
    const privacy = useProfilePrivacy(isOpen && hasAccount ? user.id : null)
    const connectionRequests = useConnectionRequests()
    const { reset } = profile
    const dirty = profile.dirty || privacy.dirty
    const loading = profile.loading || privacy.status === 'saving'
    const hasDeveloperSection = user?.perms === 'developer' || isDev
    const canOverrideExperiments = user?.perms === 'developer' && !isAutonomousMode
    const actions = useSettingsActions(isOpen)
    const sessionOwner = useRef<string | null>(null)

    useLayoutEffect(() => {
        sessionOwner.current = user.id
        return () => {
            sessionOwner.current = null
        }
    }, [user.id])

    useEffect(() => {
        if (!isOpen || !hasDeveloperSection) return

        let active = true
        void desktopApi.getRuntimeInfo().then(runtimeInfo => {
            if (active) setIsLocalDev(runtimeInfo.isDev)
        })

        return () => {
            active = false
        }
    }, [hasDeveloperSection, isOpen])

    const handleClose = useCallback(
        (path?: string) => {
            reset()
            setPendingClose(null)
            setSearchQuery('')
            closeModal(Modals.SETTINGS)
            if (path) onNavigate(path)
        },
        [Modals.SETTINGS, closeModal, onNavigate, reset],
    )

    function requestClose(path?: string) {
        if (loading) return
        if (dirty) setPendingClose({ path })
        else handleClose(path)
    }

    async function handleCurrentClosed() {
        if (sessionOwner.current !== user.id) return
        await desktopApi.auth.deleteToken()
        if (sessionOwner.current !== user.id) return
        handleClose()
        closeModal(Modals.USER_PROFILE)
        setUser(previous => (previous.id === user.id ? userInitials : previous))
        onNavigate('/home', { replace: true })
        await client.clearStore().catch(error => console.error('Failed to clear the Apollo cache after logout:', error))
        toast.custom('success', t('header.logoutTitle', { name: user.nickname }), t('header.logoutMessage'))
    }

    const updateDeveloperSetting = useCallback(
        (setting: DeveloperSetting, value: boolean) => {
            void desktopApi.settings.updatePreferences({ [setting]: value })
            setApp(previous => ({
                ...previous,
                settings: { ...previous.settings, [setting]: value },
            }))
            const settingLabel = setting === 'showDevFrame' ? t('contextMenu.misc.showDevFrame') : t('contextMenu.misc.websocketStatus')
            toast.custom('success', t('common.doneTitle'), `${settingLabel}: ${t(value ? 'common.enabled' : 'common.disabled')}`)
        },
        [setApp, t],
    )

    const categories = useSettingsSchema({
        actions,
        app,
        canOverrideExperiments,
        hasDeveloperSection,
        isLocalDev,
        accountSettings: hasAccount
            ? {
                  profile: <ProfileSettings names={profile} />,
                  privacy: <PrivacySettings privacy={privacy} />,
                  connections: <ConnectionSettings requests={connectionRequests} />,
                  sessions: <SessionSettings key={user.id} onCurrentClosed={handleCurrentClosed} />,
              }
            : null,
        onNavigate: requestClose,
        onUpdateDeveloperSetting: updateDeveloperSetting,
    })
    const visibleCategories = useMemo(
        () => filterSettingsCategories(categories, requestedSection ? '' : searchQuery),
        [categories, requestedSection, searchQuery],
    )
    const sections = visibleCategories.flatMap(category => category.sections)
    const activeSectionExists = sections.some(section => section.id === activeSection)
    const fallbackSection = sections[0]?.id ?? 'general'
    const displayedSection = sections.find(section => section.id === activeSection) ?? sections.find(section => section.id === fallbackSection)

    useEffect(() => {
        if (!isOpen || !requestedSection) return
        if (requestedSection === 'connections' && !activeSectionExists && authorizing) return
        setSearchQuery('')
        setSelectedSection(activeSectionExists ? requestedSection : fallbackSection)
        setModalState(Modals.SETTINGS, activeSectionExists ? { activeSection: undefined } : { activeSection: undefined, connectionResult: undefined })
    }, [Modals.SETTINGS, isOpen, requestedSection, activeSectionExists, authorizing, fallbackSection, setModalState])

    useEffect(() => {
        if (!requestedSection && !activeSectionExists) {
            setSelectedSection(fallbackSection)
        }
    }, [activeSectionExists, fallbackSection, requestedSection])

    return (
        <CustomModalPS
            className={styles.modal}
            title={
                <div className={styles.modalHeader}>
                    <div className={styles.modalTitle}>{t('settingsModal.title')}</div>
                    <SearchBox
                        className={styles.searchBox}
                        value={searchQuery}
                        placeholder={t('settingsModal.searchPlaceholder')}
                        aria-label={t('settingsModal.searchPlaceholder')}
                        onChange={setSearchQuery as never}
                    />
                    <button
                        type="button"
                        className={styles.closeButton}
                        disabled={loading}
                        onClick={() => requestClose()}
                        aria-label={t('common.cancel')}
                    >
                        <IoCloseSharp size={20} aria-hidden="true" />
                    </button>
                </div>
            }
            isOpen={isOpen}
            onClose={() => requestClose()}
        >
            <div className={styles.settingsShell}>
                <SettingsNavigation
                    label={t('settingsModal.title')}
                    activeSection={activeSection}
                    categories={visibleCategories}
                    onSelect={setSelectedSection}
                />
                <main key={displayedSection?.id} className={styles.content} data-section={displayedSection?.id}>
                    {displayedSection ? (
                        <SettingsSection section={displayedSection} />
                    ) : (
                        <div className={styles.searchEmpty}>{t('settingsModal.searchEmpty')}</div>
                    )}
                </main>
            </div>
            <CustomModalPS
                isOpen={pendingClose !== null}
                onClose={() => setPendingClose(null)}
                title={t('changes.unsavedWarning')}
                text={t('profile.settings.discardPrompt')}
                buttons={[
                    { text: t('common.cancel'), variant: 'secondary', onClick: () => setPendingClose(null) },
                    { text: t('profile.settings.discard'), variant: 'danger', onClick: () => handleClose(pendingClose?.path) },
                ]}
            />
        </CustomModalPS>
    )
}

export default SettingsModal
