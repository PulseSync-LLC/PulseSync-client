import { LISTENING_MOD } from '@common/listening/types'
import { listeningSource, listeningSuggestedTrack, listeningUuid, record } from '@common/listening/validation'

import { listeningUgcLink } from './ugcLink'

import type {
    ListeningUgcLink,
    ModListeningFrame,
    ModListeningRoomResult,
    ModListeningSource,
    ModTrackSuggestion,
    SuggestedTrack,
} from '@common/listening/types'
import type { Socket } from 'socket.io'

export class ListeningModTransport {
    private readonly sockets = new Map<Socket, { confirmsTargets: boolean; trackSuggestions: boolean; ugcLinks: boolean }>()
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
    acceptsSource = (_source: ModListeningSource) => true
    onUgcLink = async (_message: ListeningUgcLink, _current: () => boolean): Promise<{ ok: boolean; error?: string }> => ({
        ok: false,
        error: 'UNAVAILABLE',
    })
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
    get ugcLinks(): boolean {
        return (
            this.selected?.connected === true &&
            this.selected.data.modIntegrityVerified === true &&
            this.sockets.get(this.selected)?.ugcLinks === true
        )
    }

    register(socket: Socket): void {
        if (socket.data.modIntegrityVerified !== true) return
        const select = () => {
            const clients = [...this.sockets.keys()].filter(candidate => candidate.connected)
            const next = clients.length === 1 ? clients[0] : undefined
            if (this.selected !== next) {
                if (this.ugcLinks) this.disable()
                this.selected = next
                this.source = undefined
                this.onChange()
            }
        }
        socket.on(LISTENING_MOD.hello, (value: unknown) => {
            const hello = record(value)
            if (hello.protocolVersion !== 1) return
            const selected = this.selected
            const links = this.ugcLinks
            this.sockets.set(socket, {
                confirmsTargets: hello.targetConfirmation === true,
                trackSuggestions: hello.trackSuggestions === true,
                ugcLinks: hello.ugcLinks === true,
            })
            select()
            if (selected === this.selected && links !== this.ugcLinks) this.onChange()
        })
        socket.on(LISTENING_MOD.source, (value: unknown) => {
            if (socket !== this.selected) return
            const source = listeningSource(value)
            if (source && this.acceptsSource(source)) this.updateSource(source)
        })
        socket.on(LISTENING_MOD.applied, (value: unknown) => {
            const result = record(value)
            if (socket !== this.selected || typeof result.commandId !== 'string' || typeof result.ok !== 'boolean') return
            const source = listeningSource(result.source)
            if (source && !this.acceptsSource(source)) return
            if (source) this.updateSource(source)
            this.onApplied(result.commandId, result.ok && Boolean(source))
        })
        socket.on(LISTENING_MOD.open, () => {
            if (socket === this.selected) this.onOpen()
        })
        socket.on(LISTENING_MOD.ugcLink, (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge !== 'function') return
            const current = () => socket === this.selected && this.ugcLinks
            if (!current() || !listeningUgcLink(value) || ('metadata' in value && value.metadata !== undefined))
                return acknowledge({ ok: false, error: 'FORBIDDEN' })
            void this.onUgcLink(value, current)
                .then(result => acknowledge(result))
                .catch(() => acknowledge({ ok: false, error: 'UNAVAILABLE' }))
        })
        socket.on(LISTENING_MOD.suggest, (value: unknown, acknowledge: unknown) => {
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
    private updateSource(source: ModListeningSource): void {
        const ageMs = Math.max(0, Date.now() - source.capturedAtMs)
        if (ageMs >= 3000) return
        this.source = { ...source, capturedAtMs: Math.round(performance.now()) - ageMs }
        this.onSource()
    }
    send(frame: ModListeningFrame): void {
        this.selected?.emit(LISTENING_MOD.frame, frame)
    }
    sendSuggestion(suggestion: ModTrackSuggestion): boolean {
        if (!this.trackSuggestions || !this.selected) return false
        this.selected.emit(LISTENING_MOD.suggestion, suggestion)
        return true
    }
    sendUgcLink(message: ListeningUgcLink): boolean {
        if (!this.ugcLinks || !this.selected) return false
        if (message.type === 'link' || message.type === 'offer') {
            const { metadata: _metadata, ...link } = message
            this.selected.emit(LISTENING_MOD.ugcLink, link)
        } else this.selected.emit(LISTENING_MOD.ugcLink, message)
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
