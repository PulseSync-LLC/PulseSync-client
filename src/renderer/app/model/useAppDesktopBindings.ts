import { useCallback, useEffect, useRef } from 'react'

import rendererHttpClient from '@shared/api/http/client'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type { DesktopInstallModRequest, DesktopUpdateAvailablePayload, DesktopUpdateFailurePayload } from '@common/desktopApi/contract'
import type Addon from '@entities/addon/model/addon.interface'
import type SettingsInterface from '@entities/settings/model/settings.interface'
import type { TFunction } from 'i18next'

const CLIENT_UPDATE_TOAST_ID = 'client-update-progress'

type Params = {
    appRef: React.MutableRefObject<SettingsInterface>
    fetchModInfo: (app: SettingsInterface, options?: { manual?: boolean; silentNotInstalled?: boolean }) => Promise<void>
    router: { navigate: (to: string, options?: any) => Promise<void> | void }
    setAddons: React.Dispatch<React.SetStateAction<Addon[]>>
    setNavigateState: React.Dispatch<React.SetStateAction<Addon | null>>
    setNavigateTo: React.Dispatch<React.SetStateAction<string | null>>
    setPreparedModUpdate: React.Dispatch<React.SetStateAction<DesktopInstallModRequest | null>>
    setIsModUpdating: React.Dispatch<React.SetStateAction<boolean>>
    setUpdate: React.Dispatch<React.SetStateAction<boolean>>
    t: TFunction
    toastReference: React.MutableRefObject<string | null>
}

