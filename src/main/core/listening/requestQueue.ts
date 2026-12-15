import type { Socket } from 'socket.io-client'

const QUEUE_LIMIT = 8
const COMMAND_TIMEOUT_MS = 4000
const SAMPLE_TIMEOUT_MS = 1500

export interface ListeningRequestMetrics {
    unsentRequests: number
    ackTimeouts: number
}

interface WaitingRequest {
    event: string
    payload: () => unknown
    latest: boolean
    retry: boolean
    resolve: (ack: unknown) => void
    reject: (error: Error) => void
    timer?: NodeJS.Timeout
}

export class ListeningRequestQueue {
    private readonly engine: Socket['io']['engine']
    private readonly waiting: WaitingRequest[] = []
    private active = false
    private closed = false

    constructor(
        private readonly socket: Socket,
        private readonly metrics: ListeningRequestMetrics,
    ) {
        this.engine = socket.io.engine
        this.engine.on('drain', this.drain)
    }

    request(event: string, payload: () => unknown, retry: boolean, latest: boolean): Promise<unknown> {
        if (this.closed || !this.socket.connected) return Promise.reject(new Error('NOT_CONNECTED'))
        return new Promise((resolve, reject) => this.enqueue({ event, payload, retry, latest, resolve, reject }))
    }

    ping(payload: unknown): Promise<unknown> {
        return this.send('clock:ping', payload, 2000)
    }

    close(): void {
        this.closed = true
        this.engine.off('drain', this.drain)
        for (const request of this.waiting.splice(0)) this.discard(request, 'CANCELLED')
    }

    private enqueue(request: WaitingRequest, retrying = false): void {
        if (request.latest) {
            const previous = this.waiting.findIndex(entry => entry.latest && entry.event === request.event)
            if (previous !== -1) this.discard(this.waiting.splice(previous, 1)[0]!, 'CANCELLED')
        }
        if (this.waiting.length >= QUEUE_LIMIT) {
            this.discard(request, 'SEND_QUEUE_BUSY')
            return
        }
        request.timer = setTimeout(
            () => {
                this.waiting.splice(this.waiting.indexOf(request), 1)
                this.discard(request, 'SEND_QUEUE_BUSY')
            },
            request.latest ? SAMPLE_TIMEOUT_MS : 2500,
        )
        request.timer.unref()
        const firstSample = this.waiting.findIndex(entry => entry.latest)
        const index = retrying ? 0 : request.latest || firstSample === -1 ? this.waiting.length : firstSample
        this.waiting.splice(index, 0, request)
        this.drain()
    }

    private discard(request: WaitingRequest, code: string): void {
        clearTimeout(request.timer)
        this.metrics.unsentRequests++
        request.reject(new Error(code))
    }

    private readonly drain = (): void => {
        if (this.closed || this.active || !this.socket.connected || !this.engine.transport.writable) return
        const request = this.waiting.shift()
        if (!request) return
        clearTimeout(request.timer)
        void this.dispatch(request)
    }

    private async dispatch(request: WaitingRequest): Promise<void> {
        this.active = true
        let payload: unknown
        try {
            payload = request.payload()
            request.resolve(await this.send(request.event, payload, request.latest ? SAMPLE_TIMEOUT_MS : COMMAND_TIMEOUT_MS))
        } catch (error) {
            if (request.retry && error instanceof Error && error.message === 'ACK_TIMEOUT' && !this.closed && this.socket.connected) {
                // A retry on the same connection must preserve the original command ID and payload.
                this.enqueue({ ...request, payload: () => payload, retry: false }, true)
            } else {
                request.reject(error instanceof Error ? error : new Error('UNAVAILABLE'))
            }
        } finally {
            this.active = false
            this.drain()
        }
    }

    private async send(event: string, payload: unknown, timeoutMs: number): Promise<unknown> {
        if (this.closed || !this.socket.connected) throw new Error('CANCELLED')
        // Socket.IO reports the handoff synchronously. An expired Engine.IO heartbeat can still
        // divert a connected socket's request to sendBuffer, which must never replay it.
        let sent = false
        const markSent = (name: string) => {
            if (name === event) sent = true
        }
        const buffered = this.socket.sendBuffer.length
        this.socket.onAnyOutgoing(markSent)
        let ack: Promise<unknown>
        try {
            ack = this.socket.timeout(timeoutMs).emitWithAck(event, payload)
        } finally {
            this.socket.offAnyOutgoing(markSent)
        }
        if (!sent) {
            this.socket.sendBuffer.splice(buffered)
            void ack.catch(() => {})
            this.metrics.unsentRequests++
            throw new Error('SEND_QUEUE_BUSY')
        }
        try {
            const result = await ack
            if (this.closed) throw new Error('CANCELLED')
            return result
        } catch {
            if (this.closed || !this.socket.connected) throw new Error('CANCELLED')
            this.metrics.ackTimeouts++
            throw new Error('ACK_TIMEOUT')
        }
    }
}
