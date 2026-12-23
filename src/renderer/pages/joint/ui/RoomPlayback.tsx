import { useEffect, useState } from 'react'

import { LuAudioLines } from 'react-icons/lu'
import { MdMusicNote, MdPauseCircleOutline, MdSync } from 'react-icons/md'

import { record } from '@common/listening/validation'
import { normalizeTrack } from '@common/player/track'
import trackInitials from '@entities/track/model/track.initials'
import { desktopApi } from '@shared/desktop/desktopApi'
import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from '../joint.module.scss'

import type { ListeningActual } from '@common/listening/types'

interface Props {
    trackId: string
    status: ListeningActual['status']
    label: string
    actual: ListeningActual
    ageMs: number
}

const icons = { playing: LuAudioLines, paused: MdPauseCircleOutline, buffering: MdSync }

function trackDetails(payload: unknown) {
    const track = normalizeTrack(trackInitials, payload)
    if (typeof track.title !== 'string' || !track.title.trim()) return null
    const artists = track.artists
        .map(artist => artist.name)
        .filter(name => typeof name === 'string' && name.trim())
        .join(', ')
    const cover = track.coverUri.replace(/^(?:https:)?\/\//i, '').replace('%%', '200x200')
    return {
        id: String(track.id).split(':')[0],
        realId: String(track.realId),
        title: track.title.trim(),
        artists,
        cover: /^avatars\.(?:mds\.yandex\.net|yandex\.net|yandex\.ru)\//i.test(cover) ? `https://${cover}` : '',
    }
}

function useRoomTrack(trackId: string) {
    const [track, setTrack] = useState<ReturnType<typeof trackDetails>>(null)
    useEffect(() => {
        const unsubscribe = desktopApi.music.onTrackInfo(payload => {
            const data = record(payload)
            if (!data.track && data.type !== 'refresh') return
            const next = trackDetails(data)
            setTrack(prev => {
                if (prev?.id !== next?.id || prev?.realId !== next?.realId) return next
                return prev?.title === next?.title && prev?.artists === next?.artists && prev?.cover === next?.cover ? prev : next
            })
        })
        desktopApi.music.requestTrackInfo()
        return unsubscribe
    }, [])
    // The local player may still be on another song while the room synchronizes.
    return track?.id === trackId || track?.realId === trackId ? track : null
}

function formatTime(ms: number) {
    const seconds = Math.floor(ms / 1000)
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function Cover({ src }: { src?: string }) {
    const [failed, setFailed] = useState(false)
    return src && !failed ? (
        <img className={styles.cover} src={src} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    ) : (
        <span className={styles.cover} aria-hidden="true">
            <MdMusicNote size={32} />
        </span>
    )
}

export default function RoomPlayback({ trackId, status, label, actual, ageMs }: Props) {
    const track = useRoomTrack(trackId)
    const Icon = icons[status]
    const elapsed = status === 'playing' ? Math.max(0, ageMs) * actual.playbackRate : 0
    const duration = actual.durationMs
    const position = Math.min(duration ?? Infinity, actual.positionMs + elapsed)
    const time = duration ? `${formatTime(position)} / ${formatTime(duration)}` : formatTime(position)
    return (
        <>
            <div className={styles.nowPlaying} role="status" aria-label={label} data-playing={status === 'playing'}>
                <Cover key={track?.cover} src={track?.cover} />
                <Icon size={26} aria-hidden="true" />
                <TooltipButton
                    as="span"
                    side="bottom"
                    className={styles.trackText}
                    tooltipText={[track?.title, track?.artists, label].filter(Boolean).join(' · ')}
                >
                    <strong>{track?.title || label}</strong>
                    {track?.artists && <span>{track.artists}</span>}
                </TooltipButton>
            </div>
            <span className={styles.trackTime}>{time}</span>
            {duration && <progress className={styles.trackProgress} aria-label={label} aria-valuetext={time} max={duration} value={position} />}
        </>
    )
}