export function useAppDesktopBindings({
    appRef,
    fetchModInfo,
    router,
    setAddons,
    setNavigateState,
    setNavigateTo,
    setPreparedModUpdate,
    setIsModUpdating,
    setUpdate,
    t,
    toastReference,
}: Params) {
    const manualUpdateCheckPendingRef = useRef(false)
    const rendererUpdateVersionRef = useRef<string | null>(null)
    const clientUpdateDownloadedRef = useRef(false)

    const handleOpenAddon = useCallback(
        (data: unknown) => {
            if (data && typeof data === 'object' && 'storeAddonId' in data) {
                const storeAddonId = String((data as { storeAddonId?: unknown }).storeAddonId || '').trim()
                if (storeAddonId) {
                    void router.navigate('/store', { state: { openAddonId: storeAddonId } })
                }
                return
            }

            const addonName = String(data || '')
            desktopApi.addons
                .list()
                .then(result => {
                    const fetchedAddons = result as Addon[]
                    const requested = addonName.toLowerCase()
                    const foundAddon = fetchedAddons.find(
                        addon =>
                            addon.name === addonName ||
                            addon.directoryName === addonName ||
                            addon.name.toLowerCase() === requested ||
                            addon.directoryName.toLowerCase() === requested,
                    )

                    if (!foundAddon) return

                    if (!['theme', 'script', 'web-addon'].includes(foundAddon.type)) {
                        toast.custom('error', t('common.errorTitleShort'), t('addons.invalidType'), undefined, undefined, 15000)
                        return
                    }

                    setAddons(fetchedAddons)
                    setNavigateTo(`/${encodeURIComponent(foundAddon.directoryName)}`)
                    setNavigateState(foundAddon)
                })
                .catch(error => console.error('Error getting themes:', error))
        },
        [router, setAddons, setNavigateState, setNavigateTo, t],
    )

    useEffect(() => {
        const unsubscribeOpenAddon = desktopApi.addons.onOpenRequested(handleOpenAddon)

        return () => {
            unsubscribeOpenAddon()
        }
    }, [handleOpenAddon])

    useEffect(() => {
        if (typeof window === 'undefined' || typeof navigator === 'undefined') return

        const handleModUpdateCheck = async (data?: { manual?: boolean }) => {
            await fetchModInfo(appRef.current, { manual: !!data?.manual })
        }

        const handleModUpdateReady = (payload: unknown) => {
            const release = payload && typeof payload === 'object' ? (payload as { release?: DesktopInstallModRequest }).release : undefined
            if (release) {
                setPreparedModUpdate(release)
                setIsModUpdating(false)
            }
        }

        const handleModUpdateStarted = () => {
            setPreparedModUpdate(null)
            setIsModUpdating(true)
        }

        const handleModUpdateFinished = () => {
            setPreparedModUpdate(null)
            setIsModUpdating(false)
        }

        const handleClientReady = () => {
            desktopApi.music.refreshModInfo()
            desktopApi.music.requestTrackInfo()
        }

        const premiumUserCheck = async () => {
            const response = await rendererHttpClient.post<{
                expiresAt?: string
                ok?: boolean
                token?: string
            }>('/user/subscription/token', {
                auth: true,
            })
            const data = response.data
            if (data.ok) {
                desktopApi.auth.sendPremiumToken({
                    ok: true,
                    token: data.token,
                    expiresAt: data.expiresAt,
                })
            }
        }

        const handleCheckUpdate = (data: any) => {
            if (data?.kind === 'renderer' && data.updateAvailable === false) {
                rendererUpdateVersionRef.current = null
                setUpdate(clientUpdateDownloadedRef.current)
                return
            }
            const isManualCheck = !!data?.manual
            const isChecking = !!data?.checking

            if (isManualCheck && isChecking) {
                manualUpdateCheckPendingRef.current = true
                toastReference.current = toast.custom('loading', t('updates.checkingTitle'), t('common.pleaseWait'), {
                    id: CLIENT_UPDATE_TOAST_ID,
                    duration: Infinity,
                })
            }

            if (data?.updateAvailable === false) {
                clientUpdateDownloadedRef.current = false
                setUpdate(rendererUpdateVersionRef.current !== null)

                if (isManualCheck && !isChecking) {
                    manualUpdateCheckPendingRef.current = false
                    if (toastReference.current) {
                        toast.update(toastReference.current, {
                            kind: 'info',
                            title: t('updates.notFoundTitle'),
                            msg: t('updates.notFoundMessage'),
                            sticky: false,
                            duration: 5000,
                        })
                    } else {
                        toast.custom('info', t('updates.notFoundTitle'), t('updates.notFoundMessage'))
                    }
                    manualUpdateCheckPendingRef.current = false
                } else if (toastReference.current) {
                    toast.dismiss(toastReference.current)
                }
                toastReference.current = null
            }
        }

        const onDownloadProgress = (value: unknown) => {
            const phase = value !== null && typeof value === 'object' && 'phase' in value ? (value as { phase?: unknown }).phase : undefined
            const preparing = phase === 'preparing'
            const installing = phase === 'installing'
            if (!preparing && !installing && typeof value !== 'number') return
            manualUpdateCheckPendingRef.current = false
            const title = installing ? t('updates.installingTitle') : preparing ? t('updates.preparingTitle') : t('updates.downloadingTitle')
            const message = installing ? t('common.pleaseWait') : preparing ? t('updates.preparingLabel') : t('updates.downloadingLabel')
            if (!toastReference.current) {
                toastReference.current = toast.custom('loading', title, installing || preparing ? message : t('common.pleaseWait'), {
                    id: CLIENT_UPDATE_TOAST_ID,
                    duration: Infinity,
                })
            }
            toast.update(toastReference.current, {
                kind: 'loading',
                title,
                msg: message,
                value: typeof value === 'number' ? value : undefined,
            })
        }

        const onDownloadFailed = (failure?: DesktopUpdateFailurePayload) => {
            const errorKey =
                failure?.phase === 'install'
                    ? 'updates.installError'
                    : failure?.phase === 'prepare'
                      ? 'updates.prepareError'
                      : failure?.phase === 'check'
                        ? 'updates.checkError'
                        : 'updates.downloadError'
            const message = t(errorKey)
            manualUpdateCheckPendingRef.current = false
            clientUpdateDownloadedRef.current = false
            setUpdate(rendererUpdateVersionRef.current !== null)
            if (toastReference.current) {
                toast.update(toastReference.current, {
                    kind: 'error',
                    title: t('common.errorTitle'),
                    msg: message,
                    sticky: false,
                })
            } else {
                toast.custom('error', t('common.errorTitle'), message)
            }
            toastReference.current = null
        }

        const onDownloadFinished = () => {
            manualUpdateCheckPendingRef.current = false
            if (toastReference.current) {
                toast.update(toastReference.current, {
                    kind: 'success',
                    title: t('common.successTitle'),
                    msg: t('updates.downloaded'),
                    sticky: false,
                    duration: 5000,
                })
            }
            toastReference.current = null
            clientUpdateDownloadedRef.current = true
            setUpdate(true)
        }

        const handleUpdateAvailable = async (payload: DesktopUpdateAvailablePayload) => {
            if (payload.kind === 'renderer' && payload.version === PULSESYNC_RENDERER_BUILD_NUMBER) {
                rendererUpdateVersionRef.current = null
                setUpdate(clientUpdateDownloadedRef.current)
                return
            }
            const isManualCheck = manualUpdateCheckPendingRef.current
            manualUpdateCheckPendingRef.current = false

            if (isManualCheck && toastReference.current) {
                toast.update(toastReference.current, {
                    kind: 'info',
                    title: t('modals.appUpdate.title'),
                    msg: t('modals.appUpdate.description'),
                    sticky: false,
                    duration: 5000,
                })
            }

            if (payload.kind === 'renderer') {
                rendererUpdateVersionRef.current = payload.version
                if (!isManualCheck) toast.dismiss(CLIENT_UPDATE_TOAST_ID)
                toastReference.current = null
                setUpdate(true)
                return
            }
            const nextStatus = await desktopApi.updates.getStatus()
            clientUpdateDownloadedRef.current = nextStatus === 'DOWNLOADED'
            setUpdate(clientUpdateDownloadedRef.current || rendererUpdateVersionRef.current !== null)
        }

        const unsubscribers = [
            desktopApi.mods.onUpdateCheckRequested(payload => handleModUpdateCheck(payload as { manual?: boolean })),
            desktopApi.mods.onUpdateDownloadStarted(handleModUpdateStarted),
            desktopApi.mods.onUpdateReady(handleModUpdateReady),
            desktopApi.mods.onInstallStarted(handleModUpdateStarted),
            desktopApi.mods.onDownloadSuccess(handleModUpdateFinished),
            desktopApi.mods.onDownloadFailure(handleModUpdateFinished),
            desktopApi.music.onClientReady(handleClientReady),
            desktopApi.auth.onPremiumTokenRequested(premiumUserCheck),
            desktopApi.updates.onCheck(handleCheckUpdate),
            desktopApi.updates.onDownloadProgress(onDownloadProgress),
            desktopApi.updates.onDownloadFailed(onDownloadFailed),
            desktopApi.updates.onDownloadFinished(onDownloadFinished),
            desktopApi.updates.onAvailable(handleUpdateAvailable),
        ]

        return () => {
            unsubscribers.forEach(unsubscribe => unsubscribe())
        }
    }, [appRef, fetchModInfo, setIsModUpdating, setPreparedModUpdate, setUpdate, t, toastReference])
}
