import { LISTENING_MOD } from '@common/listening/types'
import { listeningSource, listeningUuid, record } from '@common/listening/validation'

import type { ModListeningFrame, ModListeningRoomResult, ModListeningSource } from '@common/listening/types'
import type { Socket } from 'socket.io'

interface SuggestedTrack {
    trackId: string
    albumId: string | null
    title: string
}

interface ModTrackSuggestion {
    roomId: string
    epoch: number
    suggestionId: string
    track: SuggestedTrack
    validForMs: number
}

export function listeningSuggestedTrack(value: unknown): value is SuggestedTrack {
    const track = record(value)
    const trackId = (id: unknown) => typeof id === 'string' && /^\d{1,32}$/u.test(id)
    return (
        trackId(track.trackId) &&
        (track.albumId === null || trackId(track.albumId)) &&
        typeof track.title === 'string' &&
        track.title.length <= 160 &&
        Boolean(track.title.trim()) &&
        !/\p{Cc}/u.test(track.title)
    )
}

export class ListeningModTransport {
    private readonly sockets = new Map<Socket, { confirmsTargets: boolean; trackSuggestions: boolean }>()
    private selected?: Socket
    source?: ModListeningSource
    onChange = () => {}
    onSource = () => {}
    onOpen = () => {}
    onLeave = async (_roomId: string): Promise<{ ok: boolean; error?: string }> => ({ ok: false, error: 'UNAVAILABLE' })
    onRoom = async (_roomId: string): Promise<ModListeningRoomResult> => ({ ok: false, error: 'UNAVAILABLE' })
    onMember = async (_roomId: string, _userId: string, _action: 'transfer' | 'kick'): Promise<{ ok: boolean; error?: string }> => ({
        ok: false,
        error: 'UNAVAILABLE',
    })
    onApplied = (_commandId: string, _ok: boolean) => {}
    onSuggest = async (_roomId: string, _epoch: number, _track: SuggestedTrack): Promise<{ ok: boolean; error?: string }> => ({
        ok: false,
        error: 'UNAVAILABLE',
    })
    get ready(): boolean {
        return this.selected?.connected === true
    }
    get confirmsTargets(): boolean {
        return this.selected !== undefined && this.sockets.get(this.selected)?.confirmsTargets === true
    }
    get trackSuggestions(): boolean {
        return this.ready && this.selected !== undefined && this.sockets.get(this.selected)?.trackSuggestions === true
    }

    register(socket: Socket): void {
        if (socket.data.modIntegrityVerified !== true) return
        const select = () => {
            const clients = [...this.sockets.keys()].filter(candidate => candidate.connected)
            const next = clients.length === 1 ? clients[0] : undefined
            if (this.selected !== next) {
                this.selected = next
                this.source = undefined
                this.onChange()
            }
        }
        socket.on(LISTENING_MOD.hello, (value: unknown) => {
            const hello = record(value)
            if (hello.protocolVersion !== 1) return
            this.sockets.set(socket, { confirmsTargets: hello.targetConfirmation === true, trackSuggestions: hello.trackSuggestions === true })
            select()
        })
        socket.on(LISTENING_MOD.source, (value: unknown) => {
            if (socket !== this.selected) return
            const source = listeningSource(value)
            if (source) {
                this.source = { ...source, capturedAtMs: Math.round(performance.now()) }
                this.onSource()
            }
        })
        socket.on(LISTENING_MOD.applied, (value: unknown) => {
            const result = record(value)
            if (socket !== this.selected || typeof result.commandId !== 'string' || typeof result.ok !== 'boolean') return
            const source = listeningSource(result.source)
            if (source) {
                this.source = { ...source, capturedAtMs: Math.round(performance.now()) }
                this.onSource()
            }
            this.onApplied(result.commandId, result.ok && Boolean(source))
        })
        socket.on(LISTENING_MOD.open, () => {
            if (socket === this.selected) this.onOpen()
        })
        socket.on('LISTENING_TRACK_SUGGEST', (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge !== 'function') return
            const request = record(value)
            if (
                socket !== this.selected ||
                !this.trackSuggestions ||
                !listeningUuid(request.roomId) ||
                typeof request.epoch !== 'number' ||
                !Number.isSafeInteger(request.epoch) ||
                request.epoch < 1 ||
                !listeningSuggestedTrack(request.track)
            )
                return acknowledge({ ok: false, error: 'FORBIDDEN' })
            void this.onSuggest(request.roomId, request.epoch, request.track)
                .then(result => acknowledge(result))
                .catch(() => acknowledge({ ok: false, error: 'UNAVAILABLE' }))
        })
        socket.on(LISTENING_MOD.leave, (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge !== 'function') return
            const roomId = record(value).roomId
            if (socket !== this.selected || !listeningUuid(roomId)) return acknowledge({ ok: false, error: 'FORBIDDEN' })
            void this.onLeave(roomId)
                .then(result => acknowledge(result))
                .catch(() => acknowledge({ ok: false, error: 'UNAVAILABLE' }))
        })
        socket.on(LISTENING_MOD.room, (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge !== 'function') return
            const roomId = record(value).roomId
            if (socket !== this.selected || !listeningUuid(roomId)) return acknowledge({ ok: false, error: 'FORBIDDEN' })
            void this.onRoom(roomId)
                .then(result => acknowledge(result))
                .catch(() => acknowledge({ ok: false, error: 'UNAVAILABLE' }))
        })
        socket.on(LISTENING_MOD.member, (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge !== 'function') return
            const request = record(value)
            if (
                socket !== this.selected ||
                !listeningUuid(request.roomId) ||
                typeof request.userId !== 'string' ||
                !request.userId.trim() ||
                request.userId.trim() !== request.userId ||
                request.userId.length > 128 ||
                (request.action !== 'transfer' && request.action !== 'kick')
            )
                return acknowledge({ ok: false, error: 'FORBIDDEN' })
            void this.onMember(request.roomId, request.userId, request.action as 'transfer' | 'kick')
                .then(result => acknowledge(result))
                .catch(() => acknowledge({ ok: false, error: 'UNAVAILABLE' }))
        })
        socket.once('disconnect', () => {
            this.sockets.delete(socket)
            select()
        })
    }
    send(frame: ModListeningFrame, trackSuggestions: boolean): void {
        this.selected?.emit(LISTENING_MOD.frame, { ...frame, trackSuggestions })
    }
    sendSuggestion(suggestion: ModTrackSuggestion): boolean {
        if (!this.trackSuggestions || !this.selected) return false
        this.selected.emit('LISTENING_TRACK_SUGGESTION', suggestion)
        return true
    }
    disable(): void {
        for (const socket of this.sockets.keys())
            socket.emit(LISTENING_MOD.frame, {
                protocolVersion: 1,
                enabled: false,
                role: null,
                roomId: null,
                epoch: 0,
                revision: 0,
                validForMs: 0,
                target: null,
                command: null,
                queue: [],
            })
    }
}
