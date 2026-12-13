import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef } from 'react'

import config from '@common/appConfig'
import { fetchSettings } from '@entities/settings/api/settings'
import { desktopApi } from '@shared/desktop/desktopApi'

import type Addon from '@entities/addon/model/addon.interface'
import type SettingsInterface from '@entities/settings/model/settings.interface'
import type { WidgetStatus } from '@entities/user/model/context/types'

type Params = {
    appRef: MutableRefObject<SettingsInterface>
    fetchModInfo: (app: SettingsInterface, options?: { useHydratedMod?: boolean }) => Promise<void>
    setAddons: Dispatch<SetStateAction<Addon[]>>
    setApp: Dispatch<SetStateAction<SettingsInterface>>
    setLocalSettingsReady: Dispatch<SetStateAction<boolean>>
    setMusicInstalled: Dispatch<SetStateAction<boolean | null>>
    setMusicVersion: Dispatch<SetStateAction<string | null>>
    setWidgetStatus: Dispatch<SetStateAction<WidgetStatus>>
    userId: string
}

export function useAppInitialization({
    appRef,
    fetchModInfo,
    setAddons,
    setApp,
    setLocalSettingsReady,
    setMusicInstalled,
    setMusicVersion,
    setWidgetStatus,
    userId,
}: Params) {
    const initializationStartedRef = useRef(false)
    const detectedMusicVersionRef = useRef<string | null>(null)
    const userIdRef = useRef(userId)

    useEffect(() => {
        userIdRef.current = userId
        if (userId === '-1') {
            setMusicVersion(config.AUTONOMOUS_MUSIC_VERSION)
            return
        }

        setMusicVersion(detectedMusicVersionRef.current)
    }, [setMusicVersion, userId])

    useEffect(() => {
        if (initializationStartedRef.current) return
        initializationStartedRef.current = true

        desktopApi.updates.start()
        desktopApi.lifecycle.ready()

        void fetchSettings(setApp)
            .then(hydratedApp => {
                appRef.current = hydratedApp
                setLocalSettingsReady(true)
                void fetchModInfo(hydratedApp, { useHydratedMod: true })
            })
            .catch(error => console.error('Failed to load local settings:', error))

        void desktopApi.addons
            .list()
            .then(addons => setAddons(Array.isArray(addons) ? addons : []))
            .catch(error => console.error('Failed to list installed addons:', error))

        void desktopApi.widgets
            .getObsStatus()
            .then(setWidgetStatus)
            .catch(error => {
                console.error('Failed to check widget installation:', error)
                setWidgetStatus('missing')
            })
    }, [appRef, fetchModInfo, setAddons, setApp, setLocalSettingsReady, setWidgetStatus])

    useEffect(() => {
        let disposed = false
        let checking = false
        let installed = false

        const refreshMusic = async () => {
            if (checking || installed) return
            checking = true
            try {
                const status = await desktopApi.music.getStatus()
                if (disposed) return
                if (!status) {
                    setMusicInstalled(false)
                    return
                }

                const version = await desktopApi.music.getVersion()
                if (disposed) return

                installed = true
                window.clearInterval(interval)
                detectedMusicVersionRef.current = version || null
                setMusicInstalled(true)
                if (userIdRef.current !== '-1') setMusicVersion(detectedMusicVersionRef.current)
            } catch (error) {
                console.error('Failed to check Yandex Music installation:', error)
            } finally {
                checking = false
            }
        }

        const interval = window.setInterval(refreshMusic, 3000)
        void refreshMusic()
        window.addEventListener('focus', refreshMusic)
        return () => {
            disposed = true
            window.clearInterval(interval)
            window.removeEventListener('focus', refreshMusic)
        }
    }, [setMusicInstalled, setMusicVersion])

    useEffect(() => {
        const modCheckId = setInterval(
            () => {
                void fetchModInfo(appRef.current)
            },
            10 * 60 * 1000,
        )

        return () => {
            clearInterval(modCheckId)
        }
    }, [appRef, fetchModInfo])
}
