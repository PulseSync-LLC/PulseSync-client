import { hostIsLoading } from '@common/listening/playback'

import type { ListeningConnection } from './connection'
import type { ListeningRoom, ModListeningFrame } from '@common/listening/types'

export const PLAYBACK_MAX_AGE_MS = 10000
const RECONNECT_GRACE_MS = 60000

export function hasOnlinePeer(room: ListeningRoom, userId: string | null): boolean {
    return room.participants.some(participant => participant.userId !== userId && participant.connection === 'online')
}

export function projectListeningFrame(
    connection: Pick<ListeningConnection, 'room' | 'clock' | 'userId' | 'connected' | 'roomNeedsRefresh'>,
    available: boolean,
    disconnectedAt: number,
    command: ModListeningFrame['command'],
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
    return {
        protocolVersion: 1,
        enabled: active,
        canLeave: Boolean(room),
        roomPanel: Boolean(room),
        role: active ? role : null,
        roomId: room?.roomId ?? null,
        epoch: room?.epoch ?? 0,
        revision: room?.revision ?? 0,
        validForMs: 3000,
        target: role === 'listener' ? target : null,
        command: role === 'host' && connection.connected && !connection.roomNeedsRefresh ? command : null,
        queue: room?.queue.items ?? [],
        repeatMode: room?.queue.repeatMode ?? 'none',
        shuffle: room?.queue.shuffle ?? false,
    }
}
