import { randomUUID } from 'node:crypto'

import { io } from 'socket.io-client'

import { PLAYBACK_MAX_AGE_MS } from '@common/listening/playback'
import { listeningParticipant, listeningRoom, listeningUgcStreamId, listeningUuid, record } from '@common/listening/validation'

import { getPulseSyncUserAgent } from '../mod/network/userAgent'
import { listeningLogCode, logListening } from './log'
import { type ListeningRequestMetrics, ListeningRequestQueue } from './requestQueue'
import { ServerClock } from './serverClock'

import type { ListeningRoom } from '@common/listening/types'
import type { Socket } from 'socket.io-client'

export interface ListeningTicket {
    ticket: string
    expiresAt: number
    renewAtMonotonicMs: number
}
export class ListeningConnection {
    private cancelConnect?: () => void
    private socket?: Socket
    private requests?: ListeningRequestQueue
    private readonly requestMetrics: ListeningRequestMetrics = { unsentRequests: 0, ackTimeouts: 0, ackDisconnects: 0, requestFailures: {} }
    private timer?: NodeJS.Timeout
    private clockTimer?: NodeJS.Timeout
    private generation = 0
    private clockWork: number | null = null
    private missedClockPings = 0
    private readonly serverClock = new ServerClock()
    private snapshotAt = 0
    private refreshGeneration: number | null = null
    private staleRefreshAt = -Infinity
    private presenceRevisionBase?: number
    roomNeedsRefresh = false
    room: ListeningRoom | null = null
    resumableRoomId: string | null = null
    userId: string | null = null
    queueModes = false
    queuePlayback = false
    playbackRecovery = false
    participantRtt = false
    moderation = false
    trackSuggestions = false
    ugcLinks = false
    friendRooms = false
    memberFriendInvites = false
    friendRoomApprovals = false
    ownerSuccession = false
    multiParticipantSuccession = false
    roomOwnershipTransfer = false
    get diagnostics() {
        return {
            rttMs: this.serverClock.rttMs,
            clockUncertaintyMs: this.clock?.uncertaintyMs ?? null,
            snapshotAgeMs: this.room && this.snapshotAt ? Math.round(performance.now() - this.snapshotAt) : null,
            ...this.requestMetrics,
        }
    }
    get connected(): boolean {
        return this.socket?.connected === true
    }
    get clock(): { nowMs: number; uncertaintyMs: number } | null {
        return this.serverClock.read()
    }
    constructor(
        private readonly ticket: () => Promise<ListeningTicket>,
        private readonly changed: () => void,
        private readonly lost: (reason: string) => void,
        private readonly command: (value: unknown) => void,
        private readonly suggestedTrack: (value: unknown) => boolean,
        private readonly ugcLink: (value: unknown) => boolean,
    ) {}

