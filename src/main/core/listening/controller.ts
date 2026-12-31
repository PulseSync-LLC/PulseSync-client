import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

import { hostIsLoading, PLAYBACK_MAX_AGE_MS } from '@common/listening/playback'
import { LISTENING_IPC } from '@common/listening/types'
import {
    listeningAction,
    listeningOperation,
    listeningSuggestedTrack,
    listeningUgcStreamId,
    listeningUuid,
    record,
} from '@common/listening/validation'

import { ensureRendererLoaded } from '../rendererMemory'
import { ListeningConnection } from './connection'
import { FriendRoomRequests } from './friendRoomRequests'
import { HostSource } from './hostSource'
import { listeningLogCode, logListening } from './log'
import { ListeningModTransport } from './modTransport'
import { participantProfiles } from './participantProfiles'
import { hasOnlinePeer, projectListeningFrame, projectUgc } from './projection'
import { performRoomOperation } from './roomOperations'
import { listeningUgcLink, UgcLinkRequests } from './ugcLink'

import type { ListeningAccess } from './access'
import type { FriendRoomApproval } from './friendRoomRequests'
import type {
    ListeningOperation,
    ListeningOperationResult,
    ListeningUgcLink,
    ListeningView,
    ModListeningFrame,
    ModListeningSource,
} from '@common/listening/types'
import type { BrowserWindow } from 'electron'

const disabledView = (): ListeningView => ({
    available: false,
    connection: 'idle',
    userId: null,
    room: null,
    modReady: false,
    error: null,
})
const diagnosticFields = [
    'rttMs',
    'clockUncertaintyMs',
    'snapshotAgeMs',
    'sourceAgeMs',
    'reconnectAttempt',
    'retryInMs',
    'lastDisconnectReason',
    'sourceError',
    'synchronization',
    'unsentRequests',
    'ackTimeouts',
    'ackDisconnects',
    'requestFailures',
    'resumeAckMs',
    'resumeSyncMs',
] as const
export class ListeningController {
    readonly mod = new ListeningModTransport()
    private readonly friendRequests = new FriendRoomRequests()
    private approvalRecovery = 0
    private readonly ugcRequests = new UgcLinkRequests()
    private readonly host = new HostSource(source => this.currentUgcSource(source))
    private readonly connection = new ListeningConnection(
        () => this.ticket(),
        () => {
            const { room, userId } = this.connection
            const approvalId = room && this.friendRequests.waiting ? this.friendRequests.joined(room.roomId, userId) : undefined
            if (room) this.rememberParticipation(room.status !== 'closed')
            const open = !!approvalId && room?.status === 'open'
            if (open) void this.access.markRoomApprovalRead(this.identity, approvalId).catch(() => {})
            this.frame()
            this.publish(open)
        },
        reason => this.disconnected(reason),
        value => this.command(value),
        value => this.receiveSuggestion(value),
        value => this.receiveUgcLink(value),
    )
    private view = disabledView()
    private window?: BrowserWindow
    private enabled = false
    private resume = false
    private generation = 0
    private identity = ''
    private url = ''
    private socketPath = '/ws'
    private tick?: NodeJS.Timeout
    private reconnect?: NodeJS.Timeout
    private configurationDueAt = -Infinity
    private configuring?: Promise<void>
    private connecting?: Promise<void>
    private busy = false
    private reconnectDelay = 1000
    private reconnectAttempt = 0
    private retryAt = 0
    private lastDisconnectReason: string | null = null
    private published?: ListeningView
    private disconnectedAt = 0
    private participantAt = -Infinity
    private participantSeq = 0
    private participantState = ''
    private participantWork: object | null = null
    private participantTokens = 2
    private participantTokenAt = performance.now()
    private pendingCommand: ModListeningFrame['command'] = null
    private commandScope?: { roomId: string; epoch: number; queueRevision: number; revision: number }
    private targetConfirmation?: { key: string; id: string; marker: string | null }
    private resumeSync?: { roomId: string; startedAt: number }
    private resumeAckMs: number | null = null
    private resumeSyncMs: number | null = null
    private shownSuggestion?: { roomId: string; epoch: number; until: number }
    private ugcSourceRole?: 'host' | 'listener'

