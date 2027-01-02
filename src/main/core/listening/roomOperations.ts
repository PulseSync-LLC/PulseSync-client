import { randomUUID } from 'node:crypto'

import { LISTENING_INVITE_TTL_SECONDS } from '@common/listening/types'
import { listeningUuid, record } from '@common/listening/validation'

import type { ListeningConnection } from './connection'
import type { FriendRoomRequests } from './friendRoomRequests'
import type { HostSource } from './hostSource'
import type { ListeningOperation, ListeningOperationResult } from '@common/listening/types'

export async function performRoomOperation(
    connection: ListeningConnection,
    host: HostSource,
    operation: ListeningOperation,
    leave: () => void,
    friendRequests: FriendRoomRequests,
    approvedJoin?: { roomId: string; valid: () => boolean },
): Promise<ListeningOperationResult> {
    const room = connection.room
    const commandId = randomUUID()
    if (
        operation.type === 'friendRoomStatus' ||
        operation.type === 'inviteFriendToRoom' ||
        operation.type === 'requestFriendRoom' ||
        operation.type === 'approveFriendRoomRequest'
    ) {
        if (!connection.friendRooms) throw new Error('CAPABILITY_UNAVAILABLE')
        const friendId = operation.userId
        if (operation.type === 'friendRoomStatus') {
            if (room) return { ok: true, friendRoomId: null }
            const result = record(await connection.request('room:friend:status', { friendId }))
            if (result.friendRoomId !== null && !listeningUuid(result.friendRoomId)) throw new Error('UNAVAILABLE')
            return { ok: true, friendRoomId: result.friendRoomId }
        }
        if (operation.type === 'requestFriendRoom') {
            await friendRequests.send(connection, friendId, operation.roomId)
            return { ok: true }
        }
        if (!room || room.roomId !== operation.roomId) throw new Error('ROOM_CLOSED')
        if (room.ownerUserId !== connection.userId) {
            if (operation.type !== 'inviteFriendToRoom' || !connection.memberFriendInvites) throw new Error('FORBIDDEN')
            if (room.status !== 'open') throw new Error('ROOM_CLOSED')
            if (!room.participants.some(entry => entry.userId === connection.userId)) throw new Error('NOT_IN_ROOM')
        }
        const request = { friendId, roomId: room.roomId, commandId }
        if (operation.type === 'approveFriendRoomRequest') {
            if (!connection.friendRoomApprovals) throw new Error('CAPABILITY_UNAVAILABLE')
            await connection.request('room:friend:approve', { ...request, requestId: operation.requestId })
        } else await connection.request('room:friend:invite', request)
        return { ok: true }
    }
    if (operation.type === 'create' || operation.type === 'join') {
        if (room) throw new Error('ALREADY_IN_ROOM')
        let payload: unknown = { commandId, ...(connection.ownerSuccession ? { ownerSuccession: true } : {}) }
        if (operation.type === 'join') {
            const code = operation.invitation.trim().toUpperCase().replace(/[\s-]/gu, '')
            if (/^[2-9A-HJ-NP-Z]{12}$/u.test(code)) {
                payload = approvedJoin
                    ? () => {
                          if (!approvedJoin.valid()) throw new Error('CANCELLED')
                          return { commandId, code, roomId: approvedJoin.roomId }
                      }
                    : { commandId, code }
            } else {
                let invite: URL
                try {
                    invite = new URL(operation.invitation.trim())
                } catch {
                    throw new Error('INVITE_INVALID')
                }
                const roomId = invite.pathname.slice(1),
                    inviteToken = invite.hash.slice(1)
                if (
                    invite.protocol !== 'pulsesync:' ||
                    invite.hostname !== 'listen' ||
                    !listeningUuid(roomId) ||
                    !/^[\w-]{43}$/u.test(inviteToken) ||
                    invite.search
                )
                    throw new Error('INVITE_INVALID')
                payload = { roomId, commandId, inviteToken }
            }
        }
        const result = record(await connection.request(operation.type === 'create' ? 'room:create' : 'room:join', payload, true))
        if (approvedJoin && record(result.snapshot).roomId !== approvedJoin.roomId) throw new Error('PROTOCOL_INVALID')
        connection.accept(result.snapshot, true)
        if (approvedJoin && !connection.room) throw new Error('PROTOCOL_INVALID')
        host.reset()
    } else {
        if (!room) throw new Error('NOT_IN_ROOM')
        if (operation.type === 'invite') {
            if (room.ownerUserId !== connection.userId) throw new Error('FORBIDDEN')
            const ttlSeconds = operation.ttlSeconds ?? LISTENING_INVITE_TTL_SECONDS.default
            const invite = record(
                await connection.request('room:invite:create', { roomId: room.roomId, commandId, expectedRevision: room.revision, ttlSeconds }, true),
            )
            if (typeof invite.code !== 'string' || !/^[2-9A-HJ-NP-Z]{12}$/u.test(invite.code)) throw new Error('CAPABILITY_UNAVAILABLE')
            if (typeof invite.expiresAt !== 'number' || !Number.isSafeInteger(invite.expiresAt)) throw new Error('PROTOCOL_INVALID')
            const now = Date.now()
            const remainingMs = Math.floor(Math.min(ttlSeconds * 1000, invite.expiresAt - (connection.clock?.nowMs ?? now)))
            if (remainingMs <= 0) throw new Error('INVITE_EXPIRED')
            return { ok: true, invitation: invite.code.match(/.{4}/gu)!.join('-'), invitationExpiresAt: now + remainingMs }
        }
        if (operation.type === 'leave' || operation.type === 'close') {
            if (operation.type === 'leave' && operation.successorUserId && !connection.ownerSuccession) throw new Error('CAPABILITY_UNAVAILABLE')
            await connection.request(
                operation.type === 'leave' ? 'room:leave' : 'room:close',
                {
                    roomId: room.roomId,
                    commandId,
                    ...(operation.type === 'close' ? { expectedRevision: room.revision } : {}),
                    ...(operation.type === 'leave' && operation.successorUserId ? { successorUserId: operation.successorUserId } : {}),
                },
                true,
            )
            leave()
        } else if (operation.type === 'transfer' || operation.type === 'kick') {
            if (!connection.moderation) throw new Error('CAPABILITY_UNAVAILABLE')
            const transferOwnership =
                operation.type === 'transfer' &&
                connection.roomOwnershipTransfer &&
                room.ownerUserId === connection.userId &&
                operation.userId !== connection.userId
            const result = record(
                await connection.request(
                    operation.type === 'transfer' ? 'room:host:transfer' : 'room:member:kick',
                    {
                        roomId: room.roomId,
                        commandId,
                        expectedRevision: room.revision,
                        epoch: room.epoch,
                        targetUserId: operation.userId,
                        ...(transferOwnership ? { transferOwnership: true } : {}),
                    },
                    true,
                ),
            )
            if (operation.type === 'transfer') connection.accept(result.snapshot)
            else if (
                connection.ugcLinks &&
                connection.room?.roomId === room.roomId &&
                connection.room.participants.some(entry => entry.userId === operation.userId)
            )
                connection.refresh(true)
        } else if (operation.type === 'offer') {
            await connection.request(
                'room:host:offer',
                { roomId: room.roomId, commandId, expectedRevision: room.revision, epoch: room.epoch, targetUserId: operation.userId },
                true,
            )
        } else if (operation.type === 'accept' || operation.type === 'decline') {
            if (!room.hostOffer) throw new Error('TRANSFER_INVALID')
            const result = record(
                await connection.request(
                    operation.type === 'accept' ? 'room:host:accept' : 'room:host:decline',
                    { roomId: room.roomId, commandId, epoch: room.epoch, offerId: room.hostOffer.offerId },
                    true,
                ),
            )
            if (operation.type === 'accept') connection.accept(result.snapshot, true)
        } else if (operation.type === 'control') {
            await connection.request(
                'room:playback:command',
                () => ({
                    roomId: room.roomId,
                    commandId,
                    expectedRevision: connection.playbackCommandRevision(room),
                    epoch: room.epoch,
                    controllerId: room.controller?.controllerId,
                    action: operation.action,
                }),
                true,
            )
        }
    }
    return { ok: true }
}