    async connect(serverUrl: string, socketPath = '/ws'): Promise<void> {
        this.close()
        const generation = this.generation
        const ticket = await this.ticket()
        if (generation !== this.generation) throw new Error('CANCELLED')
        const socket = io(serverUrl, {
            path: socketPath,
            transports: ['websocket'],
            reconnection: false,
            autoConnect: false,
            timeout: 5000,
            auth: { protocolVersion: 1, ticket: ticket.ticket },
            extraHeaders: { 'User-Agent': getPulseSyncUserAgent() },
            transportOptions: { websocket: { maxPayload: 65536 } },
        })
        this.socket = socket
        socket.on('room:state', value => this.accept(value))
        socket.on('room:playback', value => {
            const delta = record(value),
                room = this.room
            if (room && delta.roomId === room.roomId && typeof delta.revision === 'number' && delta.revision <= room.revision) return
            if (
                !room ||
                delta.roomId !== room.roomId ||
                delta.epoch !== room.epoch ||
                delta.queueRevision !== room.queueRevision ||
                delta.revision !== room.revision + 1
            )
                return this.refresh(true)
            this.accept({ ...room, playback: delta.playback, revision: delta.revision, serverNowMs: delta.serverNowMs }, false, 'delta')
        })
        socket.on('room:participant', value => {
            const delta = record(value),
                room = this.room
            if (room && delta.roomId === room.roomId && typeof delta.revision === 'number' && delta.revision <= room.revision) return
            if (!room || delta.roomId !== room.roomId || delta.revision !== room.revision + 1 || !listeningParticipant(delta.participant))
                return this.refresh(true)
            const participant = delta.participant
            const previous = room.participants.find(entry => entry.userId === participant.userId)
            if (!previous) return this.refresh(true)
            const presenceOnly =
                previous.role === participant.role &&
                previous.connection === participant.connection &&
                (previous.following !== participant.following || previous.reason !== participant.reason || previous.rttMs !== participant.rttMs)
            this.accept(
                {
                    ...room,
                    revision: delta.revision,
                    participants: room.participants.map(entry => (entry.userId === participant.userId ? participant : entry)),
                },
                false,
                presenceOnly ? 'presence' : 'delta',
            )
        })
        socket.on('room:command', value => this.command(value))
        socket.on('room:track:suggestion', (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge === 'function') acknowledge(this.socket === socket && this.suggestedTrack(value))
        })
        socket.on('room:ugc:link', (value: unknown, acknowledge: unknown) => {
            if (typeof acknowledge === 'function') acknowledge(this.socket === socket && this.ugcLink(value))
        })
        socket.on('room:closed', value => {
            const closed = record(value)
            if (closed.roomId !== this.room?.roomId) return
            const reason = closed.reason
            logListening('room:closed', {
                roomId: this.room?.roomId,
                reason:
                    typeof reason === 'string' && ['owner_closed', 'owner_left', 'empty_expired', 'access_revoked'].includes(reason)
                        ? reason
                        : 'unknown',
            })
            this.room = null
            this.resumableRoomId = null
            this.lost('ROOM_ENDED')
        })
        socket.on('room:removed', value => {
            const removed = record(value)
            const room = this.room
            if (!room || removed.roomId !== room.roomId || !Number.isSafeInteger(removed.revision) || Number(removed.revision) <= room.revision)
                return
            logListening('room:removed', { roomId: room.roomId, revision: Number(removed.revision) })
            this.room = null
            this.resumableRoomId = null
            this.lost('ROOM_REMOVED')
        })
        socket.on('session:expired', value => {
            const code = record(value).code
            logListening('session:expired', { roomId: this.room?.roomId ?? this.resumableRoomId, code: listeningLogCode(code) })
            if (code === 'AUTH_INVALID') {
                this.close()
                this.room = null
                this.userId = null
                this.lost('ACCESS_REVOKED')
            } else socket.disconnect()
        })
        socket.on('disconnect', reason => {
            if (this.socket === socket) {
                logListening('socket_disconnected', {
                    roomId: this.room?.roomId ?? this.resumableRoomId,
                    reason,
                    rttMs: this.serverClock.rttMs,
                    ackTimeouts: this.requestMetrics.ackTimeouts,
                    ackDisconnects: this.requestMetrics.ackDisconnects,
                })
            }
            clearTimeout(this.timer)
            clearInterval(this.clockTimer)
            this.serverClock.reset()
            socket.sendBuffer = []
            if (this.socket === socket) this.lost(reason === 'ping timeout' ? 'HEARTBEAT_TIMEOUT' : 'CONNECTION_LOST')
        })
        try {
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('CONNECTION_FAILED')), 6000)
                this.cancelConnect = () => {
                    clearTimeout(timer)
                    reject(new Error('CANCELLED'))
                }
                const ready = (value: unknown) => {
                    const session = record(value)
                    clearTimeout(timer)
                    this.cancelConnect = undefined
                    if (
                        generation !== this.generation ||
                        session.protocolVersion !== 1 ||
                        typeof session.userId !== 'string' ||
                        session.userId.length > 128 ||
                        !Array.isArray(session.capabilities) ||
                        !session.capabilities.includes('session:renew') ||
                        (session.roomId !== undefined && session.roomId !== null && !listeningUuid(session.roomId)) ||
                        !session.capabilities.includes('rooms:membership')
                    )
                        return reject(new Error('PROTOCOL_INVALID'))
                    if (this.userId && this.userId !== session.userId) return reject(new Error('AUTH_CHANGED'))
                    this.userId = session.userId
                    this.resumableRoomId = typeof session.roomId === 'string' ? session.roomId : null
                    this.queueModes = session.queueModes === true
                    this.queuePlayback = session.queuePlayback === true
                    this.playbackRecovery = session.playbackRecovery === true
                    this.participantRtt = session.participantRtt === true
                    this.moderation = session.capabilities.includes('rooms:moderation')
                    this.trackSuggestions = session.trackSuggestions === true
                    this.ugcLinks = session.ugcLinks === true
                    this.friendRooms = session.friendRooms === true
                    this.memberFriendInvites = this.friendRooms && session.memberFriendInvites === true
                    this.friendRoomApprovals = this.friendRooms && session.friendRoomApprovals === true
                    this.ownerSuccession = session.ownerSuccession === true
                    this.multiParticipantSuccession = session.multiParticipantSuccession === true
                    this.roomOwnershipTransfer = session.roomOwnershipTransfer === true
                    logListening('session:ready', { roomId: this.room?.roomId ?? this.resumableRoomId })
                    this.scheduleRenew(ticket.renewAtMonotonicMs, generation)
                    resolve()
                }
                socket.once('session:ready', ready)
                socket.once('connect_error', (error: Error & { data?: { code?: string } }) => {
                    clearTimeout(timer)
                    reject(new Error(error.data?.code && /^[A-Z_]{1,40}$/u.test(error.data.code) ? error.data.code : 'CONNECTION_FAILED'))
                })
                socket.once('disconnect', () => {
                    clearTimeout(timer)
                    reject(new Error('CONNECTION_LOST'))
                })
                socket.connect()
            })
            if (generation !== this.generation) throw new Error('CANCELLED')
            this.requests = new ListeningRequestQueue(socket, this.requestMetrics)
            await this.calibrate()
            if (generation !== this.generation || !socket.connected) throw new Error('CANCELLED')
            this.clockTimer = setInterval(() => void this.calibrate(), 2500)
            this.clockTimer.unref()
        } catch (error) {
            if (generation === this.generation) this.close()
            throw error
        }
    }

    async request(event: string, payload: unknown, retry = false): Promise<unknown> {
        const build = typeof payload === 'function' ? () => payload() : () => payload
        return this.sendRequest(event, build, retry, false)
    }

    async requestLatest(event: string, payload: () => unknown): Promise<unknown> {
        return this.sendRequest(event, payload, false, true)
    }

    private async sendRequest(event: string, payload: () => unknown, retry: boolean, latest: boolean): Promise<unknown> {
        const requests = this.requests
        if (!requests || !this.connected) throw new Error('NOT_CONNECTED')
        const ack = event === 'clock:ping' ? await requests.ping(payload()) : await requests.request(event, payload, retry, latest)
        if (requests !== this.requests) throw new Error('CANCELLED')
        const result = record(ack)
        if (result.ok !== true) {
            const code = record(result.error).code
            const retryAfterMs = record(result.error).retryAfterMs
            throw Object.assign(new Error(typeof code === 'string' && /^[A-Z_]{1,40}$/u.test(code) ? code : 'PROTOCOL_INVALID'), {
                retryAfterMs: Number.isSafeInteger(retryAfterMs) ? Math.max(0, Math.min(30000, Number(retryAfterMs))) : 0,
            })
        }
        return result.data
    }

    playbackCommandRevision(requested: ListeningRoom): number {
        const current = this.room
        if (
            !current ||
            current.roomId !== requested.roomId ||
            current.epoch !== requested.epoch ||
            this.roomNeedsRefresh ||
            (current.revision !== requested.revision &&
                (this.presenceRevisionBase === undefined || requested.revision < this.presenceRevisionBase || requested.revision > current.revision))
        )
            throw new Error('REVISION_CONFLICT')
        return current.revision
    }

    accept(value: unknown, replace = false, delta?: 'delta' | 'presence'): void {
        if (!replace && !this.room) return
        try {
            const room = listeningRoom(value)
            if (!replace && this.room && (room.roomId !== this.room.roomId || room.revision < this.room.revision)) return
            const previous = this.room
            if (
                previous?.roomId !== room.roomId ||
                previous.status !== room.status ||
                previous.ownerUserId !== room.ownerUserId ||
                previous.controller?.connection !== room.controller?.connection
            ) {
                logListening('room_state_changed', {
                    roomId: room.roomId,
                    revision: room.revision,
                    status: room.status,
                    controllerConnection: room.controller?.connection ?? null,
                    isOwner: room.ownerUserId === this.userId,
                })
            }
            // A status update can race a locally queued player command. Advance its expected
            // revision only across consecutive status deltas that actually changed presence.
            if (delta === 'presence' && this.room) this.presenceRevisionBase ??= this.room.revision
            else if (replace || this.room?.revision !== room.revision) this.presenceRevisionBase = undefined
            this.room = room
            if (!delta) this.roomNeedsRefresh = false
            this.snapshotAt = performance.now()
            this.changed()
        } catch {
            this.close()
            this.lost('PROTOCOL_INVALID')
        }
    }
    refreshIfPlaybackStale(): void {
        const room = this.room
        const clock = this.clock
        const now = performance.now()
        if (!room || now - this.staleRefreshAt < 5000) return
        const waitingForPlayback =
            room.hostUserId !== this.userId &&
            room.status === 'open' &&
            room.controller?.connection === 'online' &&
            (room.playback ? clock && clock.nowMs - room.playback.anchorServerMs >= PLAYBACK_MAX_AGE_MS : room.queue.currentItemId !== null)
        if (!this.roomNeedsRefresh && !waitingForPlayback) return
        this.staleRefreshAt = now
        this.refresh()
    }
    refresh(gap = false): void {
        const roomId = this.room?.roomId
        if (!roomId) return
        const hasUpload = this.ugcLinks && this.room?.queue.items.some(item => listeningUgcStreamId(item.trackId))
        if ((gap || hasUpload) && !this.roomNeedsRefresh) {
            this.roomNeedsRefresh = true
            this.presenceRevisionBase = undefined
            this.changed()
        }
        if (this.refreshGeneration === this.generation || !this.connected) return
        const generation = this.generation
        this.refreshGeneration = generation
        void this.request('room:get', { roomId })
            .then(value => {
                if (generation === this.generation && this.room?.roomId === roomId) this.accept(value)
            })
            .catch(error => {
                if (generation !== this.generation) return
                if (error instanceof Error && ['FORBIDDEN', 'ROOM_NOT_FOUND', 'ROOM_CLOSED'].includes(error.message)) {
                    logListening('room_refresh_failed', { roomId, code: listeningLogCode(error) })
                    this.lost('ROOM_ENDED')
                }
            })
            .finally(() => {
                if (this.refreshGeneration === generation) {
                    this.refreshGeneration = null
                }
            })
    }
    private async calibrate(): Promise<void> {
        if (this.clockWork === this.generation || !this.connected) return
        this.clockWork = this.generation
        const sent = performance.now(),
            generation = this.generation,
            requestId = randomUUID()
        try {
            const sample = record(await this.request('clock:ping', { requestId }))
            const received = performance.now()
            if (
                generation !== this.generation ||
                sample.requestId !== requestId ||
                !Number.isSafeInteger(sample.serverReceiveMs) ||
                !Number.isSafeInteger(sample.serverSendMs)
            )
                return
            this.missedClockPings = 0
            this.serverClock.add(sent, received, Number(sample.serverReceiveMs), Number(sample.serverSendMs))
        } catch (error) {
            if (generation !== this.generation) return
            if (this.room && error instanceof Error && error.message === 'ACK_TIMEOUT') {
                if (++this.missedClockPings >= 2) this.lost('HEARTBEAT_TIMEOUT')
            } else {
                this.missedClockPings = 0
            }
        } finally {
            if (this.clockWork === generation) this.clockWork = null
        }
    }
    private scheduleRenew(renewAtMonotonicMs: number, generation: number): void {
        clearTimeout(this.timer)
        this.timer = setTimeout(
            () => {
                let phase: 'ticket' | 'ack' = 'ticket'
                void this.ticket()
                    .then(async ticket => {
                        if (generation !== this.generation || !this.connected) return
                        phase = 'ack'
                        await this.request('session:renew', { ticket: ticket.ticket })
                        if (generation === this.generation) {
                            logListening('session_renewed', { roomId: this.room?.roomId ?? this.resumableRoomId })
                            this.scheduleRenew(ticket.renewAtMonotonicMs, generation)
                        }
                    })
                    .catch(error => {
                        if (generation === this.generation) {
                            logListening('session_renew_failed', {
                                roomId: this.room?.roomId ?? this.resumableRoomId,
                                phase,
                                code: listeningLogCode(error),
                            })
                            this.close()
                            this.lost('ACCESS_UNAVAILABLE')
                        }
                    })
            },
            Math.max(1000, renewAtMonotonicMs - performance.now()),
        )
        this.timer.unref()
    }
    close(): void {
        this.generation++
        this.cancelConnect?.()
        this.cancelConnect = undefined
        clearTimeout(this.timer)
        clearInterval(this.clockTimer)
        this.requests?.close()
        this.requests = undefined
        this.serverClock.reset()
        this.missedClockPings = 0
        this.roomNeedsRefresh = false
        this.staleRefreshAt = -Infinity
        this.presenceRevisionBase = undefined
        this.queueModes = false
        this.queuePlayback = false
        this.playbackRecovery = false
        this.participantRtt = false
        this.moderation = false
        this.trackSuggestions = false
        this.ugcLinks = false
        this.friendRooms = false
        this.memberFriendInvites = false
        this.friendRoomApprovals = false
        this.ownerSuccession = false
        this.multiParticipantSuccession = false
        this.roomOwnershipTransfer = false
        this.resumableRoomId = null
        const socket = this.socket
        this.socket = undefined
        if (socket) {
            socket.sendBuffer = []
            socket.removeAllListeners()
            socket.disconnect()
        }
    }
}
