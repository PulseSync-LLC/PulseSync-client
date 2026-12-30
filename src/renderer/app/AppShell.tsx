import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'

import { selectStoreAddonUpdates } from '@common/addons/storeUpdates'
import { MOD_INTEGRITY_RECHECK_MS } from '@common/types/modIntegrity'
import { STABLE_MOD_SOURCE } from '@common/types/modSource'
import { normalizeSupportedLanguage, rememberLanguage } from '@app/i18n'
import { useAppAuthorization } from '@app/model/useAppAuthorization'
import { useAppDesktopBindings } from '@app/model/useAppDesktopBindings'
import { useAppInitialization } from '@app/model/useAppInitialization'
import { useRendererErrorLogging } from '@app/model/useRendererErrorLogging'
import AppProviders from '@app/providers/AppProviders'
import { useNotificationsController } from '@app/providers/notifications/useNotificationsController'
import { SocketProvider } from '@app/providers/socket'
import { createAppRouter } from '@app/router'
import { fetchInstalledStoreAddonUpdates, getInstalledStoreAddonUpdatesKey } from '@entities/addon/api/storeAddons'
import { isRestrictedLegacyAddon } from '@entities/addon/lib/legacyAddonRestrictions'
import AddonInitials from '@entities/addon/model/addon.initials'
import { prepareModReleaseUpdate } from '@entities/mod/lib/installModRelease'
import { getModReleaseIdentity, isModReleaseUpdateAvailable } from '@entities/mod/lib/modReleaseUpdate'
import modInitials from '@entities/mod/model/mod.initials'
import settingsInitials from '@entities/settings/model/settings.initials'
import userInitials from '@entities/user/model/user.initials'
import client from '@shared/api/apolloClient'
import { desktopApi } from '@shared/desktop/desktopApi'
import { usePextDnDImport } from '@shared/lib/usePextDnDImport'
import toast from '@shared/ui/toast'

import type { LegacyAddonRestrictionsState } from '@app/AppShell.types'
import type { DesktopInstallModRequest } from '@common/desktopApi/contract'
import type Addon from '@entities/addon/model/addon.interface'
import type { AppInfoInterface } from '@entities/appInfo/model/appinfo.interface'
import type { ModInterface } from '@entities/mod/model/modInterface'
import type SettingsInterface from '@entities/settings/model/settings.interface'
import type { WidgetStatus } from '@entities/user/model/context/types'
import type UserInterface from '@entities/user/model/user.interface'

const STORE_ADDON_UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000
const MOD_UPDATE_TOAST_ID = 'mod-update-check'

