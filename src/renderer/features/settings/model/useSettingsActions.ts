import { useContext, useEffect, useState } from 'react'

import { useTranslation } from 'react-i18next'

import config from '@common/appConfig'
import { STABLE_MOD_SOURCE } from '@common/types/modSource'
import { useClientUpdateChannel } from '@app/providers/ClientUpdateChannelProvider'
import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useModalContext } from '@app/providers/modal'
import { useObsWidgetInstallation } from '@features/settings/model/useObsWidgetInstallation'
import { installModRelease, prepareModReleaseUpdate } from '@entities/mod/lib/installModRelease'
import userContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type { ModSourceCatalog, ModSourceSelection } from '@common/types/modSource'
import type { ModInterface } from '@entities/mod/model/modInterface'
import type SettingsInterface from '@entities/settings/model/settings.interface'

export type UpdateSource = 'backend' | 'github'

export function useSettingsActions(enabled: boolean) {
    const { t, i18n } = useTranslation()
    const { app, setApp, widgetStatus, setWidgetStatus, isAutonomousMode, checkModUpdates, cloudSettings } = useContext(userContext)
    const { Modals, openModal } = useModalContext()
    const { isExperimentEnabled } = useExperiments()
    const [updateSource, setUpdateSourceState] = useState<UpdateSource>('backend')
    const [sourceSaving, setSourceSaving] = useState(false)
    const clientChannel = useClientUpdateChannel()
    const { refresh: refreshChannel } = clientChannel
    const [desktopRuntime, setDesktopRuntime] = useState({ isLinux: false, isWindows: false })
    const [musicStartupSaving, setMusicStartupSaving] = useState(false)
    const [modSourceCatalog, setModSourceCatalog] = useState<ModSourceCatalog>({
        branches: [],
        selected: app.settings.modSource || STABLE_MOD_SOURCE,
    })
    const [modSourceLoading, setModSourceLoading] = useState(false)

    const subscriptionPageEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.WebSubscriptionsPage, false)
    const canResetAsarPath = desktopRuntime.isLinux && Boolean(app.settings.modSavePath)
    const updateSourceSwitchBlocked = sourceSaving || clientChannel.busy || clientChannel.pending === 'saving'

    const openAppDirectory = () => desktopApi.system.openAppDirectory()
    const openObsWidgetDirectory = () => desktopApi.system.openObsWidgetDirectory()
    const openSubscriptionPage = () => desktopApi.system.openExternal(`${config.WEBSITE_URL}/subscription`)
    const openBoostyUrl = () => desktopApi.system.openExternal(config.BOOSTY_URL)

    const resetAsarPath = () => {
        if (!desktopRuntime.isLinux) return
        void desktopApi.settings.updatePreferences({ modSavePath: '' })
        toast.custom('success', t('common.doneTitle'), t('contextMenu.mod.resetAsarPathSuccess'))
    }

    const deleteMod = () => {
        const toastId = toast.custom('info', t('common.waitTitle'), t('mod.removing'))

        const handleFailure = (args: any) => {
            toast.custom('error', t('common.somethingWrongTitle'), t('mod.removeError', { message: args.error }), { id: toastId })
            if (args?.type === 'linux_permissions_required' && desktopRuntime.isLinux) {
                openModal(Modals.LINUX_PERMISSIONS_MODAL)
            }
        }

        const handleSuccess = () => {
            toast.custom('success', t('common.doneTitle'), t('mod.removedSuccess'), { id: toastId })
            setApp((previous: SettingsInterface) => {
                const updated: SettingsInterface = {
                    ...previous,
                    mod: { ...previous.mod, installed: false, version: '', integrityBlocked: false, integrityStatus: 'NOT_INSTALLED' },
                }
                void checkModUpdates(updated, { silentNotInstalled: true })
                return updated
            })
        }

        let unsubscribeSuccess = () => {}
        let unsubscribeFailure = () => {}
        unsubscribeSuccess = desktopApi.mods.onRemoveSuccess(() => {
            unsubscribeSuccess()
            unsubscribeFailure()
            handleSuccess()
        })
        unsubscribeFailure = desktopApi.mods.onRemoveFailure(payload => {
            unsubscribeSuccess()
            unsubscribeFailure()
            handleFailure(payload)
        })

        desktopApi.mods.remove()
        window.localStorage.removeItem('lastNotifiedModVersion')
    }

    const downloadObsWidget = useObsWidgetInstallation()

    const removeObsWidget = () => {
        const toastId = toast.custom('info', t('common.waitTitle'), t('obsWidget.removing'))
        let unsubscribeSuccess = () => {}
        let unsubscribeFailure = () => {}

        unsubscribeSuccess = desktopApi.widgets.onRemoveSuccess(() => {
            unsubscribeSuccess()
            unsubscribeFailure()
            toast.custom('success', t('common.doneTitle'), t('obsWidget.removeSuccess'), { id: toastId })
            setWidgetStatus('missing')
        })
        unsubscribeFailure = desktopApi.widgets.onRemoveFailure(payload => {
            unsubscribeSuccess()
            unsubscribeFailure()
            toast.custom('error', t('common.errorTitle'), t('obsWidget.removeError', { message: (payload as { error?: string }).error }), {
                id: toastId,
            })
        })
        desktopApi.widgets.removeObs()
    }

    const clearModCache = () => {
        const toastId = toast.custom('info', t('common.waitTitle'), t('mod.cacheClearing'))
        let unsubscribeSuccess = () => {}
        let unsubscribeFailure = () => {}

        unsubscribeSuccess = desktopApi.mods.onClearCacheSuccess(() => {
            unsubscribeSuccess()
            unsubscribeFailure()
            toast.custom('success', t('common.doneTitle'), t('mod.cacheCleared'), { id: toastId })
        })
        unsubscribeFailure = desktopApi.mods.onClearCacheFailure(payload => {
            unsubscribeSuccess()
            unsubscribeFailure()
            toast.custom('error', t('common.errorTitle'), t('mod.cacheClearError', { message: (payload as { error?: string }).error }), {
                id: toastId,
            })
        })
        desktopApi.mods.clearCache()
    }

    const copyWidgetPath = async () => {
        try {
            const widgetPath = await desktopApi.widgets.getObsPath()
            if (!widgetPath) {
                toast.custom('error', t('common.errorTitle'), t('obsWidget.pathFetchError'))
                return
            }
            await desktopApi.system.writeClipboardText(widgetPath)
            toast.custom('success', t('common.doneTitle'), t('obsWidget.pathCopied'))
        } catch {
            toast.custom('error', t('common.errorTitle'), t('obsWidget.pathCopyError'))
        }
    }

    const setStartWithMusic = async (enabled: boolean) => {
        if (musicStartupSaving || !desktopRuntime.isWindows) return
        setMusicStartupSaving(true)
        try {
            await desktopApi.settings.updatePreferences({ startWithMusic: enabled })
            setApp(previous => ({ ...previous, settings: { ...previous.settings, startWithMusic: enabled } }))
        } catch (error) {
            console.error('[Settings] Failed to save music startup preference', error)
            toast.custom('error', t('common.errorTitle'), t('settingsModal.musicStartup.error'))
        } finally {
            setMusicStartupSaving(false)
        }
    }

    const toggleSetting = (type: string, status: boolean) => {
        const statusLabel = status ? t('common.enabled') : t('common.disabled')
        const preferenceByType: Record<string, Record<string, boolean>> = {
            autoTray: { autoStartInTray: status },
            openWindowOnManualLaunch: { openWindowOnManualLaunch: status },
            autoStart: { autoStartApp: status },
            autoStartMusic: { autoStartMusic: status },
            askSavePath: { askSavePath: status },
            saveAsMp3: { saveAsMp3: status },
            closeAppInTray: { closeAppInTray: status },
            deletePextAfterImport: { deletePextAfterImport: status },
            autoUpdateStoreAddons: { autoUpdateStoreAddons: status },
            hardwareAcceleration: { hardwareAcceleration: status },
            showModModalAfterInstall: { showModModalAfterInstall: status },
            saveWindowPositionOnRestart: { saveWindowPositionOnRestart: status },
            saveWindowDimensionsOnRestart: { saveWindowDimensionsOnRestart: status },
        }
        const preference = preferenceByType[type]
        if (!preference) return

        void desktopApi.settings.updatePreferences(preference)

        const toastKeyByType: Record<string, string> = {
            autoTray: 'settings.toggles.autoTray',
            openWindowOnManualLaunch: 'settings.toggles.openWindowOnManualLaunch',
            autoStart: 'settings.toggles.autoStartApp',
            autoStartMusic: 'settings.toggles.autoStartMusic',
            askSavePath: 'settings.toggles.askSavePath',
            saveAsMp3: 'settings.toggles.saveAsMp3',
            closeAppInTray: 'settings.toggles.closeAppInTray',
            deletePextAfterImport: 'settings.toggles.deletePextAfterImport',
            autoUpdateStoreAddons: 'settings.toggles.autoUpdateStoreAddons',
            showModModalAfterInstall: 'settings.toggles.showModChangelog',
            saveWindowPositionOnRestart: 'settings.toggles.saveWindowPosition',
            saveWindowDimensionsOnRestart: 'settings.toggles.saveWindowDimensions',
        }
        const message = type === 'hardwareAcceleration' ? t('settings.restartRequired') : t(toastKeyByType[type], { status: statusLabel })
        toast.custom('success', t('common.doneTitle'), message)

        setApp((previous: SettingsInterface) => ({
            ...previous,
            settings: { ...previous.settings, ...preference },
        }))
    }

    const setLanguage = async (language: string) => {
        if (app.settings.language === language) return
        await i18n.changeLanguage(language)
        await desktopApi.settings.setLanguage(language)
        setApp((previous: SettingsInterface) => ({
            ...previous,
            settings: { ...previous.settings, language },
        }))
    }

    const collectLogs = async () => {
        const toastId = toast.custom('info', t('common.waitTitle'), t('contextMenu.misc.logsCollecting'))
        const showArchiveError = () => toast.custom('error', t('common.errorTitle'), t('contextMenu.misc.logsFailed'), { id: toastId })
        try {
            const result = await desktopApi.system.createLogArchive()
            if (result !== 'complete' && result !== 'partial') {
                showArchiveError()
                return
            }
            const message = result === 'partial' ? 'contextMenu.misc.logsPartial' : 'contextMenu.misc.logsReady'
            toast.custom('success', t('common.doneTitle'), t(message), { id: toastId })
        } catch {
            showArchiveError()
        }
    }

    useEffect(() => {
        if (!enabled) return

        let active = true
        void refreshChannel()
        void desktopApi.updates
            .getSource()
            .then(source => {
                if (active) setUpdateSourceState(source === 'github' ? 'github' : 'backend')
            })
            .catch(() => {
                if (active) setUpdateSourceState('backend')
            })

        return () => {
            active = false
        }
    }, [enabled, refreshChannel])

    useEffect(() => {
        if (!enabled) return

        let active = true
        setModSourceLoading(true)
        void desktopApi.mods
            .getSources()
            .then(catalog => {
                if (active) setModSourceCatalog(catalog)
            })
            .catch(error => {
                console.error('[Settings] Failed to load mod sources', error)
                if (active) toast.custom('error', t('common.errorTitle'), t('contextMenu.mod.sourceLoadError'))
            })
            .finally(() => {
                if (active) setModSourceLoading(false)
            })

        return () => {
            active = false
        }
    }, [enabled, t])

    useEffect(() => {
        if (!enabled) return
        let active = true
        void desktopApi.getRuntimeInfo().then(runtimeInfo => {
            if (active) setDesktopRuntime({ isLinux: runtimeInfo.isLinux, isWindows: runtimeInfo.platform === 'win32' })
        })
        return () => {
            active = false
        }
    }, [enabled])

    const setReleaseSource = async (nextSource: UpdateSource) => {
        if (nextSource === updateSource || updateSourceSwitchBlocked) return
        setSourceSaving(true)
        try {
            const response = (await desktopApi.updates.setSource(nextSource)) as { source?: UpdateSource } | undefined
            const appliedSource = response?.source || nextSource
            setUpdateSourceState(appliedSource)
            toast.custom(
                'success',
                t('common.doneTitle'),
                t('contextMenu.updates.sourceChanged', { source: t(`contextMenu.updates.${appliedSource}`) }),
            )
            desktopApi.updates.check({ manual: true })
            void checkModUpdates(app, { silentNotInstalled: true })
        } catch (error) {
            const isBusy = error instanceof Error && error.message === 'UPDATE_SOURCE_BUSY'
            toast.custom('error', t('common.errorTitle'), isBusy ? t('contextMenu.updates.busy') : t('contextMenu.updates.sourceChangeError'))
        } finally {
            setSourceSaving(false)
        }
    }

    const setModSource = async (selection: ModSourceSelection) => {
        const selected = modSourceCatalog.selected
        if (selected.type === selection.type && selected.branch === selection.branch) return

        setModSourceLoading(true)
        try {
            const response = await desktopApi.mods.selectSource(selection)
            const release = response.release as ModInterface | undefined
            if (!release?.downloadUrl) throw new Error('MOD_SOURCE_UNAVAILABLE')

            const nextApp: SettingsInterface = {
                ...app,
                settings: {
                    ...app.settings,
                    modSource: response.selection,
                },
            }
            setApp(nextApp)
            setModSourceCatalog(previous => ({ ...previous, selected: response.selection }))
            if (app.mod.installed && app.mod.version) {
                prepareModReleaseUpdate(release)
            } else {
                installModRelease(release)
            }
            void checkModUpdates(nextApp, { silentNotInstalled: true })
        } catch (error) {
            console.error('[Settings] Failed to switch mod source', error)
            toast.custom('error', t('common.errorTitle'), t('contextMenu.mod.sourceChangeError'))
        } finally {
            setModSourceLoading(false)
        }
    }

    return {
        app,
        cloudSettings,
        canResetAsarPath,
        checkAppUpdates: () => desktopApi.updates.check({ manual: true }),
        checkModUpdates: () => checkModUpdates(app, { manual: true }),
        clearModCache,
        clientChannel,
        collectLogs,
        copyWidgetPath,
        deleteMod,
        downloadObsWidget,
        isAutonomousMode,
        isLinux: desktopRuntime.isLinux,
        isWindows: desktopRuntime.isWindows,
        musicStartupSaving,
        modSourceCatalog,
        modSourceLoading,
        openAppDirectory,
        openBoostyUrl,
        openObsWidgetDirectory,
        openSubscriptionPage,
        openAppChangelog: () => openModal(Modals.APP_CHANGELOG),
        openModChangelog: () => openModal(Modals.MOD_CHANGELOG),
        removeObsWidget,
        resetAsarPath,
        setLanguage,
        setModSource,
        setReleaseSource,
        setStartWithMusic,
        subscriptionPageEnabled,
        toggleSetting,
        updateSource,
        updateSourceSwitchBlocked,
        widgetStatus,
    }
}
