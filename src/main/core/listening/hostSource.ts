import { randomUUID } from 'node:crypto'

import { listeningUgcStreamId, record } from '@common/listening/validation'

import { listeningLogCode, logListening } from './log'
import { hasOnlinePeer } from './projection'

import type { ListeningConnection } from './connection'
import type { ListeningItem, ListeningRoom, ModListeningSource } from '@common/listening/types'

function sameQueue(left: ListeningRoom['queue'], right: ListeningRoom['queue']): boolean {
    return (
        left.currentItemId === right.currentItemId &&
        (left.repeatMode ?? 'none') === (right.repeatMode ?? 'none') &&
        (left.shuffle ?? false) === (right.shuffle ?? false) &&
        left.items.length === right.items.length &&
        left.items.every((item, index) => {
            const other = right.items[index]!
            return item.itemId === other.itemId && item.trackId === other.trackId && item.albumId === other.albumId
        })
    )
}

export class HostSource {
    private generation = 0
    private targetItemId: string | null = null
    private commandDeadline = Infinity
    private epoch = 0
    private roomId = ''
    private sequence = 0
    private busy = false
    private lastAt = 0
    private attemptedAt = -Infinity
    private retryAt = 0
    private pending?: { connection: ListeningConnection; source: ModListeningSource }
    private pendingTimer?: NodeJS.Timeout
    private lastActual?: { actual: ModListeningSource; itemId: string }
    appliedCommandId: string | null = null
    awaitingCommand: string | null = null
    error: string | null = null

    constructor(private readonly currentUgcSource: (source: ModListeningSource) => boolean) {}

    async report(connection: ListeningConnection, source: ModListeningSource, force = false): Promise<void> {
        this.pending = { connection, source }
        if (this.busy) return
        clearTimeout(this.pendingTimer)
        this.pendingTimer = undefined
        this.pending = undefined
        const room = connection.room,
            clock = connection.clock
        if (
            !connection.connected ||
            !clock ||
            !room ||
            room.hostUserId !== connection.userId ||
            !room.controller ||
            room.status !== 'open' ||
            (source.ugc ? !this.currentUgcSource(source) : source.items.some(item => listeningUgcStreamId(item.trackId))) ||
            performance.now() - source.capturedAtMs > 3000
        )
            return
        const alone = connection.playbackRecovery && !force && !this.appliedCommandId && !hasOnlinePeer(room, connection.userId)
        const clearUpload = !source.ugc && (source.reason || alone) && room.queue.items.some(item => listeningUgcStreamId(item.trackId))
        if ((source.reason || alone) && !clearUpload) return
        this.prepare(room)
        const generation = this.generation
        if (clearUpload) this.clearCommand()
        if (this.awaitingCommand && !this.appliedCommandId) return
        const appliedCommandId = this.appliedCommandId
        const commandItem = appliedCommandId && room.queue.items.find(item => item.itemId === this.targetItemId)
        if (
            commandItem &&
            (source.ugc || listeningUgcStreamId(commandItem.trackId)) &&
            commandItem.trackId !== source.items[source.currentIndex]?.trackId
        )
            return
        const checked = (payload: unknown) => () => {
            if (source.ugc && (generation !== this.generation || !this.currentUgcSource(source) || performance.now() - source.capturedAtMs >= 3000))
                throw new Error('CANCELLED')
            return payload
        }
        this.busy = true
        try {
            const available = new Map<string, string[]>()
            for (const item of room.queue.items) {
                const key = JSON.stringify([item.trackId, item.albumId])
                const ids = available.get(key) ?? []
                ids.push(item.itemId)
                available.set(key, ids)
            }
            const items: ListeningItem[] = (clearUpload ? [] : source.items).map(item => {
                const key = JSON.stringify([item.trackId, item.albumId])
                return { trackId: item.trackId, albumId: item.albumId, itemId: available.get(key)?.shift() ?? randomUUID() }
            })
            const currentItemId = items[source.currentIndex]?.itemId ?? null
            const queue = {
                items,
                currentItemId,
                ...(connection.queueModes ? { repeatMode: source.repeatMode ?? 'none', shuffle: source.shuffle ?? false } : {}),
            }
            const queueChanged = !sameQueue(room.queue, queue)
            const last = this.lastActual
            const ordinaryProgress = Boolean(
                last &&
                last.itemId === currentItemId &&
                last.actual.status === source.status &&
                last.actual.durationMs === source.durationMs &&
                last.actual.playbackRate === source.playbackRate &&
                Math.abs(
                    source.positionMs -
                        (last.actual.positionMs +
                            (source.status === 'playing' ? (source.capturedAtMs - last.actual.capturedAtMs) * source.playbackRate : 0)),
                ) <=
                    250 + clock.uncertaintyMs + (room.playback?.clockUncertaintyMs ?? 0),
            )
            if (!force && !appliedCommandId && !queueChanged && room.playback && ordinaryProgress && performance.now() - this.lastAt < 5100) return
            const now = performance.now()
            const urgent = force || appliedCommandId !== null || queueChanged || !room.playback || !ordinaryProgress
            const delay = Math.max(this.retryAt - now, urgent ? 0 : 500 - (now - this.attemptedAt))
            if (delay > 0) {
                this.pending = { connection, source }
                this.pendingTimer = setTimeout(
                    () => {
                        this.pendingTimer = undefined
                        this.flushPending()
                    },
                    Math.max(25, delay),
                )
                this.pendingTimer.unref()
                return
            }
            let atomic = false
            if (!appliedCommandId && queueChanged) {
                this.attemptedAt = performance.now()
                const result = record(
                    await connection.request(
                        'room:queue:replace',
                        checked({
                            roomId: room.roomId,
                            commandId: randomUUID(),
                            controllerId: room.controller.controllerId,
                            epoch: room.epoch,
                            expectedQueueRevision: room.queueRevision,
                            queue,
                            ...(connection.queuePlayback && currentItemId
                                ? { playback: playbackSample(source, currentItemId, ++this.sequence, connection.clock ?? clock) }
                                : {}),
                        }),
                        !source.ugc,
                    ),
                )
                if (generation !== this.generation) return
                if (connection.queuePlayback && currentItemId) {
                    if (!result.snapshot) throw new Error('PROTOCOL_INVALID')
                    connection.accept(result.snapshot)
                    atomic = true
                } else if (connection.room?.queueRevision === room.queueRevision) {
                    connection.accept(await connection.request('room:get', { roomId: room.roomId }))
                }
            }
            if (generation !== this.generation || (this.awaitingCommand && this.awaitingCommand !== appliedCommandId)) return
            const current = connection.room
            if (
                !current ||
                current.roomId !== room.roomId ||
                current.epoch !== room.epoch ||
                current.hostUserId !== connection.userId ||
                !current.controller
            )
                return
            const itemId = appliedCommandId ? this.targetItemId : currentItemId
            if (!itemId) {
                this.lastActual = undefined
                this.error = null
                return
            }
            if (!atomic) {
                const currentClock = connection.clock
                if (!currentClock) return
                this.attemptedAt = performance.now()
                const payload = {
                    roomId: current.roomId,
                    controllerId: current.controller.controllerId,
                    epoch: current.epoch,
                    queueRevision: current.queueRevision,
                    ...playbackSample(source, itemId, ++this.sequence, currentClock),
                    appliedCommandId,
                }
                if (urgent) await connection.request('room:playback:report', checked(payload), !source.ugc)
                else await connection.requestLatest('room:playback:report', checked(payload))
            }
            if (generation !== this.generation) return
            if (appliedCommandId !== null && this.awaitingCommand === appliedCommandId) this.clearCommand()
            this.lastAt = performance.now()
            this.lastActual = { actual: source, itemId }
            this.error = null
            this.retryAt = 0
        } catch (error) {
            if (generation !== this.generation) return
            const reason = error instanceof Error ? error.message : 'PLAYBACK_FAILED'
            if (source.ugc && reason === 'CANCELLED') return
            const code = listeningLogCode(reason)
            if (code !== 'CANCELLED' && (this.error === null || code !== listeningLogCode(this.error))) {
                logListening('playback_report_failed', { roomId: room.roomId, code })
            }
            this.error = reason
            this.retryAt = performance.now() + Math.max(500, Number(record(error).retryAfterMs) || 0)
            this.pending ??= { connection, source }
            if (error instanceof Error && ['REVISION_CONFLICT', 'STALE_SOURCE', 'STALE_CONTROLLER'].includes(error.message)) connection.refresh()
        } finally {
            this.busy = false
            if (!this.pendingTimer) this.flushPending()
        }
    }