    constructor(private readonly access: ListeningAccess) {
        this.mod.onChange = () => {
            this.ugcRequests.update()
            this.publish()
            this.frame()
            this.joinApprovedRoom()
        }
        this.mod.acceptsSource = source => this.acceptsSource(source)
        this.mod.onSource = () => {
            if (this.mod.source?.ugc) this.ugcSourceRole = this.connection.room?.hostUserId === this.connection.userId ? 'host' : 'listener'
            if (this.enabled) this.pulse()
        }
        this.mod.onUgcLink = async (message, current) => {
            try {
                const result = await this.connection.request('room:ugc:link', () => {
                    if (!current() || !this.canRouteUgc(message, 'outgoing') || !this.ugcRequests.accept(message)) throw new Error('FORBIDDEN')
                    const metadata = this.mod.source?.ugc?.metadata
                    return (message.type === 'link' || message.type === 'offer') && metadata ? { ...message, metadata } : message
                })
                return record(result).roomId === message.roomId ? { ok: true } : { ok: false, error: 'PROTOCOL_INVALID' }
            } catch (error) {
                return { ok: false, error: error instanceof Error && /^[A-Z_]{1,40}$/u.test(error.message) ? error.message : 'UNAVAILABLE' }
            }
        }
        this.mod.onApplied = (id, ok) => {
            if (id !== this.pendingCommand?.commandId) return
            const trackId = this.pendingCommand.item?.trackId
            const source = this.mod.source
            if (source?.ugc || (trackId && listeningUgcStreamId(trackId))) {
                ok = ok && Boolean(source?.ugc && !source.reason && trackId === source.items[0]?.trackId && this.currentUgcSource(source))
            }
            this.pendingCommand = null
            this.host.commandApplied(id, ok)
            if (!ok) {
                this.view.error = 'PLAYBACK_FAILED'
                const room = this.connection.room
                logListening('playback_command_failed', { roomId: room?.roomId, reason: 'player_rejected' })
                const scope = this.commandScope
                if (room?.controller && this.connection.playbackRecovery) {
                    void this.connection
                        .request(
                            'room:playback:failed',
                            { roomId: room.roomId, controllerId: room.controller.controllerId, epoch: room.epoch, commandId: id },
                            true,
                        )
                        .catch(() => {
                            if (this.commandScope === scope) this.connection.refresh()
                        })
                }
            }
            this.mod.onSource()
            this.publish()
        }
        this.mod.onOpen = () => {
            if (!this.view.available || !this.window || this.window.isDestroyed()) return
            void ensureRendererLoaded('#/joint')
                .then(() => {
                    if (!this.window || this.window.isDestroyed()) return
                    this.window.show()
                    this.window.focus()
                    this.window.webContents.send(LISTENING_IPC.changed, { ...this.snapshot(), open: true })
                })
                .catch(() => {})
        }
        this.mod.onLeave = async roomId => {
            if (!this.enabled || this.connection.room?.roomId !== roomId) return { ok: false, error: 'NOT_IN_ROOM' }
            return this.run({ type: 'leave' })
        }
        this.mod.onRoom = async roomId => {
            const room = this.connection.room
            if (!this.enabled || room?.roomId !== roomId) return { ok: false, error: 'NOT_IN_ROOM' }
            const generation = this.generation
            const profiles = await participantProfiles(room.participants.map(participant => participant.userId))
            const current = this.connection.room
            if (generation !== this.generation || current?.roomId !== roomId) return { ok: false, error: 'NOT_IN_ROOM' }
            const canModerate =
                this.connection.moderation && (current.ownerUserId === this.connection.userId || current.hostUserId === this.connection.userId)
            return {
                ok: true,
                room: {
                    roomId,
                    connected: this.connection.connected && this.view.connection === 'connected',
                    participants: current.participants.map((participant, index) => ({
                        userId: participant.userId,
                        name: profiles.get(participant.userId)?.name ?? `Участник ${index + 1}`,
                        avatarUrl: profiles.get(participant.userId)?.avatarUrl ?? null,
                        role: participant.role,
                        self: participant.userId === this.connection.userId,
                        connection: participant.connection,
                        canTransfer:
                            canModerate &&
                            (participant.userId !== current.hostUserId ||
                                (this.connection.roomOwnershipTransfer &&
                                    current.ownerUserId === this.connection.userId &&
                                    participant.userId !== this.connection.userId)),
                        canKick: canModerate && participant.userId !== this.connection.userId && participant.userId !== current.ownerUserId,
                    })),
                },
            }
        }
        this.mod.onMember = async (roomId, userId, action) => {
            const room = this.connection.room
            if (!this.enabled || room?.roomId !== roomId) return { ok: false, error: 'NOT_IN_ROOM' }
            if (!this.connection.moderation || (room.ownerUserId !== this.connection.userId && room.hostUserId !== this.connection.userId))
                return { ok: false, error: 'FORBIDDEN' }
            const participant = room.participants.find(entry => entry.userId === userId)
            if (!participant) return { ok: false, error: 'FORBIDDEN' }
            if (
                action === 'transfer'
                    ? (userId === room.hostUserId &&
                          (!this.connection.roomOwnershipTransfer ||
                              room.ownerUserId !== this.connection.userId ||
                              userId === this.connection.userId)) ||
                      participant.connection !== 'online'
                    : userId === this.connection.userId || userId === room.ownerUserId
            )
                return { ok: false, error: 'FORBIDDEN' }
            return this.run({ type: action, userId })
        }
        this.mod.onSuggest = async (roomId, epoch, track) => {
            const room = this.connection.room
            if (!this.suggestionsAvailable() || !room || room.roomId !== roomId || room.epoch !== epoch || room.hostUserId === this.connection.userId)
                return { ok: false, error: 'NOT_IN_ROOM' }
            try {
                await this.connection.request('room:track:suggest', { roomId, epoch, track })
                return { ok: true }
            } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : 'UNAVAILABLE' }
            }
        }
    }
    private ugcContext(): ModListeningFrame['ugc'] {
        if (!this.enabled || !this.view.available || this.view.connection !== 'connected' || !this.mod.ugcLinks) return
        if (!this.identity || this.identity !== this.access.sessionId()) return
        return projectUgc(this.connection)
    }
    private acceptsSource(source: ModListeningSource): boolean {
        if (!source.ugc) return true
        const room = this.connection.room
        const ugc = this.ugcContext()
        return Boolean(
            ugc &&
            source.ugc.roomId === room?.roomId &&
            source.ugc.epoch === room.epoch &&
            (ugc.hostUserId === this.connection.userId ? source.ugc.requestId === undefined : source.items[0]?.trackId === `ugc-${ugc.streamId}`),
        )
    }
    private targetConfirmed(source?: ModListeningSource): boolean {
        const target = this.targetConfirmation
        if (!target || source?.confirmedTargetId !== target.id) return false
        if (!target.marker) return true
        const host = this.connection.room?.hostUserId
        return Boolean(
            host &&
            source.ugc?.requestId &&
            this.ugcRequests.delivered(host, source.ugc.requestId) &&
            source.items[0]?.trackId === `ugc-${target.marker}` &&
            !source.reason &&
            !source.synchronization &&
            source.status !== 'buffering',
        )
    }
    private currentUgcSource(source: ModListeningSource): boolean {
        const current = this.mod.source
        return Boolean(
            current?.ugc &&
            !current.reason &&
            this.ugcSourceRole === 'host' &&
            this.connection.room?.hostUserId === this.connection.userId &&
            current.items[0]?.trackId === source.items[0]?.trackId &&
            this.acceptsSource(source) &&
            performance.now() - current.capturedAtMs < 3000,
        )
    }
    private currentUgcMetadata(ugc: ModListeningFrame['ugc']) {
        const source = this.mod.source
        if (!ugc?.streamId || !source?.ugc || source.items[0]?.trackId !== `ugc-${ugc.streamId}`) return
        if (ugc.hostUserId === this.connection.userId) return this.currentUgcSource(source) ? source.ugc.metadata : undefined
        if (
            this.ugcSourceRole !== 'listener' ||
            !source.ugc.requestId ||
            source.reason ||
            source.synchronization === 'timeout' ||
            performance.now() - source.capturedAtMs >= 3000 ||
            !this.acceptsSource(source)
        )
            return
        return this.ugcRequests.metadata(ugc.hostUserId, source.ugc.requestId)
    }
    private receiveUgcLink(value: unknown): boolean {
        if (!listeningUgcLink(value) || !this.canRouteUgc(value, 'incoming')) return false
        if (!this.ugcRequests.accept(value, () => this.mod.sendUgcLink(value))) return false
        if ((value.type === 'link' || value.type === 'offer') && value.metadata) {
            this.frame()
            this.publish()
        }
        return true
    }
    private canRouteUgc(message: ListeningUgcLink, direction: 'incoming' | 'outgoing'): boolean {
        const room = this.connection.room
        const ugc = this.ugcContext()
        if (!ugc || message.roomId !== room?.roomId || message.epoch !== room.epoch || message.streamId !== ugc.streamId) return false
        const isHost = ugc.hostUserId === this.connection.userId
        const expectsRequest = direction === 'incoming' ? isHost : !isHost
        if ((message.type === 'request') !== expectsRequest) return false
        const source = this.mod.source
        if (!isHost && message.type === 'offer' && !source?.ugc) return message.peerId === ugc.hostUserId && source?.reason !== 'device_taken_over'
        if (!isHost)
            return Boolean(
                message.peerId === ugc.hostUserId &&
                source?.ugc?.requestId === message.requestId &&
                this.ugcSourceRole === 'listener' &&
                !source.reason &&
                this.acceptsSource(source) &&
                performance.now() - source.capturedAtMs < 3000,
            )
        return Boolean(
            source?.ugc &&
            source.items[0]?.trackId === `ugc-${message.streamId}` &&
            this.currentUgcSource(source) &&
            ugc.listenerIds.includes(message.peerId),
        )
    }
    private suggestionsAvailable(): boolean {
        const room = this.connection.room
        return (
            this.enabled &&
            this.connection.connected &&
            !this.connection.roomNeedsRefresh &&
            this.view.connection === 'connected' &&
            this.connection.trackSuggestions &&
            this.mod.trackSuggestions &&
            room?.status === 'open' &&
            room.controller?.connection === 'online'
        )
    }
    private receiveSuggestion(value: unknown): boolean {
        const suggestion = record(value)
        const room = this.connection.room
        const clock = this.connection.clock
        if (
            !this.suggestionsAvailable() ||
            !room ||
            room.hostUserId !== this.connection.userId ||
            suggestion.roomId !== room.roomId ||
            suggestion.epoch !== room.epoch ||
            !clock ||
            !listeningUuid(suggestion.suggestionId) ||
            !listeningSuggestedTrack(suggestion.track) ||
            typeof suggestion.expiresAt !== 'number' ||
            !Number.isSafeInteger(suggestion.expiresAt) ||
            !room.participants.some(person => person.userId === suggestion.fromUserId && person.role === 'listener' && person.connection === 'online')
        )
            return false
        const validForMs = Math.floor(Math.min(30000, suggestion.expiresAt - clock.nowMs))
        const now = performance.now()
        const shown = this.shownSuggestion
        if (validForMs <= 0 || (shown?.roomId === room.roomId && shown.epoch === room.epoch && shown.until > now)) return false
        const sent = this.mod.sendSuggestion({
            roomId: room.roomId,
            epoch: room.epoch,
            suggestionId: suggestion.suggestionId,
            track: suggestion.track,
            validForMs,
        })
        if (sent) this.shownSuggestion = { roomId: room.roomId, epoch: room.epoch, until: now + validForMs }
        return sent
    }
    bindWindow(window: BrowserWindow): void {
        this.window = window
        this.published = undefined
    }
    snapshot(): ListeningView {
        const source = this.mod.source
        const freshSource = source && performance.now() - source.capturedAtMs < 3000 ? source : undefined
        const preparing = this.targetConfirmation && !this.targetConfirmed(freshSource)
        const ugc = freshSource?.ugc && this.ugcContext()
        const metadata = this.currentUgcMetadata(ugc)
        const room = this.connection.room
        const playback = room?.playback
        let playbackAgeMs: number | undefined
        if (room && playback?.actual.status === 'playing') {
            const prior = this.published?.room
            const sameAnchor =
                prior?.roomId === room.roomId &&
                prior.epoch === room.epoch &&
                prior.playback?.anchorServerMs === playback.anchorServerMs &&
                prior.playback.actual.itemId === playback.actual.itemId &&
                prior.playback.actual.positionMs === playback.actual.positionMs
            const previousAge = sameAnchor ? this.published?.playbackAgeMs : undefined
            const now = this.connection.clock?.nowMs ?? room.serverNowMs
            playbackAgeMs =
                previousAge !== undefined && hostIsLoading(prior) && hostIsLoading(room)
                    ? previousAge
                    : Math.min(PLAYBACK_MAX_AGE_MS, Math.max(previousAge ?? 0, now - playback.anchorServerMs))
        }
        return {
            ...this.view,
            userId: this.connection.userId,
            room,
            playbackAgeMs,
            ugcMetadata: metadata && ugc?.streamId ? { ...metadata, streamId: ugc.streamId } : undefined,
            modReady: this.mod.ready,
            moderationAvailable: this.connection.moderation,
            friendRoomsAvailable: this.connection.friendRooms,
            memberFriendInvitesAvailable: this.connection.memberFriendInvites,
            friendRoomApprovalsAvailable: this.connection.friendRoomApprovals,
            pendingFriendRoomRequestIds: this.friendRequests.requestIds,
            ownerSuccessionAvailable: this.connection.ownerSuccession,
            multiParticipantSuccessionAvailable: this.connection.multiParticipantSuccession,
            roomOwnershipTransferAvailable: this.connection.roomOwnershipTransfer,
            diagnostics: {
                ...this.connection.diagnostics,
                sourceAgeMs: this.mod.source ? Math.round(performance.now() - this.mod.source.capturedAtMs) : null,
                reconnectAttempt: this.reconnectAttempt,
                retryInMs: this.retryAt ? Math.max(0, Math.ceil((this.retryAt - performance.now()) / 1000) * 1000) : null,
                lastDisconnectReason: this.lastDisconnectReason,
                sourceError: this.host.error,
                synchronization: this.connection.room ? (freshSource?.synchronization ?? (preparing ? 'preparing' : null)) : null,
                resumeAckMs: this.resumeAckMs,
                resumeSyncMs: this.resumeSyncMs,
            },
        }
    }
    async start(forOperation = false): Promise<ListeningView> {
        const generation = this.generation
        await this.access.initialize()
        if (generation !== this.generation) throw new Error('CANCELLED')
        if (!this.enabled) {
            this.enabled = true
            this.identity = this.access.sessionId()
            this.resume = this.access.shouldResume()
            this.tick = setInterval(() => this.pulse(), 1000)
            this.tick.unref()
        }
        if (!this.connection.connected && !this.connecting) this.configurationDueAt = -Infinity
        await this.configure()
        if (generation !== this.generation || !this.enabled) throw new Error('CANCELLED')
        if (forOperation || this.resume || this.connection.room) {
            clearTimeout(this.reconnect)
            this.retryAt = 0
            await this.connect().catch(() => {})
        }
        if (!forOperation && !this.busy && !this.connection.room && !this.resume) this.idle()
        return this.snapshot()
    }
    private async configure(): Promise<void> {
        if (this.configuring) return this.configuring
        if (!this.enabled || performance.now() < this.configurationDueAt) return
        const generation = this.generation
        const pending = (async () => {
            let transient = false
            try {
                const configuration = await this.access.configuration()
                if (generation !== this.generation || !this.enabled) return
                if (configuration.enabled !== true || typeof configuration.serverUrl !== 'string') throw new Error('EXPERIMENT_DISABLED')
                const url = new URL(configuration.serverUrl)
                const socketPath = configuration.socketPath ?? '/ws'
                if (typeof socketPath !== 'string' || socketPath.length > 128 || !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/u.test(socketPath))
                    throw new Error('CONFIGURATION_INVALID')
                const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
                if (
                    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
                    url.username ||
                    url.password ||
                    url.pathname !== '/' ||
                    url.search ||
                    url.hash
                )
                    throw new Error('CONFIGURATION_INVALID')
                if (this.url && (this.url !== url.origin || this.socketPath !== socketPath)) {
                    logListening('configuration_changed', { roomId: this.connection.room?.roomId })
                    this.friendRequests.clear()
                    this.clearRoom()
                }
                this.url = url.origin
                this.socketPath = socketPath
                this.view.available = true
                this.view.canCreateRoom = typeof configuration.canCreateRoom === 'boolean' ? configuration.canCreateRoom : undefined
                if (this.connection.connected && this.view.connection === 'connected' && this.view.error === 'ACCESS_UNAVAILABLE')
                    this.view.error = null
            } catch (error) {
                if (generation !== this.generation) return
                logListening('configuration_unavailable', { roomId: this.connection.room?.roomId, code: listeningLogCode(error) })
                if (error instanceof Error && error.message === 'ACCESS_UNAVAILABLE') {
                    transient = true
                    this.view.error = 'ACCESS_UNAVAILABLE'
                    if (!this.url) this.view.available = true
                } else {
                    this.friendRequests.clear()
                    this.rememberParticipation(false)
                    this.clearRoom()
                    this.view.available = false
                    this.view.canCreateRoom = undefined
                }
            } finally {
                if (generation === this.generation) {
                    this.configurationDueAt = performance.now() + (transient ? 5000 : 30000)
                    this.publish()
                    this.frame()
                }
            }
        })()
        this.configuring = pending
        try {
            await pending
        } finally {
            if (this.configuring === pending) this.configuring = undefined
        }
    }
    private async ticket() {
        const generation = this.generation
        if (!this.enabled) throw new Error('ACCESS_UNAVAILABLE')
        const ticket = await this.access.ticket(this.identity)
        if (generation !== this.generation || !this.enabled) throw new Error('CANCELLED')
        return ticket
    }
    private async connect(): Promise<void> {
        if (this.connecting) return this.connecting
        if (this.connection.connected && this.view.connection === 'connected') return
        const generation = this.generation
        const work = (async () => {
            await this.configure()
            if (generation !== this.generation || !this.enabled) throw new Error('CANCELLED')
            if (!this.view.available) throw new Error('FEATURE_UNAVAILABLE')
            if (!this.url) throw new Error('ACCESS_UNAVAILABLE')
            clearTimeout(this.reconnect)
            this.retryAt = 0
            this.view.connection = this.connection.room || this.reconnectAttempt ? 'reconnecting' : 'connecting'
            logListening('socket_connecting', { roomId: this.connection.room?.roomId, attempt: this.reconnectAttempt })
            this.publish()
            await this.connection.connect(this.url, this.socketPath)
            if (generation !== this.generation) throw new Error('CANCELLED')
            const room = this.connection.room
            const roomId = room?.roomId ?? this.connection.resumableRoomId
            if (roomId) {
                const resumeStartedAt = performance.now()
                logListening('room_resuming', { roomId, attempt: this.reconnectAttempt })
                try {
                    const resumed = record(
                        await this.connection.request(
                            'room:resume',
                            {
                                roomId,
                                commandId: randomUUID(),
                                lastSeenRevision: room?.revision ?? 0,
                                ...(this.connection.ownerSuccession ? { ownerSuccession: true } : {}),
                            },
                            true,
                        ),
                    )
                    this.resumeAckMs = Math.round(performance.now() - resumeStartedAt)
                    this.resumeSyncMs = null
                    this.connection.accept(resumed.snapshot, !this.connection.room)
                    if (this.connection.connected && this.connection.room?.roomId === roomId)
                        logListening('room_resumed', { roomId, ackMs: this.resumeAckMs })
                    this.mod.source = undefined
                    if (this.connection.room && this.connection.room.hostUserId !== this.connection.userId) {
                        this.resumeSync = { roomId, startedAt: resumeStartedAt }
                    }
                } catch (error) {
                    if (generation === this.generation) logListening('room_resume_failed', { roomId, code: listeningLogCode(error) })
                    if (error instanceof Error && ['FORBIDDEN', 'ROOM_NOT_FOUND', 'ROOM_CLOSED'].includes(error.message)) {
                        this.connection.room = null
                        this.connection.resumableRoomId = null
                        this.rememberParticipation(false)
                        this.view.error = 'ROOM_ENDED'
                    } else throw error
                }
            }
            if (generation !== this.generation || !this.connection.connected) throw new Error('CANCELLED')
            if (!this.connection.room) this.rememberParticipation(false)
            this.reconnectDelay = 1000
            this.reconnectAttempt = 0
            clearTimeout(this.reconnect)
            this.retryAt = 0
            this.view.connection = 'connected'
            if (this.view.error !== 'ROOM_ENDED') this.view.error = null
            this.disconnectedAt = 0
            this.host.reset()
            this.participantSeq = 0
            this.participantAt = -Infinity
            this.participantState = ''
            this.participantWork = null
            if (!this.connection.room && !this.busy) this.idle()
            this.frame()
            this.publish()
        })()
        this.connecting = work
        try {
            await work
        } catch (error) {
            if (generation === this.generation && this.enabled && !(error instanceof Error && error.message === 'CANCELLED'))
                this.disconnected(error instanceof Error ? error.message : 'CONNECTION_FAILED')
            throw error
        } finally {
            if (this.connecting === work) this.connecting = undefined
        }
    }
    receiveFriendApproval(value: unknown): void {
        const { userId, notification } = record(value)
        if (!this.friendRequests.waiting || typeof userId !== 'string' || userId !== this.connection.userId) return
        this.friendRequests.receive(userId, notification)
        this.joinApprovedRoom()
    }
    async recoverFriendApprovals(userId: string): Promise<void> {
        const recovery = ++this.approvalRecovery
        const generation = this.generation
        const current = () =>
            recovery === this.approvalRecovery &&
            generation === this.generation &&
            this.enabled &&
            this.friendRequests.waiting &&
            userId === this.connection.userId
        for (const delay of [0, 1000, 4000]) {
            if (delay) await wait(delay, undefined, { ref: false })
            if (!current()) return
            const items = await this.access.recentRoomApprovals(this.identity).catch(() => undefined)
            if (!items) continue
            if (!current()) return
            for (const item of items) this.friendRequests.receive(userId, item)
            this.joinApprovedRoom()
            return
        }
    }
    private joinApprovedRoom(): void {
        if (!this.enabled || !this.friendRequests.waiting) return
        const ready = !this.busy && !this.resume && !this.connection.room && this.mod.ready && this.view.available
        const approval = this.friendRequests.next(ready)
        if (!approval || approval.userId !== this.connection.userId || this.identity !== this.access.sessionId()) return
        void this.run({ type: 'join', invitation: approval.code }, approval)
    }
    async run(input: unknown, approval?: FriendRoomApproval): Promise<ListeningOperationResult> {
        if (this.busy) return { ok: false, error: 'BUSY' }
        this.busy = true
        const generation = this.generation
        let participationAttempted = false
        let friendOperation = false
        let operationType: ListeningOperation['type'] | undefined
        const roomId = this.connection.room?.roomId
        try {
            const operation = listeningOperation(input)
            operationType = operation.type
            friendOperation = ['friendRoomStatus', 'inviteFriendToRoom', 'requestFriendRoom', 'approveFriendRoomRequest'].includes(operation.type)
            if (!this.mod.ready && ['create', 'join', 'control'].includes(operation.type)) throw new Error('MOD_UNAVAILABLE')
            if (operation.type !== 'control') await this.start(true)
            else {
                const room = this.connection.room
                if (
                    this.view.connection === 'connected' &&
                    this.connection.playbackRecovery &&
                    room &&
                    room.hostUserId === this.connection.userId &&
                    !hasOnlinePeer(room, this.connection.userId) &&
                    this.mod.source
                ) {
                    await this.host.report(this.connection, this.mod.source, true)
                    if (this.connection.room?.roomId !== room.roomId || this.connection.room?.epoch !== room.epoch) throw new Error('CANCELLED')
                }
            }
            if (!this.connection.connected || this.view.connection !== 'connected') throw new Error(this.view.error ?? 'NOT_CONNECTED')
            const approvedJoin = approval && {
                roomId: approval.roomId,
                valid: () =>
                    generation === this.generation &&
                    this.identity === this.access.sessionId() &&
                    this.connection.userId === approval.userId &&
                    this.connection.friendRoomApprovals &&
                    !this.connection.room &&
                    this.mod.ready &&
                    this.friendRequests.isCurrent(approval),
            }
            if (approvedJoin && !approvedJoin.valid()) throw new Error('CANCELLED')
            // An interrupted acknowledgement may hide a committed create/join. Resume discovers membership on the service.
            if (operation.type === 'create' || operation.type === 'join') {
                participationAttempted = true
                this.rememberParticipation(true)
            }
            const result = await performRoomOperation(this.connection, this.host, operation, () => this.idle(), this.friendRequests, approvedJoin)
            if (generation !== this.generation) throw new Error('CANCELLED')
            if (!friendOperation) logListening('room_operation', { operation: operation.type, roomId: this.connection.room?.roomId ?? roomId })
            if (operation.type === 'create' || operation.type === 'join') this.participantSeq = 0
            if (!friendOperation) this.view.error = null
            this.publish()
            this.frame()
            return result
        } catch (error) {
            if (generation !== this.generation) return { ok: false, error: 'CANCELLED' }
            if (!friendOperation) logListening('room_operation_failed', { operation: operationType, roomId, code: listeningLogCode(error) })
            let code = error instanceof Error && /^[A-Z_]{1,40}$/u.test(error.message) ? error.message : 'UNAVAILABLE'
            if (approval && code === 'CANCELLED' && !this.connection.connected && this.friendRequests.isCurrent(approval)) code = 'CONNECTION_LOST'
            if (approval) this.friendRequests.failed(approval, code)
            if (participationAttempted && !this.connection.room) {
                if (['ACK_TIMEOUT', 'CONNECTION_LOST', 'CANCELLED', 'SERVICE_UNAVAILABLE'].includes(code)) this.disconnected(code)
                else this.rememberParticipation(false)
            }
            if (!friendOperation) this.view.error = code
            if (!this.connection.connected) this.view.connection = this.connection.room ? 'reconnecting' : 'idle'
            this.publish()
            return { ok: false, error: code }
        } finally {
            this.busy = false
            if (generation === this.generation && !this.connection.room && !this.resume) {
                this.idle()
                this.publish()
                this.frame()
            }
            if (generation === this.generation) this.joinApprovedRoom()
        }
    }
    private command(value: unknown): void {
        const command = record(value),
            room = this.connection.room
        const revision = command.acceptedRevision
        const expiresAt = command.expiresAt
        const prior = this.commandScope
        if (
            !room ||
            this.connection.roomNeedsRefresh ||
            room.hostUserId !== this.connection.userId ||
            command.roomId !== room.roomId ||
            command.epoch !== room.epoch ||
            command.controllerId !== room.controller?.controllerId ||
            typeof revision !== 'number' ||
            !Number.isSafeInteger(revision) ||
            revision < 1 ||
            revision > room.revision ||
            (command.queueRevision === undefined ? revision !== room.revision : command.queueRevision !== room.queueRevision) ||
            (prior?.roomId === room.roomId && prior.epoch === room.epoch && prior.revision >= revision) ||
            (expiresAt !== undefined && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt))) ||
            !listeningUuid(command.commandId) ||
            !listeningAction(command.action)
        )
            return
        const itemId = command.action.type === 'selectItem' ? command.action.itemId : room.queue.currentItemId
        const remainingMs = expiresAt === undefined ? Infinity : expiresAt - (this.connection.clock?.nowMs ?? room.serverNowMs)
        if (remainingMs <= 0) return
        this.commandScope = { roomId: room.roomId, epoch: room.epoch, queueRevision: room.queueRevision, revision }
        this.host.expectCommand(room, command.commandId, itemId ?? null, performance.now() + remainingMs)
        this.pendingCommand = {
            commandId: command.commandId,
            action: command.action,
            item: room.queue.items.find(item => item.itemId === itemId),
        }
        this.frame()
    }
    private pulse(): void {
        if (!this.enabled) return
        if (!this.identity || this.identity !== this.access.sessionId()) {
            logListening('auth_session_changed', { roomId: this.connection.room?.roomId })
            this.stop()
            return
        }
        this.joinApprovedRoom()
        if (this.connection.connected || this.connection.room || this.resume || this.connecting) void this.configure()
        const connected = this.connection.connected && this.view.connection === 'connected'
        if (connected) {
            this.connection.refreshIfPlaybackStale()
            const expired = this.host.expireCommand()
            if (expired) {
                if (this.pendingCommand?.commandId === expired) this.pendingCommand = null
                this.view.error = 'PLAYBACK_FAILED'
                logListening('playback_command_failed', { roomId: this.connection.room?.roomId, reason: 'confirmation_timeout' })
            }
            if (this.mod.source) void this.host.report(this.connection, this.mod.source)
        }
        const frame = this.frame()
        if (this.resumeSync && this.resumeSync.roomId === frame.roomId && frame.target?.confirmationId && this.targetConfirmed(this.mod.source)) {
            this.resumeSyncMs = Math.round(performance.now() - this.resumeSync.startedAt)
            this.resumeSync = undefined
        }
        this.publish()
        const room = this.connection.room
        if (!room || !connected || this.participantWork) return
        if (this.connection.playbackRecovery && !hasOnlinePeer(room, this.connection.userId)) {
            this.participantState = ''
            return
        }
        const participantState = JSON.stringify(this.participantReport(frame))
        const now = performance.now()
        if (participantState === this.participantState && now - this.participantAt < 30000) return
        this.participantTokens = Math.min(2, this.participantTokens + Math.max(0, now - this.participantTokenAt) / 5000)
        this.participantTokenAt = now
        if (this.participantTokens < 1) return
        const participantWork = {}
        this.participantWork = participantWork
        const generation = this.generation
        let reportedState = participantState
        let observedRevision = room.revision
        void this.connection
            .requestLatest('room:participant:report', () => {
                const current = this.connection.room
                if (current?.roomId !== room.roomId || this.participantWork !== participantWork) throw new Error('CANCELLED')
                if (this.connection.playbackRecovery && !hasOnlinePeer(current, this.connection.userId)) throw new Error('CANCELLED')
                const report = this.participantReport(this.frame())
                reportedState = JSON.stringify(report)
                observedRevision = current.revision
                this.participantTokens--
                this.participantAt = performance.now()
                return {
                    roomId: current.roomId,
                    reportSeq: ++this.participantSeq,
                    observedRevision,
                    ...report,
                    ...(this.connection.participantRtt ? { rttMs: this.connection.clock ? this.connection.diagnostics.rttMs : null } : {}),
                }
            })
            .then(() => {
                if (generation === this.generation && this.participantWork === participantWork) this.participantState = reportedState
            })
            .catch(error => {
                if (generation !== this.generation || this.participantWork !== participantWork) return
                if (error instanceof Error && error.message === 'RATE_LIMITED') {
                    this.participantTokens = 0
                    this.participantTokenAt = performance.now()
                } else if (error instanceof Error && ['REVISION_CONFLICT', 'STALE_SOURCE', 'FORBIDDEN'].includes(error.message)) {
                    const current = this.connection.room
                    if (error.message === 'REVISION_CONFLICT' && current?.roomId === room.roomId && current.revision > observedRevision) return
                    this.connection.refresh()
                }
            })
            .finally(() => {
                if (this.participantWork === participantWork) this.participantWork = null
            })
    }
    private participantReport(frame: ModListeningFrame) {
        const source = this.mod.source
        if (!source || performance.now() - source.capturedAtMs >= 3000) return { status: 'unavailable', reason: 'client_unavailable' }
        if (
            frame.role === 'host' &&
            frame.ugc &&
            !source.items.length &&
            source.reason === 'track_unavailable' &&
            source.synchronization === 'preparing' &&
            source.status === 'buffering'
        )
            return { status: 'buffering', reason: null }
        if (source.reason) return { status: 'unavailable', reason: source.reason }
        const following = frame.role === 'host' ? Boolean(this.connection.clock) : Boolean(frame.target && frame.target.status !== 'buffering')
        if (!following) return { status: 'suspended', reason: null }
        const awaitingConfirmation = frame.target?.confirmationId != null && !this.targetConfirmed(source)
        const buffering =
            awaitingConfirmation || source.status === 'buffering' || source.synchronization === 'preparing' || source.synchronization === 'timeout'
        return { status: buffering ? 'buffering' : 'following', reason: null }
    }
    private frame(): ModListeningFrame {
        const room = this.connection.room
        const scope = this.commandScope
        const awaiting = this.host.awaitingCommand
        if (scope && awaiting && (room?.roomId !== scope.roomId || room.epoch !== scope.epoch || room.queueRevision !== scope.queueRevision)) {
            this.host.commandApplied(awaiting, false)
            this.pendingCommand = null
        }
        const ugc = this.ugcContext()
        const frame = projectListeningFrame(
            {
                room,
                userId: this.connection.userId,
                clock: this.connection.clock,
                connected: this.connection.connected && this.view.connection === 'connected',
                roomNeedsRefresh: this.connection.roomNeedsRefresh,
            },
            this.view.available,
            this.disconnectedAt,
            this.pendingCommand,
            ugc,
        )
        if (this.mod.source?.ugc && (this.ugcSourceRole !== frame.role || !this.acceptsSource(this.mod.source))) this.mod.source = undefined
        this.ugcRequests.update(frame, this.mod.source)
        if (ugc && frame.role === 'listener') {
            const metadata = this.currentUgcMetadata(ugc)
            if (metadata) ugc.metadata = metadata
        }
        const marker = frame.target && listeningUgcStreamId(frame.target.item.trackId)
        if (marker && marker !== ugc?.streamId) frame.target = null
        const target = frame.target
        frame.trackSuggestions = this.suggestionsAvailable()
        if ((this.mod.confirmsTargets || marker) && target && target.status !== 'buffering') {
            const key = JSON.stringify([frame.roomId, frame.epoch, target.item.itemId, target.status, target.playbackRate, marker])
            if (this.targetConfirmation?.key !== key) this.targetConfirmation = { key, id: randomUUID(), marker }
            target.confirmationId = this.targetConfirmation.id
        } else {
            this.targetConfirmation = undefined
        }
        const source = this.mod.source
        if (marker && ugc && source?.ugc?.requestId && this.targetConfirmed(source)) {
            const timing = this.ugcRequests.takeStartupTiming(ugc.hostUserId, source.ugc.requestId)
            if (timing) logListening('ugc_player_ready', { delivery: source.ugc.requestId === marker ? 'offer' : 'request', ...timing })
        }
        this.mod.send(frame)
        return frame
    }
    private disconnected(reason: string): void {
        if (!this.enabled) return
        logListening('listening_interrupted', {
            roomId: this.connection.room?.roomId ?? this.connection.resumableRoomId,
            code: listeningLogCode(reason),
            attempt: this.reconnectAttempt,
        })
        if (['ACCESS_REVOKED', 'AUTH_CHANGED', 'AUTH_INVALID'].includes(reason)) {
            this.rememberParticipation(false)
            this.stop()
            this.view.error = reason
            this.publish()
            return
        }
        if (reason === 'ROOM_ENDED' || reason === 'ROOM_REMOVED') {
            this.rememberParticipation(false)
            if (this.busy) this.clearRoom(false)
            else this.idle()
            this.view.error = reason
            this.publish()
            this.frame()
            return
        }
        if (!this.connection.room && !this.resume) {
            this.idle()
            this.view.error = reason
            this.publish()
            this.frame()
            return
        }
        this.connection.close()
        this.host.reset()
        this.pendingCommand = null
        this.commandScope = undefined
        this.targetConfirmation = undefined
        this.resumeSync = undefined
        this.lastDisconnectReason = reason
        if (['FEATURE_UNAVAILABLE', 'PROTOCOL_INVALID', 'PROTOCOL_UNSUPPORTED', 'CONFIGURATION_INVALID'].includes(reason)) {
            clearTimeout(this.reconnect)
            this.retryAt = 0
            this.view.connection = 'idle'
            this.view.error = reason
            this.publish()
            this.frame()
            return
        }
        this.view.connection = 'reconnecting'
        this.view.error = reason
        this.disconnectedAt ||= performance.now()
        this.publish()
        this.frame()
        if (this.retryAt) return
        this.reconnectAttempt++
        const delay = Math.round(this.reconnectDelay * (0.8 + Math.random() * 0.4))
        logListening('reconnect_scheduled', { roomId: this.connection.room?.roomId, attempt: this.reconnectAttempt, delayMs: delay })
        this.retryAt = performance.now() + delay
        this.reconnect = setTimeout(() => {
            this.retryAt = 0
            if (this.enabled) void this.connect().catch(() => {})
        }, delay)
        this.reconnectDelay = Math.min(8000, this.reconnectDelay * 2)
        this.reconnect.unref()
    }
    private clearRoom(disconnect = true): void {
        this.ugcRequests.update()
        if (this.mod.source?.ugc) this.mod.source = undefined
        if (disconnect) this.connection.close()
        this.connection.room = null
        this.connection.resumableRoomId = null
        this.host.reset()
        this.pendingCommand = null
        this.commandScope = undefined
        this.view.connection = this.connection.connected ? 'connected' : 'idle'
        this.targetConfirmation = undefined
        this.resumeSync = undefined
        this.resumeAckMs = null
        this.resumeSyncMs = null
        this.disconnectedAt = 0
        this.participantAt = -Infinity
        this.participantState = ''
        this.participantWork = null
        this.participantTokens = 2
        this.participantTokenAt = performance.now()
        this.retryAt = 0
        this.reconnectAttempt = 0
        this.reconnectDelay = 1000
        clearTimeout(this.reconnect)
    }
    private rememberParticipation(active: boolean): void {
        this.resume = active
        this.access.rememberParticipation(active)
    }
    private idle(): void {
        this.rememberParticipation(false)
        this.clearRoom()
    }
    stop(): void {
        if (this.enabled) logListening('listening_stopped', { roomId: this.connection.room?.roomId })
        this.enabled = false
        this.resume = false
        this.generation++
        this.connecting = undefined
        this.configuring = undefined
        clearInterval(this.tick)
        this.friendRequests.clear()
        this.clearRoom()
        this.connection.userId = null
        this.identity = ''
        this.url = ''
        this.socketPath = '/ws'
        this.configurationDueAt = -Infinity
        this.lastDisconnectReason = null
        this.view = disabledView()
        this.mod.disable()
        this.publish()
    }
    private publish(open = false): void {
        if (!this.window || this.window.isDestroyed() || this.window.webContents.isDestroyed()) return
        const snapshot = this.snapshot()
        if (snapshot.diagnostics) {
            for (const key of ['snapshotAgeMs', 'sourceAgeMs'] as const) {
                const age = snapshot.diagnostics[key]
                snapshot.diagnostics[key] = age === null ? null : Math.floor(age / 1000) * 1000
            }
        }
        const previous = this.published
        if (
            !open &&
            previous &&
            previous.available === snapshot.available &&
            previous.canCreateRoom === snapshot.canCreateRoom &&
            previous.connection === snapshot.connection &&
            previous.userId === snapshot.userId &&
            previous.room === snapshot.room &&
            previous.ugcMetadata?.streamId === snapshot.ugcMetadata?.streamId &&
            previous.ugcMetadata?.title === snapshot.ugcMetadata?.title &&
            previous.ugcMetadata?.artists === snapshot.ugcMetadata?.artists &&
            previous.ugcMetadata?.coverUri === snapshot.ugcMetadata?.coverUri &&
            previous.modReady === snapshot.modReady &&
            previous.error === snapshot.error &&
            previous.moderationAvailable === snapshot.moderationAvailable &&
            previous.friendRoomsAvailable === snapshot.friendRoomsAvailable &&
            previous.memberFriendInvitesAvailable === snapshot.memberFriendInvitesAvailable &&
            previous.friendRoomApprovalsAvailable === snapshot.friendRoomApprovalsAvailable &&
            previous.pendingFriendRoomRequestIds?.join() === snapshot.pendingFriendRoomRequestIds?.join() &&
            previous.ownerSuccessionAvailable === snapshot.ownerSuccessionAvailable &&
            previous.multiParticipantSuccessionAvailable === snapshot.multiParticipantSuccessionAvailable &&
            previous.roomOwnershipTransferAvailable === snapshot.roomOwnershipTransferAvailable &&
            diagnosticFields.every(key => previous.diagnostics?.[key] === snapshot.diagnostics?.[key])
        )
            return
        this.published = snapshot
        this.window.webContents.send(LISTENING_IPC.changed, open ? { ...snapshot, open: true } : snapshot)
    }
}
