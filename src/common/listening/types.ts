export interface ListeningItem {
    itemId: string
    trackId: string
    albumId: string | null
}
export interface SuggestedTrack {
    trackId: string
    albumId: string | null
    title: string
}
export interface ModTrackSuggestion {
    roomId: string
    epoch: number
    suggestionId: string
    track: SuggestedTrack
    validForMs: number
}
export interface ListeningUgcMetadata {
    title: string
    artists?: string
    coverUri?: string
}
export type ListeningUgcLink = {
    roomId: string
    epoch: number
    streamId: string
    peerId: string
    requestId: string
} & ({ type: 'request'; transport: 'raw' } | { type: 'link' | 'offer'; url: string; metadata?: ListeningUgcMetadata } | { type: 'unavailable' })
export interface ListeningActual {
    itemId: string
    status: 'playing' | 'paused' | 'buffering'
    positionMs: number
    durationMs: number | null
    playbackRate: number
}
export interface ListeningParticipant {
    userId: string
    role: 'host' | 'listener'
    connection: 'online' | 'reconnecting'
    following: 'following' | 'buffering' | 'unavailable' | 'suspended'
    reason: 'track_unavailable' | 'playback_failed' | 'device_taken_over' | 'client_unavailable' | null
    rttMs?: number | null
}
export interface ListeningRoom {
    roomId: string
    ownerUserId: string
    hostUserId: string | null
    status: 'open' | 'suspended' | 'closed'
    epoch: number
    revision: number
    queueRevision: number
    participants: ListeningParticipant[]
    participantLimit?: 2 | 3 | 4 | 10
    controller: { controllerId: string; userId: string; connection: 'online' | 'reconnecting' } | null
    queue: { items: ListeningItem[]; currentItemId: string | null; repeatMode?: 'none' | 'context' | 'one'; shuffle?: boolean }
    playback: {
        actual: ListeningActual
        anchorServerMs: number
        sourceSeq: number
        appliedCommandId: string | null
        clockUncertaintyMs: number | null
    } | null
    hostOffer: { offerId: string; fromUserId: string; targetUserId: string; epoch: number; expiresAt: number } | null
    serverNowMs: number
}
export type ListeningAction =
    | { type: 'setPaused'; paused: boolean }
    | { type: 'seek'; positionMs: number }
    | { type: 'selectItem'; itemId: string }
    | { type: 'next' | 'previous' }
    | { type: 'setRate'; playbackRate: number }
export const LISTENING_INVITE_TTL_SECONDS = { min: 60, default: 600, max: 3600 } as const
export type ListeningOperation =
    | { type: 'create' | 'close' | 'accept' | 'decline' }
    | { type: 'invite'; ttlSeconds?: number }
    | { type: 'leave'; successorUserId?: string }
    | { type: 'join'; invitation: string }
    | { type: 'offer'; userId: string }
    | { type: 'transfer' | 'kick'; userId: string }
    | { type: 'friendRoomStatus'; userId: string }
    | { type: 'inviteFriendToRoom'; userId: string; roomId: string }
    | { type: 'approveFriendRoomRequest'; userId: string; roomId: string; requestId: string }
    | { type: 'requestFriendRoom'; userId: string; roomId?: string }
    | { type: 'control'; action: ListeningAction }

export type ListeningOperationResult = {
    ok: boolean
    error?: string
    invitation?: string
    invitationExpiresAt?: number
    friendRoomId?: string | null
}
export interface ListeningRequestFailures {
    unsentRequests: number
    ackTimeouts: number
    ackDisconnects: number
}

export interface ListeningView {
    available: boolean
    canCreateRoom?: boolean
    connection: 'idle' | 'connecting' | 'connected' | 'reconnecting'
    userId: string | null
    room: ListeningRoom | null
    playbackAgeMs?: number
    ugcMetadata?: ListeningUgcMetadata & { streamId: string }
    modReady: boolean
    error: string | null
    moderationAvailable?: boolean
    friendRoomsAvailable?: boolean
    memberFriendInvitesAvailable?: boolean
    friendRoomApprovalsAvailable?: boolean
    pendingFriendRoomRequestIds?: string[]
    ownerSuccessionAvailable?: boolean
    multiParticipantSuccessionAvailable?: boolean
    roomOwnershipTransferAvailable?: boolean
    diagnostics?: {
        rttMs: number | null
        clockUncertaintyMs: number | null
        snapshotAgeMs: number | null
        sourceAgeMs: number | null
        reconnectAttempt: number
        retryInMs: number | null
        lastDisconnectReason: string | null
        sourceError: string | null
        synchronization?: ModListeningSource['synchronization']
        unsentRequests?: number
        ackTimeouts?: number
        ackDisconnects?: number
        requestFailures?: Record<string, ListeningRequestFailures>
        resumeAckMs?: number | null
        resumeSyncMs?: number | null
    }
}
export const LISTENING_IPC = { get: 'listening:get', run: 'listening:run', stop: 'listening:stop', changed: 'listening:changed' } as const
export const LISTENING_MOD = {
    hello: 'LISTENING_HELLO',
    source: 'LISTENING_SOURCE',
    frame: 'LISTENING_FRAME',
    applied: 'LISTENING_APPLIED',
    open: 'LISTENING_OPEN',
    leave: 'LISTENING_LEAVE',
    room: 'LISTENING_ROOM',
    member: 'LISTENING_MEMBER',
    suggest: 'LISTENING_TRACK_SUGGEST',
    suggestion: 'LISTENING_TRACK_SUGGESTION',
    ugcLink: 'LISTENING_UGC_LINK',
} as const
export interface ModListeningRoom {
    roomId: string
    connected: boolean
    participants: {
        userId: string
        name: string
        avatarUrl: string | null
        role: 'host' | 'listener'
        self: boolean
        connection: 'online' | 'reconnecting'
        canTransfer?: boolean
        canKick?: boolean
    }[]
}
export type ModListeningRoomResult = { ok: true; room: ModListeningRoom } | { ok: false; error: string }
export interface ModListeningSource {
    ugc?: { roomId: string; epoch: number; requestId?: string; metadata?: ListeningUgcMetadata }
    synchronization?: 'preparing' | 'timeout' | null
    confirmedTargetId?: string | null
    repeatMode?: 'none' | 'context' | 'one'
    shuffle?: boolean
    capturedAtMs: number
    items: { trackId: string; albumId: string | null }[]
    currentIndex: number
    status: ListeningActual['status']
    positionMs: number
    durationMs: number | null
    playbackRate: number
    reason: ListeningParticipant['reason']
}
export interface ModListeningFrame {
    protocolVersion: 1
    enabled: boolean
    capturedAtMs?: number
    canLeave?: boolean
    roomPanel?: boolean
    trackSuggestions?: boolean
    ugc?: { hostUserId: string; listenerIds: string[]; streamId: string | null; metadata?: ListeningUgcMetadata }
    role: 'host' | 'listener' | null
    roomId: string | null
    epoch: number
    revision: number
    validForMs: number
    repeatMode?: 'none' | 'context' | 'one'
    shuffle?: boolean
    target: {
        item: ListeningItem
        status: ListeningActual['status']
        positionMs: number
        playbackRate: number
        durationMs?: number | null
        uncertaintyMs?: number
        confirmationId?: string
    } | null
    queue: ListeningItem[]
    command: { commandId: string; action: ListeningAction; item?: ListeningItem } | null
}