function App() {
    const { i18n, t } = useTranslation()
    const tRef = useRef(t)
    const [updateAvailable, setUpdate] = useState(false)
    const [user, setUser] = useState<UserInterface>(userInitials)
    const [app, setApp] = useState<SettingsInterface>(settingsInitials)
    const [modInfo, setMod] = useState<ModInterface[]>(modInitials)
    const [preparedModUpdate, setPreparedModUpdate] = useState<DesktopInstallModRequest | null>(null)
    const [isModUpdating, setIsModUpdating] = useState(false)
    const [addons, setAddons] = useState<Addon[]>(AddonInitials)
    const [achievementCatalogRevision, setAchievementCatalogRevision] = useState(0)
    const [navigateTo, setNavigateTo] = useState<string | null>(null)
    const [navigateState, setNavigateState] = useState<Addon | null>(null)
    const [loading, setLoading] = useState(true)
    const [localSettingsReady, setLocalSettingsReady] = useState(false)
    const [musicInstalled, setMusicInstalled] = useState<boolean | null>(null)
    const [musicVersion, setMusicVersion] = useState<string | null>(null)
    const [widgetStatus, setWidgetStatus] = useState<WidgetStatus>(null)
    const [isAppDeprecated, setIsAppDeprecated] = useState(false)
    const [legacyAddonRestrictions, setLegacyAddonRestrictions] = useState<LegacyAddonRestrictionsState>({ enabled: false, loading: true })
    const toastReference = useRef<string | null>(null)
    const modUpdateRevisionRef = useRef(0)
    const lastNotInstalledToastKeyRef = useRef<string | null>(null)
    const storeAddonUpdateCheckInFlightRef = useRef(false)
    const autoUpdatingStoreAddonIdsRef = useRef<Set<string>>(new Set())

    const [appInfo] = useState<AppInfoInterface[]>([])
    const appRef = useRef(app)
    const isAutonomousMode = user.id === '-1'
    const backgroundOwnsAddonUpdates = typeof desktopApi.background?.checkAddonUpdates === 'function'

    useEffect(() => {
        tRef.current = t
    }, [t])

    useRendererErrorLogging()

    useEffect(() => {
        appRef.current = app
    }, [app])

    useEffect(() => {
        const language = normalizeSupportedLanguage(app.settings.language)
        rememberLanguage(language)
        if (i18n.language !== language) {
            void i18n.changeLanguage(language)
        }
    }, [app.settings.language, i18n])

    const { notificationsValue, handleNotificationCreated, handleNotificationRead, handleNotificationsReadAll } = useNotificationsController(user.id)

    const router = useMemo(() => createAppRouter(), [])
    const restoredAuthCallback = useRef(router.state.location.pathname === '/auth/callback')
    const { authorize } = useAppAuthorization({
        router,
        setIsAppDeprecated,
        setLoading,
        setUser,
        tRef,
        userId: user.id,
    })

    useEffect(() => {
        if (loading || !restoredAuthCallback.current) return
        restoredAuthCallback.current = false
        if (isAutonomousMode && router.state.location.pathname === '/auth/callback') void router.navigate('/home', { replace: true })
    }, [isAutonomousMode, loading, router])

    const refreshInstalledMod = useCallback(async () => {
        const updateRevision = modUpdateRevisionRef.current
        const mod = { ...settingsInitials.mod, ...(await desktopApi.mods.getInstalledState()) }
        if (updateRevision !== modUpdateRevisionRef.current) return appRef.current.mod
        if (JSON.stringify(appRef.current.mod) !== JSON.stringify(mod)) {
            appRef.current = { ...appRef.current, mod }
            setApp(previous => ({ ...previous, mod }))
        }
        return mod
    }, [])

    useEffect(() => {
        if (!localSettingsReady) return
        let refreshing = false
        const refresh = () => {
            if (refreshing) return
            refreshing = true
            void refreshInstalledMod()
                .catch(error => console.error('Failed to refresh installed mod:', error))
                .finally(() => {
                    refreshing = false
                })
        }
        const timer = window.setInterval(refresh, MOD_INTEGRITY_RECHECK_MS)
        window.addEventListener('focus', refresh)
        return () => {
            window.clearInterval(timer)
            window.removeEventListener('focus', refresh)
        }
    }, [localSettingsReady, refreshInstalledMod])

    const handleModUpdating = useCallback<typeof setIsModUpdating>(active => {
        modUpdateRevisionRef.current += 1
        setIsModUpdating(active)
    }, [])

    const fetchModInfo = useCallback(
        async (app: SettingsInterface, options?: { manual?: boolean; silentNotInstalled?: boolean; useHydratedMod?: boolean }) => {
            const updateRevision = modUpdateRevisionRef.current
            const isManualCheck = !!options?.manual
            const silentNotInstalled = !!options?.silentNotInstalled
            const manualToastId = isManualCheck
                ? toast.custom('loading', tRef.current('updates.checkingTitle'), tRef.current('common.pleaseWait'), {
                      id: MOD_UPDATE_TOAST_ID,
                      duration: Infinity,
                  })
                : null
            const updateManualToast = (kind: 'error' | 'info', title: string, msg: string) => {
                if (!manualToastId) return
                toast.update(manualToastId, { kind, title, msg, sticky: false, duration: 5000 })
            }
            const discardStaleCheck = () => {
                if (updateRevision === modUpdateRevisionRef.current && appRef.current.mod.integrityStatus !== 'UPDATING') return false
                if (manualToastId) toast.dismiss(manualToastId)
                return true
            }

            try {
                const [mods] = await Promise.all([
                    desktopApi.mods.getReleases() as Promise<ModInterface[] | undefined>,
                    options?.useHydratedMod && updateRevision === 0 ? Promise.resolve() : refreshInstalledMod(),
                ])
                if (Array.isArray(mods)) setMod(mods[0]?.downloadUrl ? mods : [])
                if (discardStaleCheck()) return
                if (!Array.isArray(mods)) {
                    console.error('Invalid response format for mod releases:', mods)
                    updateManualToast('error', tRef.current('common.errorTitle'), tRef.current('common.somethingWrongTitle'))
                    return
                }

                const latest = mods[0]
                if (!latest?.downloadUrl) {
                    updateManualToast('info', tRef.current('updates.mod.notFoundTitle'), tRef.current('updates.mod.notFoundMessage'))
                    return
                }

                if (app.settings.modSource.type === 'branch' && latest.channel === 'stable') {
                    setApp(previous => {
                        const currentSource = previous.settings.modSource
                        if (currentSource.type !== 'branch' || currentSource.branch !== app.settings.modSource.branch) return previous

                        return {
                            ...previous,
                            settings: {
                                ...previous.settings,
                                modSource: STABLE_MOD_SOURCE,
                            },
                        }
                    })
                }
                const installedMod = appRef.current.mod
                if (!installedMod.installed || !installedMod.version) {
                    const toastKey = `not-installed:${latest.modVersion}`
                    if (isManualCheck) {
                        lastNotInstalledToastKeyRef.current = toastKey
                        updateManualToast(
                            'info',
                            tRef.current('mod.notInstalledTitle'),
                            tRef.current('mod.availableVersion', { version: latest.modVersion }),
                        )
                    } else if (!silentNotInstalled && lastNotInstalledToastKeyRef.current !== toastKey) {
                        lastNotInstalledToastKeyRef.current = toastKey
                        toast.custom(
                            'info',
                            tRef.current('mod.notInstalledTitle'),
                            tRef.current('mod.availableVersion', { version: latest.modVersion }),
                        )
                    }
                    return
                }

                lastNotInstalledToastKeyRef.current = null
                if (isModReleaseUpdateAvailable(latest, installedMod)) {
                    prepareModReleaseUpdate(latest)
                    updateManualToast(
                        'info',
                        tRef.current('mod.updateAvailableTitle'),
                        tRef.current('mod.updateAvailableBody', { version: latest.modVersion }),
                    )
                    const releaseIdentity = getModReleaseIdentity(latest)
                    const lastNotifiedModVersion = localStorage.getItem('lastNotifiedModVersion')
                    if (lastNotifiedModVersion !== releaseIdentity) {
                        desktopApi.system.showNotification({
                            title: tRef.current('mod.updateAvailableTitle'),
                            body: tRef.current('mod.updateAvailableBody', { version: latest.modVersion }),
                        })
                        localStorage.setItem('lastNotifiedModVersion', releaseIdentity)
                    }
                } else {
                    updateManualToast('info', tRef.current('updates.mod.notFoundTitle'), tRef.current('updates.mod.notFoundMessage'))
                }
            } catch (modFetchError) {
                if (discardStaleCheck()) return
                console.error('Failed to fetch mod info:', modFetchError)
                if (isManualCheck) {
                    updateManualToast('error', tRef.current('common.errorTitle'), tRef.current('common.somethingWrongTitle'))
                } else {
                    toast.custom('error', tRef.current('common.errorTitle'), tRef.current('common.somethingWrongTitle'))
                }
            }
        },
        [refreshInstalledMod],
    )

    const reloadAddons = useCallback(async () => {
        const nextAddons = await desktopApi.addons.list()
        setAddons(Array.isArray(nextAddons) ? nextAddons : [])
    }, [])

    const refreshAddons = useCallback(async () => {
        await reloadAddons()
        await router.navigate('/extensions', { replace: true })
    }, [reloadAddons, router])

    const handleBackgroundAddonsChanged = useCallback(() => {
        void reloadAddons().catch(error => console.error('Failed to reload installed addons:', error))
    }, [reloadAddons])

    const syncStoreAddonUpdates = useCallback(
        async (installedAddons: Addon[]) => {
            if (backgroundOwnsAddonUpdates) {
                await desktopApi.background?.checkAddonUpdates().catch(error => console.error('Failed to request store addon updates:', error))
                return
            }
            if (isAutonomousMode || legacyAddonRestrictions.loading) {
                return
            }

            const storeInstalledAddons = installedAddons.filter(addon => addon.installSource === 'store' && addon.storeAddonId)
            if (!storeInstalledAddons.length || storeAddonUpdateCheckInFlightRef.current) {
                return
            }

            storeAddonUpdateCheckInFlightRef.current = true

            try {
                const updates = await fetchInstalledStoreAddonUpdates(storeInstalledAddons)
                const outdatedAddons = selectStoreAddonUpdates(storeInstalledAddons, updates)

                if (!outdatedAddons.length) {
                    return
                }

                const canAutoUpdate = appRef.current.settings.autoUpdateStoreAddons !== false
                const musicRunning = canAutoUpdate ? Boolean(await desktopApi.music.getRunningStatus()) : true

                let hasInstalledUpdates = false

                for (const { addon: installedAddon, publication: publishedAddon, channel, downloadUrl, version } of outdatedAddons) {
                    const updateKey = channel === 'dev' ? `dev:${publishedAddon.id}` : publishedAddon.id
                    const notificationKey = `lastNotifiedStoreAddonVersion:${updateKey}`

                    if (!musicRunning && canAutoUpdate) {
                        if (autoUpdatingStoreAddonIdsRef.current.has(updateKey)) {
                            continue
                        }

                        autoUpdatingStoreAddonIdsRef.current.add(updateKey)
                        try {
                            const result = (await desktopApi.addons.installStore({
                                id: publishedAddon.id,
                                updateOnly: true,
                                downloadUrl,
                                releaseChannel: channel,
                                title: publishedAddon.name,
                                legacyAddonRestrictionsOverrideGroup: legacyAddonRestrictions.overrideGroup,
                            })) as { reason?: string; success?: boolean } | null | undefined

                            if (!result?.success) {
                                throw new Error(result?.reason || 'STORE_ADDON_AUTO_UPDATE_FAILED')
                            }

                            const title = tRef.current('common.doneTitle')
                            const body = tRef.current('extensions.storeUpdateComplete', { name: publishedAddon.name })
                            desktopApi.system.showNotification({ title, body })
                            toast.custom('success', title, body)
                            localStorage.setItem(notificationKey, version)
                            hasInstalledUpdates = true
                        } catch (error) {
                            console.error(`Failed to auto-update store addon "${publishedAddon.name}":`, error)
                        } finally {
                            autoUpdatingStoreAddonIdsRef.current.delete(updateKey)
                        }

                        continue
                    }

                    if (isRestrictedLegacyAddon(installedAddon, legacyAddonRestrictions.enabled) && publishedAddon.type === 'script') continue

                    if (localStorage.getItem(notificationKey) === version) {
                        continue
                    }

                    const title = tRef.current('extensions.storeUpdateAvailableTitle')
                    const body = tRef.current('extensions.storeUpdateAvailableMessage', {
                        name: publishedAddon.name,
                        version,
                    })

                    desktopApi.system.showNotification({ title, body })
                    toast.custom('info', title, body)
                    localStorage.setItem(notificationKey, version)
                }

                if (hasInstalledUpdates) {
                    const nextInstalledAddons = await desktopApi.addons.list()
                    setAddons(Array.isArray(nextInstalledAddons) ? nextInstalledAddons : [])
                }
            } catch (error) {
                console.error('Failed to check store addon updates:', error)
            } finally {
                storeAddonUpdateCheckInFlightRef.current = false
            }
        },
        [
            backgroundOwnsAddonUpdates,
            isAutonomousMode,
            legacyAddonRestrictions.enabled,
            legacyAddonRestrictions.loading,
            legacyAddonRestrictions.overrideGroup,
        ],
    )

    const handleSocketAchievementsUpdate = useCallback(async (payload: unknown) => {
        setAchievementCatalogRevision(revision => revision + 1)

        if (!payload || typeof payload !== 'object') return

        const {
            userId: incomingUserId,
            userAchievements: incomingUserAchievements,
            levelInfoV2: incomingLevelInfo,
        } = payload as {
            userId?: string
            userAchievements?: unknown
            levelInfoV2?: unknown
        }

        if (!incomingUserId || !Array.isArray(incomingUserAchievements)) return

        setUser(prev => {
            if (prev.id !== incomingUserId) return prev
            return {
                ...prev,
                userAchievements: incomingUserAchievements,
                levelInfoV2:
                    incomingLevelInfo && typeof incomingLevelInfo === 'object'
                        ? (incomingLevelInfo as UserInterface['levelInfoV2'])
                        : prev.levelInfoV2,
            }
        })
    }, [])

    const handleSocketStoreAddonUpdated = useCallback(async () => {
        if (isAutonomousMode || !addons.length) {
            return
        }

        await syncStoreAddonUpdates(addons)
    }, [addons, isAutonomousMode, syncStoreAddonUpdates])

    const installedStoreRequestKey = useMemo(() => getInstalledStoreAddonUpdatesKey(addons), [addons])
    const checkInstalledStoreUpdates = useEffectEvent(() => syncStoreAddonUpdates(addons))
    const legacyAddonUpdatePolicy = backgroundOwnsAddonUpdates ? null : legacyAddonRestrictions

    useEffect(() => {
        if (user.id === '-1' || !installedStoreRequestKey || legacyAddonUpdatePolicy?.loading) return
        void checkInstalledStoreUpdates()
    }, [installedStoreRequestKey, legacyAddonUpdatePolicy, user.id])

    useEffect(() => {
        if (backgroundOwnsAddonUpdates || isAutonomousMode) {
            return
        }

        const intervalId = window.setInterval(() => {
            void checkInstalledStoreUpdates()
        }, STORE_ADDON_UPDATE_CHECK_INTERVAL_MS)

        return () => {
            window.clearInterval(intervalId)
        }
    }, [backgroundOwnsAddonUpdates, isAutonomousMode])

    useAppInitialization({
        appRef,
        fetchModInfo,
        setAddons,
        setApp,
        setLocalSettingsReady,
        setMusicInstalled,
        setMusicVersion,
        setWidgetStatus,
        userId: user.id,
    })

    usePextDnDImport()

    useEffect(() => {
        if (navigateTo && navigateState) {
            router.navigate(navigateTo, { state: { theme: navigateState } })
        }
    }, [navigateTo, navigateState, router])
    useAppDesktopBindings({
        appRef,
        fetchModInfo,
        router,
        setAddons,
        setNavigateState,
        setNavigateTo,
        setPreparedModUpdate,
        setIsModUpdating: handleModUpdating,
        setUpdate,
        t,
        toastReference,
    })

    const handleSocketLogout = useCallback(async () => {
        await client.clearStore()
        setUser(userInitials)
        setAchievementCatalogRevision(0)
        await router.navigate('/home', { replace: true })
    }, [router])

    return (
        <SocketProvider
            userId={user.id}
            appVersion={app.info.version}
            setUser={setUser}
            onLogout={handleSocketLogout}
            onReconnect={notificationsValue.refresh}
            onAchievementsUpdate={handleSocketAchievementsUpdate}
            onAddonStoreUpdated={backgroundOwnsAddonUpdates ? undefined : handleSocketStoreAddonUpdated}
            onLocalAddonsChanged={handleBackgroundAddonsChanged}
            onNotificationCreated={handleNotificationCreated}
            onNotificationRead={handleNotificationRead}
            onNotificationsReadAll={handleNotificationsReadAll}
        >
            <AppProviders
                user={user}
                setUser={setUser}
                isAutonomousMode={isAutonomousMode}
                authorize={authorize}
                loading={loading}
                localSettingsReady={localSettingsReady}
                musicInstalled={musicInstalled}
                setMusicInstalled={setMusicInstalled}
                musicVersion={musicVersion}
                setMusicVersion={setMusicVersion}
                widgetStatus={widgetStatus}
                setWidgetStatus={setWidgetStatus}
                app={app}
                setApp={setApp}
                isAppDeprecated={isAppDeprecated}
                setIsAppDeprecated={setIsAppDeprecated}
                updateAvailable={updateAvailable}
                setUpdate={setUpdate}
                appInfo={appInfo}
                setAddons={setAddons}
                addons={addons}
                setMod={setMod}
                modInfo={modInfo}
                isModUpdating={isModUpdating}
                preparedModUpdate={preparedModUpdate}
                achievementCatalogRevision={achievementCatalogRevision}
                checkModUpdates={fetchModInfo}
                refreshAddons={refreshAddons}
                notificationsValue={notificationsValue}
                router={router}
                onLegacyAddonRestrictionsChange={setLegacyAddonRestrictions}
            />
        </SocketProvider>
    )
}

export default App
