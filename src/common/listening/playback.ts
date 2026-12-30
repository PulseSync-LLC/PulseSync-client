import type { ListeningRoom } from './types'

export const PLAYBACK_MAX_AGE_MS = 10000

export function hostIsLoading(room: ListeningRoom | null | undefined): boolean {
    if (room?.status !== 'open' || room.controller?.connection !== 'online') return false
    const host = room.participants.find(participant => participant.userId === room.hostUserId)
    if (host?.following === 'unavailable') return false
    return room.playback?.actual.status === 'buffering' || host?.following === 'buffering'
}
