import { useCallback, useContext, useEffect, useRef, useState } from 'react'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { buildStoreAddonMetrics } from '@entities/addon/lib/storeAddonMetrics'
import PlayerContext from '@entities/track/model/player.context'
import trackInitials from '@entities/track/model/track.initials'
import UserContext from '@entities/user/model/context'
import OutgoingGatewayEvents from '@shared/api/socket/enums/outgoingGatewayEvents'
import { desktopApi } from '@shared/desktop/desktopApi'
import { areTracksEqual, normalizeTrack } from '@shared/lib/utils'

import type { PlayerProps } from '@app/AppShell.types'
import type { Track } from '@entities/track/model/track.interface'

export default function PlayerProvider({ children }: PlayerProps) {
    const { user, socketConnected, emitGateway, addons } = useContext(UserContext)
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const [track, setTrack] = useState<Track>(trackInitials)
    const [playbackStatus, setPlaybackStatus] = useState(trackInitials.status)
    const lastSentTrack = useRef({ title: null as string | null, status: null as string | null, progressPlayed: null as number | null })
    const lastSentAddonMetrics = useRef('')
    const lastSendAt = useRef(0)
    const trackInfoRequestedForUserRef = useRef<string | null>(null)
    const backgroundOwned = !!desktopApi.background
    const statusOnly = backgroundOwned && typeof desktopApi.music.onPlaybackStatus === 'function'
    const trackSendingEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientTrackSending, false)
    const metricsSendingEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientMetricsSending, false)

    const handleSendTrackPlayedEnough = useCallback(
        (data: any) => {
            if (!data) return
            if (backgroundOwned || !trackSendingEnabled) return
            if (socketConnected) {
                emitGateway(OutgoingGatewayEvents.TRACK_PLAYED_ENOUGH, { track: { id: data.realId } })
            }
        },
        [backgroundOwned, socketConnected, emitGateway, trackSendingEnabled],
    )

    const handleTrackInfo = useCallback((data: any) => {
        setTrack(prev => {
            const next = normalizeTrack(prev, data)
            if (areTracksEqual(prev, next)) return prev
            return next
        })
    }, [])

    useEffect(() => {
        if (user.id !== '-1' && statusOnly) return desktopApi.music.onPlaybackStatus?.(setPlaybackStatus)
    }, [user.id, statusOnly])

    useEffect(() => {
        if (user.id === '-1' || statusOnly) return
        const unsubscribeTrackPlayedEnough = desktopApi.music.onTrackPlayedEnough(handleSendTrackPlayedEnough)
        const unsubscribeTrackInfo = desktopApi.music.onTrackInfo(handleTrackInfo)

        return () => {
            unsubscribeTrackPlayedEnough()
            unsubscribeTrackInfo()
        }
    }, [user.id, statusOnly, handleSendTrackPlayedEnough, handleTrackInfo])

    useEffect(() => {
        if (user.id === '-1') {
            trackInfoRequestedForUserRef.current = null
            setPlaybackStatus(trackInitials.status)
            setTrack(trackInitials)
        } else if (trackInfoRequestedForUserRef.current !== user.id) {
            trackInfoRequestedForUserRef.current = user.id
            desktopApi.music.requestTrackInfo()
        }
    }, [user.id])

    useEffect(() => {
        if (backgroundOwned || !socketConnected || !trackSendingEnabled) return
        const title = track.title
        const status = track.status ?? ''
        const sourceType = track.sourceType
        const progressPlayed = track.progress?.position ?? null
        if (!title || sourceType === 'ynison' || !['playing', 'paused'].includes(status)) return

        const now = Date.now()
        if (now - lastSendAt.current < 1000) return

        const last = lastSentTrack.current
        if (last.title === title && last.status === status && last.progressPlayed === progressPlayed) return

        emitGateway(OutgoingGatewayEvents.SEND_TRACK, track)

        lastSentTrack.current = { title, status, progressPlayed }
        lastSendAt.current = now
    }, [backgroundOwned, socketConnected, track, emitGateway, trackSendingEnabled])

    useEffect(() => {
        if (backgroundOwned || !socketConnected || !metricsSendingEnabled) return
        let active = true
        void (async () => {
            const snapshot = await desktopApi.settings.getSnapshot()
            if (!active) return

            const enabledTheme = String(snapshot.addons.theme || 'Default')
            const enabledScripts = Array.isArray(snapshot.addons.scripts) ? (snapshot.addons.scripts as string[]) : []
            const metrics = buildStoreAddonMetrics(addons, enabledTheme, enabledScripts)
            const serializedMetrics = JSON.stringify(metrics)

            if (lastSentAddonMetrics.current === serializedMetrics) {
                return
            }

            console.log('[AddonMetrics] send on socket connect/update', metrics)
            emitGateway(OutgoingGatewayEvents.SEND_METRICS, { addons: metrics })
            lastSentAddonMetrics.current = serializedMetrics
        })()

        return () => {
            active = false
        }
    }, [addons, backgroundOwned, emitGateway, metricsSendingEnabled, socketConnected])

    return <PlayerContext.Provider value={statusOnly ? playbackStatus : track.status}>{children}</PlayerContext.Provider>
}
