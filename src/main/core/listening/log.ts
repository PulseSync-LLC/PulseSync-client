import logger from '../../shared/logger'

const diagnosticCodes = new Set([
    'ACCESS_REVOKED',
    'ACCESS_UNAVAILABLE',
    'ACK_TIMEOUT',
    'ALREADY_IN_ROOM',
    'AUTH_CHANGED',
    'AUTH_EXPIRED',
    'AUTH_INVALID',
    'CANCELLED',
    'CAPABILITY_UNAVAILABLE',
    'COMMAND_CONFLICT',
    'CONFIGURATION_INVALID',
    'CONNECTION_FAILED',
    'CONNECTION_LOST',
    'EXPERIMENT_DISABLED',
    'FEATURE_UNAVAILABLE',
    'FORBIDDEN',
    'HEARTBEAT_TIMEOUT',
    'INTERNAL_ERROR',
    'INVALID_PAYLOAD',
    'INVITE_EXPIRED',
    'INVITE_INVALID',
    'INVITE_REVOKED',
    'LIMIT_EXCEEDED',
    'MOD_UNAVAILABLE',
    'NOT_CONNECTED',
    'NOT_IN_ROOM',
    'PLAYBACK_FAILED',
    'PROTOCOL_INVALID',
    'PROTOCOL_UNSUPPORTED',
    'RATE_LIMITED',
    'REVISION_CONFLICT',
    'ROOM_CLOSED',
    'ROOM_ENDED',
    'ROOM_FULL',
    'ROOM_NOT_FOUND',
    'ROOM_REMOVED',
    'ROOM_SUSPENDED',
    'SEND_QUEUE_BUSY',
    'SERVICE_UNAVAILABLE',
    'STALE_CONTROLLER',
    'STALE_SOURCE',
    'SUBSCRIPTION_REQUIRED',
    'TRANSFER_INVALID',
])

export function listeningLogCode(value: unknown): string {
    const code = value instanceof Error ? value.message : value
    return typeof code === 'string' && diagnosticCodes.has(code) ? code : 'UNKNOWN'
}

export function logListening(event: string, fields: Record<string, string | number | boolean | null | undefined> = {}): void {
    logger.listening.info(JSON.stringify({ event, ...fields }))
}
