import trackInitials from '@common/player/trackInitials'

import type { Track } from '@common/player/track.types'
import type { Socket } from 'socket.io'

export type PlayerSnapshot = Partial<Track> & { track?: Partial<Track> }

export function createTrackSources(publish: (data: PlayerSnapshot) => void) {
    const snapshots = new Map<Socket, PlayerSnapshot>()
    let active: Socket | undefined
    const getTrackData = () => (active && snapshots.get(active)) || trackInitials

    function remove(socket: Socket) {
        if (!snapshots.delete(socket) || active !== socket) return
        active = Array.from(snapshots.keys()).at(-1)
        publish(active ? getTrackData() : { type: 'refresh' })
    }

    function update(socket: Socket, payload: PlayerSnapshot) {
        if (!socket.connected || !payload || typeof payload !== 'object') return
        if (payload.type === 'refresh') return remove(socket)
        snapshots.delete(socket)
        snapshots.set(socket, payload)
        active = socket
        publish(payload)
    }

    return { getTrackData, update, remove }
}
