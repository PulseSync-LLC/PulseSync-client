import { MOD_INTEGRITY_RECHECK_MS } from '@common/types/modIntegrity'

import logger from '../../shared/logger'
import { getConfirmedModModification, notifyInstalledModBlocked, onInstalledModModified, verifyInstalledModIntegrity } from '../mod/integrity'
import { isModIntegrityBypassed } from '../mod/integrityExperiment'

import type { Server, Socket } from 'socket.io'

export function registerModSocketIntegrity(io: Server): () => void {
    let timer: ReturnType<typeof setInterval> | null = null
    let checking = false
    const musicSockets = () => [...io.sockets.sockets.values()].filter(socket => socket.data.modIntegrityVerified === true)
    const stopMonitoring = () => {
        if (timer) clearInterval(timer)
        timer = null
    }
    const rejectSocket = (socket: Socket, reason: string) => {
        socket.data.modIntegrityVerified = false
        const musicSocket: Socket & { hasPong?: boolean } = socket
        musicSocket.hasPong = false
        logger.http.warn('Mod socket disconnected: integrity check failed', { reason })
        socket.emit('MOD_INTEGRITY_ERROR', { reason })
        socket.disconnect(true)
    }

    const disconnectModifiedMod = (reason: string) => {
        for (const socket of musicSockets()) rejectSocket(socket, reason)
    }
    const unsubscribe = onInstalledModModified(reason => {
        for (const socket of musicSockets()) {
            if (socket.data.modIntegrityBypassed) continue
            notifyInstalledModBlocked()
            rejectSocket(socket, reason)
        }
    })

    io.use((socket, next) => {
        const clientType = socket.handshake.query.type || 'yaMusic'
        socket.data.modIntegrityVerified = false
        if (clientType !== 'yaMusic') return next()

        void (async () => {
            const bypassed = await isModIntegrityBypassed()
            if (!bypassed) {
                const result = await verifyInstalledModIntegrity()
                const reason = getConfirmedModModification() ?? (result.ok ? null : result.reason)
                if (reason) {
                    notifyInstalledModBlocked()
                    logger.http.warn('Mod socket refused: integrity check failed', { reason })
                    next(Object.assign(new Error(`mod-integrity:${reason}`), { data: { event: 'MOD_INTEGRITY_ERROR', reason } }))
                    return
                }
            }
            socket.data.modIntegrityBypassed = bypassed
            socket.data.modIntegrityVerified = true
            next()
        })().catch(() => next(new Error('mod-integrity:asar-unavailable')))
    })

    io.on('connection', socket => {
        if (socket.data.modIntegrityVerified !== true) return
        if (!timer) {
            timer = setInterval(() => {
                if (checking) return
                if (!musicSockets().length) return stopMonitoring()
                checking = true
                void (async () => {
                    const bypassed = await isModIntegrityBypassed()
                    for (const musicSocket of musicSockets()) musicSocket.data.modIntegrityBypassed = bypassed
                    if (bypassed) return
                    await verifyInstalledModIntegrity()
                    const reason = getConfirmedModModification()
                    if (reason) {
                        notifyInstalledModBlocked()
                        disconnectModifiedMod(reason)
                    }
                })()
                    .catch(error => logger.http.warn('Could not recheck mod integration access', error))
                    .finally(() => {
                        checking = false
                    })
            }, MOD_INTEGRITY_RECHECK_MS)
            timer.unref()
        }
        socket.once('disconnect', () => {
            if (!musicSockets().length) stopMonitoring()
        })
    })
    return () => {
        unsubscribe()
        stopMonitoring()
    }
}
