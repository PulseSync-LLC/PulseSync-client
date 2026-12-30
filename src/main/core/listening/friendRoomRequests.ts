import { listeningUuid, record } from '@common/listening/validation'

import type { ListeningConnection } from './connection'

interface RoomRequest {
    userId: string
    ownerId: string
    roomId: string
    requestId: string
    expiresAt: number
}

export interface FriendRoomApproval extends RoomRequest {
    notificationId: string
    code: string
}

const retryDelays = [1000, 3000, 10000]
const retryableErrors = new Set([
    'ACCESS_UNAVAILABLE',
    'ACK_TIMEOUT',
    'CONNECTION_FAILED',
    'CONNECTION_LOST',
    'HEARTBEAT_TIMEOUT',
    'NOT_CONNECTED',
    'SEND_QUEUE_BUSY',
    'SERVICE_UNAVAILABLE',
])

export class FriendRoomRequests {
    private readonly pending = new Map<string, RoomRequest & { approval?: FriendRoomApproval; attempts: number; retryAt: number }>()
    private sending?: { ownerId: string; early: Map<string, FriendRoomApproval> }

    async send(connection: ListeningConnection, ownerId: string, roomId?: string): Promise<void> {
        if (connection.room) throw new Error('ALREADY_IN_ROOM')
        const userId = connection.userId
        if (!userId) throw new Error('NOT_CONNECTED')
        const autoJoin = connection.friendRoomApprovals
        const sending = { ownerId, early: new Map<string, FriendRoomApproval>() }
        this.sending = sending
        try {
            const payload = { friendId: ownerId, ...(roomId ? { roomId } : {}), ...(autoJoin ? { autoJoin: true } : {}) }
            const response = await connection.request('room:friend:request', payload).catch(async (error: unknown) => {
                if (autoJoin || roomId || !(error instanceof Error) || error.message !== 'INVALID_PAYLOAD') throw error
                const status = record(await connection.request('room:friend:status', { friendId: ownerId }))
                if (!listeningUuid(status.friendRoomId)) throw new Error('ROOM_CLOSED')
                return connection.request('room:friend:request', { friendId: ownerId, roomId: status.friendRoomId })
            })
            if (this.sending !== sending || userId !== connection.userId) throw new Error('CANCELLED')
            const result = record(response)
            if (result.sent !== true) throw new Error('PROTOCOL_INVALID')
            if (!autoJoin || result.requestId === undefined) {
                this.pending.delete(ownerId)
                return
            }
            const { requestId, expiresAt } = result
            if (
                !listeningUuid(requestId) ||
                !listeningUuid(result.roomId) ||
                (roomId && result.roomId !== roomId) ||
                typeof expiresAt !== 'number' ||
                !Number.isSafeInteger(expiresAt)
            )
                throw new Error('PROTOCOL_INVALID')
            if (expiresAt <= Date.now()) throw new Error('INVITE_EXPIRED')
            if (this.pending.get(ownerId)?.requestId !== requestId)
                this.pending.set(ownerId, { userId, ownerId, roomId: result.roomId, requestId, expiresAt, attempts: 0, retryAt: 0 })
            const early = sending.early.get(requestId)
            if (early) this.match(early)
        } finally {
            if (this.sending === sending) this.sending = undefined
        }
    }

    receive(userId: string, value: unknown): void {
        const item = record(value)
        if (item.type !== 'listening.friend.approved' || !listeningUuid(item.id)) return
        const { userId: ownerId, roomId, requestId, code, expiresAt } = record(item.payload)
        if (
            typeof ownerId !== 'string' ||
            !listeningUuid(roomId) ||
            !listeningUuid(requestId) ||
            typeof code !== 'string' ||
            !/^[2-9A-HJ-NP-Z]{12}$/u.test(code) ||
            typeof expiresAt !== 'number' ||
            !Number.isSafeInteger(expiresAt) ||
            expiresAt <= Date.now()
        )
            return
        const approval = { userId, ownerId, roomId, requestId, code, expiresAt, notificationId: item.id }
        // The account gateway can deliver approval before the room service acknowledges the request.
        if (this.sending?.ownerId === ownerId) this.sending.early.set(requestId, approval)
        this.match(approval)
    }

    private match(approval: FriendRoomApproval): void {
        const request = this.pending.get(approval.ownerId)
        if (request?.requestId !== approval.requestId || request.userId !== approval.userId || request.roomId !== approval.roomId) return
        request.approval = { ...approval, expiresAt: Math.min(approval.expiresAt, request.expiresAt) }
    }

    get waiting(): boolean {
        return Boolean(this.sending || this.pending.size)
    }

    get requestIds(): string[] | undefined {
        return this.pending.size ? Array.from(this.pending.values(), request => request.requestId) : undefined
    }

    isCurrent(approval: FriendRoomApproval): boolean {
        return this.pending.get(approval.ownerId)?.approval?.notificationId === approval.notificationId && approval.expiresAt > Date.now()
    }

    joined(roomId: string, userId: string | null): string | undefined {
        const request = Array.from(this.pending.values()).find(item => item.roomId === roomId && item.userId === userId && item.approval)
        this.clear()
        return request?.approval?.notificationId
    }

    next(ready: boolean): FriendRoomApproval | undefined {
        const now = Date.now()
        for (const [ownerId, request] of this.pending) {
            if ((request.approval ?? request).expiresAt <= now) this.pending.delete(ownerId)
            else if (ready && request.approval && performance.now() >= request.retryAt) return request.approval
        }
    }

    failed(approval: FriendRoomApproval, code: string): void {
        const request = this.pending.get(approval.ownerId)
        if (request?.requestId !== approval.requestId) return
        const delay = retryDelays[request.attempts++]
        if (delay && retryableErrors.has(code) && approval.expiresAt > Date.now() + delay) request.retryAt = performance.now() + delay
        else this.pending.delete(approval.ownerId)
    }

    clear(): void {
        this.pending.clear()
        this.sending = undefined
    }
}
