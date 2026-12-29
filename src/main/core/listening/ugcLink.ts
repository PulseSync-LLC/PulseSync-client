import { listeningUuid, record } from '@common/listening/validation'

import type { ListeningUgcLink, ModListeningFrame } from '@common/listening/types'

const storageUrl = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+storage\.yandex\.net\/[^/?#]/i
const streamUrl = /^https:\/\/strm-[a-z0-9]+-\d+\.strm\.yandex\.net\/music-v2\/raw\/ysign\d+=[\w,=.-]+\/[\w-]+(?:\.\d+)?\/\d+\.mp3(?:\?|$)/
const forbiddenKey = /^(?:token|oauth|oauth_token|access_token|authorization|cookie|credentials|key)$/i

function validUgcUrl(value: unknown): boolean {
    if (typeof value !== 'string' || value.length > 4096 || !/^[!-~]+$/u.test(value) || /[#\\]/u.test(value)) return false
    if (!storageUrl.test(value) && !streamUrl.test(value)) return false
    try {
        const url = new URL(value)
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false
        for (const key of url.searchParams.keys()) if (forbiddenKey.test(key)) return false
        return true
    } catch {
        return false
    }
}

export function listeningUgcLink(value: unknown): value is ListeningUgcLink {
    const message = record(value)
    if (
        !listeningUuid(message.roomId) ||
        typeof message.epoch !== 'number' ||
        !Number.isSafeInteger(message.epoch) ||
        message.epoch < 1 ||
        !listeningUuid(message.streamId) ||
        !listeningUuid(message.requestId) ||
        typeof message.peerId !== 'string' ||
        !message.peerId.length ||
        message.peerId.length > 128 ||
        message.peerId.trim() !== message.peerId ||
        Object.keys(message).length !== (message.type === 'unavailable' ? 6 : 7)
    )
        return false
    switch (message.type) {
        case 'request':
            return message.transport === 'raw'
        case 'link':
            return validUgcUrl(message.url)
        case 'unavailable':
            return true
        default:
            return false
    }
}

export class UgcLinkRequests {
    private readonly peers = new Map<string, { requestId: string; expiresAt: number; received?: boolean }>()
    private scope?: string

    update(frame?: ModListeningFrame): void {
        const ugc = frame?.ugc
        const scope = frame && ugc?.streamId ? JSON.stringify([frame.roomId, frame.epoch, ugc.hostUserId, ugc.streamId]) : undefined
        if (!scope || scope !== this.scope) this.peers.clear()
        this.scope = scope
        if (ugc && frame?.role === 'host') {
            for (const peer of this.peers.keys()) if (!ugc.listenerIds.includes(peer)) this.peers.delete(peer)
        }
    }

    delivered(hostUserId: string, requestId: string): boolean {
        const current = this.peers.get(hostUserId)
        return current?.requestId === requestId && current.received === true
    }

    accept(message: ListeningUgcLink): boolean {
        if (!this.scope) return false
        const { peerId, requestId } = message
        const current = this.peers.get(peerId)
        if (message.type === 'request') {
            if (current?.requestId === requestId) return false
            this.peers.set(peerId, { requestId, expiresAt: performance.now() + 15000 })
            return true
        }
        if (!current || current.requestId !== requestId || current.received !== undefined || performance.now() >= current.expiresAt) return false
        current.received = message.type === 'link'
        return true
    }
}
