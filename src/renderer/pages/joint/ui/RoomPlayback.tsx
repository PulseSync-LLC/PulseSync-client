import { useEffect, useState } from 'react'

import { LuAudioLines } from 'react-icons/lu'
import { MdMusicNote, MdPauseCircleOutline, MdSync } from 'react-icons/md'

import { listeningUgcStreamId, record } from '@common/listening/validation'
import { normalizeTrack } from '@common/player/track'
import trackInitials from '@entities/track/model/track.initials'
import { desktopApi } from '@shared/desktop/desktopApi'
import TooltipButton from '@shared/ui/tooltip_button'

import TrackProgress from './TrackProgress'

import * as styles from '../joint.module.scss'

import type { ListeningActual, ListeningView } from '@common/listening/types'

interface Props {
    trackId: string
    ugcMetadata?: ListeningView['ugcMetadata']
    status: ListeningActual['status']
    label: string
    actual: ListeningActual
    ageMs: number
}

const icons = { playing: LuAudioLines, paused: MdPauseCircleOutline, buffering: MdSync }

function coverUrl(uri: unknown) {
    if (typeof uri !== 'string') return ''
    const cover = uri
        .trim()
        .replace(/^(?:https?:)?\/\//i, '')
        .replace(/%%|%25%25/, '200x200')
    return /^(?:avatars\.(?:mds\.yandex\.net|yandex\.net|yandex\.ru)|music-avatars\.music\.yandex\.net)\//i.test(cover) ? `https://${cover}` : ''
}

function trackDetails(payload: unknown) {
    const track = normalizeTrack(trackInitials, payload)
    if (!track.id && !track.realId) return null
    const artists = track.artists
        .map(artist => artist.name)
        .filter(name => typeof name === 'string' && name.trim())
        .join(', ')
    const album = track.albums[0]
    const covers = [...new Set([track.coverUri, album?.coverUri, track.ogImage, album?.ogImage].map(coverUrl).filter(Boolean))]
    return {
        id: String(track.id).split(':')[0],
        realId: String(track.realId).split(':')[0],
        title: typeof track.title === 'string' ? track.title.trim() : '',
        artists,
        covers,
    }
}

function useRoomTrack(trackId: string | null) {
    const [track, setTrack] = useState<ReturnType<typeof trackDetails>>(null)
    const catalog = trackId !== null
    useEffect(() => {
        if (!catalog) return
        const unsubscribe = desktopApi.music.onTrackInfo(payload => {
            const data = record(payload)
            if (!data.track && data.type !== 'refresh') return
            const next = trackDetails(data)
            if (!next && data.type !== 'refresh') return
            setTrack(prev => {
                if (!prev || !next || (prev.id || prev.realId) !== (next.id || next.realId)) return next
                // Progress-only player updates can omit artwork and other metadata.
                const covers = next.covers.length ? next.covers : prev.covers
                const title = next.title || prev.title
                const artists = next.artists || prev.artists
                const realId = next.realId || prev.realId
                if (
                    title === prev.title &&
                    artists === prev.artists &&
                    realId === prev.realId &&
                    covers.length === prev.covers.length &&
                    covers.every((url, i) => url === prev.covers[i])
                )
                    return prev
                return { ...next, title, artists, realId, covers }
            })
        })
        desktopApi.music.requestTrackInfo()
        return unsubscribe
    }, [catalog])
    // The local player may still be on another song while the room synchronizes.
    return track?.id === trackId || track?.realId === trackId ? track : null
}

function formatTime(ms: number) {
    const seconds = Math.floor(ms / 1000)
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function Cover({ sources }: { sources?: string[] }) {
    const [index, setIndex] = useState(0)
    const src = sources?.[index]
    return src ? (
        <img
            key={src}
            className={styles.cover}
            src={src}
            alt=""
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={event => {
                event.currentTarget.dataset.loaded = 'true'
            }}
            onError={() => setIndex(index + 1)}
        />
    ) : (
        <span className={styles.cover} aria-hidden="true">
            <MdMusicNote size={32} />
        </span>
    )
}

export default function RoomPlayback({ trackId, ugcMetadata, status, label, actual, ageMs }: Props) {
    const streamId = listeningUgcStreamId(trackId)
    const catalog = useRoomTrack(streamId ? null : trackId)
    const metadata = streamId && ugcMetadata?.streamId === streamId ? ugcMetadata : undefined
    const cover = coverUrl(metadata?.coverUri)
    const covers = cover ? [cover] : catalog?.covers
    const title = metadata?.title ?? catalog?.title
    const artists = metadata?.artists ?? catalog?.artists
    const description = [title, artists, label].filter(Boolean).join(' · ')
    const Icon = icons[status]
    const elapsed = actual.status === 'playing' ? ageMs * actual.playbackRate : 0
    const duration = actual.durationMs
    const position = Math.min(duration ?? Infinity, actual.positionMs + elapsed)
    const time = duration ? `${formatTime(position)} / ${formatTime(duration)}` : formatTime(position)
    return (
        <>
            <div key={actual.itemId} className={styles.nowPlaying} role="status" aria-label={description} data-playing={status === 'playing'}>
                <Cover key={covers?.join('|')} sources={covers} />
                <Icon size={26} aria-hidden="true" />
                <TooltipButton
                    key={streamId || catalog?.id || catalog?.realId}
                    as="span"
                    side="bottom"
                    className={styles.trackText}
                    tooltipText={description}
                >
                    <strong>{title || label}</strong>
                    {artists && <span>{artists}</span>}
                </TooltipButton>
            </div>
            <span className={styles.trackTime}>{time}</span>
            {duration && (
                <TrackProgress
                    key={`progress:${actual.itemId}`}
                    position={position}
                    ageMs={ageMs}
                    duration={duration}
                    rate={status === 'playing' ? actual.playbackRate : 0}
                    label={label}
                    time={time}
                />
            )}
        </>
    )
}
