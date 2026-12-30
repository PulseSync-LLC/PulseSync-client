import { hostIsLoading, PLAYBACK_MAX_AGE_MS } from '@common/listening/playback'
import { listeningUgcStreamId } from '@common/listening/validation'

import type { ListeningConnection } from './connection'
import type { ListeningRoom, ModListeningFrame } from '@common/listening/types'

const UPLOAD_PLAYBACK_WINDOW_MS = 8000
const RECONNECT_GRACE_MS = 60000

export function hasOnlinePeer(room: ListeningRoom, userId: string | null): boolean {
    return room.participants.some(participant => participant.userId !== userId && participant.connection === 'online')
}

export function projectUgc(connection: ListeningConnection): ModListeningFrame['ugc'] {
    const { room, userId, clock } = connection
    if (
        !connection.ugcLinks ||
        !connection.connected ||
        connection.roomNeedsRefresh ||
        !clock ||
        !userId ||
        room?.status !== 'open' ||
        !room.hostUserId ||
        room.controller?.connection !== 'online' ||
        room.controller.userId !== room.hostUserId
    )
        return
    const host = room.participants.find(entry => entry.userId === room.hostUserId)
    if (host?.connection !== 'online' || host.role !== 'host') return
    const listenerIds = room.participants.filter(entry => entry.role === 'listener' && entry.connection === 'online').map(entry => entry.userId)
    if (userId !== host.userId && !listenerIds.includes(userId)) return
    const { queue, playback } = room
    const item = queue.items[0]
    const age = playback ? clock.nowMs - playback.anchorServerMs : Infinity
    const streamId =
        item &&
        queue.items.length === 1 &&
        item.albumId === null &&
        queue.currentItemId === item.itemId &&
        playback?.actual.itemId === item.itemId &&
        playback.clockUncertaintyMs !== null &&
        age >= -2000 &&
        age < PLAYBACK_MAX_AGE_MS &&
        (userId === host.userId || host.following !== 'unavailable')
            ? listeningUgcStreamId(item.trackId)
            : null
    return { hostUserId: host.userId, listenerIds, streamId }
}

export function projectListeningFrame(
    connection: Pick<ListeningConnection, 'room' | 'clock' | 'userId' | 'connected' | 'roomNeedsRefresh'>,
    available: boolean,
    disconnectedAt: number,
    command: ModListeningFrame['command'],
    ugc?: ModListeningFrame['ugc'],
): ModListeningFrame {
    const room = connection.room,
        clock = connection.clock
    const role = room ? (room.hostUserId === connection.userId ? 'host' : 'listener') : null
    const active = available && (!disconnectedAt || performance.now() - disconnectedAt < RECONNECT_GRACE_MS)
    const hostUnavailable = room?.participants.some(participant => participant.userId === room.hostUserId && participant.following === 'unavailable')
    const playback = room?.playback,
        item = room?.queue.items.find(entry => entry.itemId === playback?.actual.itemId)
    const age = playback && clock ? clock.nowMs - playback.anchorServerMs : Infinity
    const target =
        connection.connected &&
        !connection.roomNeedsRefresh &&
        !hostUnavailable &&
        !hostIsLoading(room) &&
        room?.status === 'open' &&
        room.controller?.connection === 'online' &&
        playback &&
        playback.clockUncertaintyMs !== null &&
        item &&
        clock &&
        age >= -2000 &&
        age < PLAYBACK_MAX_AGE_MS
            ? {
                  item,
                  durationMs: playback.actual.durationMs,
                  status: playback.actual.status,
                  playbackRate: playback.actual.playbackRate,
                  uncertaintyMs: clock.uncertaintyMs + playback.clockUncertaintyMs,
                  positionMs: Math.round(
                      Math.min(
                          playback.actual.durationMs ?? 86400000,
                          playback.actual.positionMs + (playback.actual.status === 'playing' ? Math.max(0, age) * playback.actual.playbackRate : 0),
                      ),
                  ),
              }
            : null
    const playingUpload =
        active && role === 'listener' && target?.status === 'playing' && ugc?.streamId && target.item.trackId === `ugc-${ugc.streamId}`
    return {
        protocolVersion: 1,
        enabled: active,
        capturedAtMs: Date.now(),
        ugc,
        canLeave: Boolean(room),
        roomPanel: Boolean(room),
        role: active ? role : null,
        roomId: room?.roomId ?? null,
        epoch: room?.epoch ?? 0,
        revision: room?.revision ?? 0,
        validForMs: playingUpload ? Math.min(UPLOAD_PLAYBACK_WINDOW_MS, Math.ceil(PLAYBACK_MAX_AGE_MS - age)) : 3000,
        target: role === 'listener' ? target : null,
        command: role === 'host' && connection.connected && !connection.roomNeedsRefresh ? command : null,
        queue: room?.queue.items ?? [],
        repeatMode: room?.queue.repeatMode ?? 'none',
        shuffle: room?.queue.shuffle ?? false,
    }
}
