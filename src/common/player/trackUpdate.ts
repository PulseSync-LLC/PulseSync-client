import type { Track } from './track.types'

export type SentTrack = { state: string; position: number | null; sentAt: number }

export function nextTrackUpdate(track: Track, enabled: boolean, previous?: SentTrack, now = Date.now()) {
    const visible = enabled && track.id && track.title && track.sourceType !== 'ynison'
    const status = visible && (track.status === 'playing' || track.status === 'paused') ? track.status : 'refresh'
    const id = status === 'refresh' ? '' : track.id
    const state = JSON.stringify([status, id, status === 'refresh' ? '' : track.realId])
    if (!previous && status === 'refresh') return
    const position = track.progress?.position ?? null
    if (previous?.state === state && (status !== 'playing' || position === previous.position || now - previous.sentAt < 1000)) return

    return {
        payload: status === 'playing' ? track : { id, status },
        sent: { state, position, sentAt: now },
    }
}
