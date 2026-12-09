import React, { useCallback, useContext, useEffect, useId, useRef, useState } from 'react'

import { Helmet, HelmetProvider } from '@dr.pogodin/react-helmet'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'
import { FaHeadphones } from 'react-icons/fa6'
import { useNavigate } from 'react-router'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useListening } from '@app/providers/ListeningProvider'
import { useModalContext } from '@app/providers/modal'
import Header from '@widgets/layout/header'
import { useLayoutInstallers } from '@widgets/layout/model/useLayoutInstallers'
import ModUpdateBanner from '@widgets/layout/ui/ModUpdateBanner'
import userContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import NavButtonPulse from '@shared/ui/PSUI/NavButton'
import TooltipButton from '@shared/ui/tooltip_button'

import * as pageStyles from '@widgets/layout/layout.module.scss'

const UPDATE_OVERLAY_LEAD_IN_MS = 550
const UPDATE_OVERLAY_TIMEOUT_MS = 10_000

interface LayoutProps {
    title: string
    titleDetail?: {
        label: string
        icon?: string
    }
    children: React.ReactNode
    goBack?: boolean
}

const Layout: React.FC<LayoutProps> = ({ title, titleDetail, children, goBack }) => {
    const { app, setApp, updateAvailable, modInfo, musicInstalled, setMusicInstalled, setMusicVersion, isAutonomousMode, loading } =
        useContext(userContext)
    const { t } = useTranslation()
    const { Modals, openModal } = useModalContext()
    const navigate = useNavigate()
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const [isPreparingUpdate, setIsPreparingUpdate] = useState(false)
    const updateDialogRef = useRef<HTMLDialogElement>(null)
    const updateTitleId = useId()
    const { isModUpdateAvailable, modInstallError, startUpdate } = useLayoutInstallers({
        app,
        modInfo,
        musicInstalled,
        openModal,
        setApp,
        setMusicInstalled,
        setMusicVersion,
        t,
        modals: {
            LINUX_ASAR_PATH: Modals.LINUX_ASAR_PATH,
            LINUX_PERMISSIONS_MODAL: Modals.LINUX_PERMISSIONS_MODAL,
            MOD_CHANGELOG: Modals.MOD_CHANGELOG,
        },
    })
    const listening = useListening()
    const storePageEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientExtensionStoreAccess, false)
    const usersPageEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientUsersPageAccess, false)
    const showAuthRequired = !loading && isAutonomousMode
    const openAuthRequiredModal = useCallback(
        (event: React.MouseEvent<HTMLAnchorElement>) => {
            event.preventDefault()
            openModal(Modals.BASIC_CONFIRMATION, {
                title: t('layout.authRequired.title'),
                description: t('layout.authRequired.description'),
                confirmLabel: t('header.login'),
                onConfirm: () => navigate('/auth'),
            })
        },
        [Modals.BASIC_CONFIRMATION, navigate, openModal, t],
    )
    const openSettings = useCallback(
        (event: React.MouseEvent<HTMLAnchorElement>) => {
            event.preventDefault()
            openModal(Modals.SETTINGS)
        },
        [Modals.SETTINGS, openModal],
    )

    const showDevFrame = app.info.devmark && app.settings.showDevFrame

    useEffect(() => {
        const dialog = updateDialogRef.current
        if (!isPreparingUpdate || !dialog) return

        const unsubscribe = desktopApi.updates.onDownloadFailed(failure => {
            if (failure?.phase === 'install') setIsPreparingUpdate(false)
        })
        dialog.showModal()
        const installTimer = window.setTimeout(() => desktopApi.updates.install(), UPDATE_OVERLAY_LEAD_IN_MS)
        const dismissTimer = window.setTimeout(() => setIsPreparingUpdate(false), UPDATE_OVERLAY_TIMEOUT_MS)

        return () => {
            window.clearTimeout(installTimer)
            window.clearTimeout(dismissTimer)
            unsubscribe()
            dialog.close()
        }
    }, [isPreparingUpdate])

    return (
        <HelmetProvider>
            <Helmet>
                <title>{`${title}${titleDetail ? ` / ${titleDetail.label}` : ''} - PulseSync`}</title>
            </Helmet>
            <div className={pageStyles.children}>
                <Header goBack={goBack} title={title} titleDetail={titleDetail} />
                <div className={pageStyles.main_window} style={showDevFrame ? { bottom: '20px', borderRadius: '0 0 7px 7px' } : {}}>
                    <div className={pageStyles.navigation_bar}>
                        <nav className={pageStyles.navigation_buttons}>
                            <NavButtonPulse to="/home" text={t('layout.nav.home')}>
                                <img src={staticAsset('assets/icons/ui/home.svg')} alt="" aria-hidden="true" />
                            </NavButtonPulse>
                            <span className={pageStyles.navigationDivider} aria-hidden="true" />
                            <NavButtonPulse
                                to="/extensions"
                                text={t('layout.nav.addonsBeta').concat(showAuthRequired ? `\n${t('layout.nav.unavailableInAutonomous')}` : '')}
                                disabled={loading || !musicInstalled}
                                onClick={showAuthRequired ? openAuthRequiredModal : undefined}
                            >
                                <img src={staticAsset('assets/icons/ui/extensions.svg')} alt="" aria-hidden="true" />
                            </NavButtonPulse>
                            <NavButtonPulse
                                to="/store"
                                text={t('layout.nav.extensionsStore').concat(showAuthRequired ? `\n${t('layout.nav.unavailableInAutonomous')}` : '')}
                                disabled={loading || !musicInstalled || (!isAutonomousMode && !storePageEnabled)}
                                onClick={showAuthRequired ? openAuthRequiredModal : undefined}
                            >
                                <img src={staticAsset('assets/icons/ui/store.svg')} alt="" aria-hidden="true" />
                            </NavButtonPulse>
                            <span className={pageStyles.navigationDivider} aria-hidden="true" />
                            <NavButtonPulse
                                to="/users"
                                text={t('layout.nav.users').concat(showAuthRequired ? `\n${t('layout.nav.unavailableInAutonomous')}` : '')}
                                disabled={loading || !musicInstalled || (!isAutonomousMode && !usersPageEnabled)}
                                onClick={showAuthRequired ? openAuthRequiredModal : undefined}
                            >
                                <img src={staticAsset('assets/icons/ui/users.svg')} alt="" aria-hidden="true" />
                            </NavButtonPulse>
                            {listening.available && !listening.loading && (
                                <NavButtonPulse to="/joint" text={t('pages.joint.title')}>
                                    <FaHeadphones className={pageStyles.listening_icon} aria-hidden="true" />
                                </NavButtonPulse>
                            )}
                        </nav>
                        <div className={clsx(pageStyles.navigation_buttons, pageStyles.alert_fix)}>
                            <NavButtonPulse text={t('settingsModal.title')} onClick={openSettings}>
                                <img src={staticAsset('assets/icons/ui/settings.svg')} alt="" aria-hidden="true" />
                            </NavButtonPulse>
                            {updateAvailable && (
                                <TooltipButton tooltipText={t('layout.installUpdateTooltip')} as={'div'}>
                                    <button
                                        type="button"
                                        className={pageStyles.update_download}
                                        aria-label={t('layout.installUpdateTooltip')}
                                        onClick={() => setIsPreparingUpdate(true)}
                                    >
                                        <img src={staticAsset('assets/icons/ui/download.svg')} alt="" aria-hidden="true" />
                                    </button>
                                </TooltipButton>
                            )}
                        </div>
                    </div>
                    <ModUpdateBanner
                        app={app}
                        isModUpdateAvailable={isModUpdateAvailable && !(app.mod.installed && app.mod.version)}
                        modInstallError={modInstallError}
                        modInfo={modInfo}
                        onStartUpdate={startUpdate}
                        t={t}
                    />
                    {children}
                </div>
            </div>
            <dialog
                ref={updateDialogRef}
                className={pageStyles.clientUpdateOverlay}
                aria-labelledby={updateTitleId}
                onCancel={event => event.preventDefault()}
            >
                <span className={pageStyles.clientUpdateSpinner} role="progressbar" aria-labelledby={updateTitleId} />
                <p id={updateTitleId}>{t('updates.preparingTitle')}</p>
            </dialog>
        </HelmetProvider>
    )
}

export default Layout