    private flushPending(): void {
        const pending = this.pending
        if (pending) void this.report(pending.connection, pending.source)
    }
    private prepare(room: ListeningRoom): void {
        if (this.roomId === room.roomId && this.epoch === room.epoch) return
        this.reset()
        this.roomId = room.roomId
        this.epoch = room.epoch
        this.sequence = 0
        this.lastAt = 0
    }
    expectCommand(room: ListeningRoom, commandId: string, itemId: string | null, deadline = Infinity): void {
        this.prepare(room)
        this.appliedCommandId = null
        this.awaitingCommand = commandId
        this.targetItemId = itemId
        this.commandDeadline = deadline
    }
    commandApplied(commandId: string, ok: boolean): void {
        if (commandId !== this.awaitingCommand) return
        if (ok) this.appliedCommandId = commandId
        else this.clearCommand()
    }
    expireCommand(): string | null {
        const commandId = this.awaitingCommand
        if (!commandId || performance.now() < this.commandDeadline) return null
        this.clearCommand()
        return commandId
    }
    private clearCommand(): void {
        this.targetItemId = null
        this.commandDeadline = Infinity
        this.appliedCommandId = null
        this.awaitingCommand = null
    }
    reset(): void {
        this.generation++
        clearTimeout(this.pendingTimer)
        this.pendingTimer = undefined
        this.pending = undefined
        this.attemptedAt = -Infinity
        this.retryAt = 0
        this.epoch = 0
        this.roomId = ''
        this.error = null
        this.lastActual = undefined
        this.clearCommand()
    }
}

function playbackSample(source: ModListeningSource, itemId: string, sourceSeq: number, clock: { nowMs: number; uncertaintyMs: number }) {
    return {
        sourceSeq,
        actual: {
            itemId,
            status: source.status,
            positionMs: source.positionMs,
            durationMs: source.durationMs,
            playbackRate: source.playbackRate,
        },
        capturedAtServerMs: Math.round(clock.nowMs - (performance.now() - source.capturedAtMs)),
        clockUncertaintyMs: clock.uncertaintyMs,
    }
}
