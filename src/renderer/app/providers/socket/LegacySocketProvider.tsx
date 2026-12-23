import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'

import { useModalContext } from '@app/providers/modal'
import { createDecodedGatewayHandler } from '@app/providers/socket/gateway'
import { useZstdCodec } from '@app/providers/socket/useZstdCodec'
import { buildRealtimeSocketAuth, CONNECTION_ERROR_TOAST_THRESHOLD, emitCompressedGateway } from '@app/providers/socket/utils'
import IncomingSocketEvents from '@shared/api/socket/enums/incomingSocketEvents'
import { createRealtimeSocket, parseGatewayFrame, reconnectOnAuthExpiry, updateRealtimeSocketAuth } from '@shared/api/socket/realtimeSocket'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import SocketContext from './context'

import type { SocketProviderProps } from '@app/providers/socket/types'
import type { DesktopRuntimeInfo } from '@common/desktopApi/contract'
import type { OutgoingGatewayEvent } from '@shared/api/socket/enums/outgoingGatewayEvents'
import type { Socket } from 'socket.io-client'

export default function LegacySocketProvider({
    userId,
    appVersion,
    setUser,
    onLogout,
    onReconnect,
    onAchievementsUpdate,
    onAddonStoreUpdated,
    onNotificationCreated,
    onNotificationRead,
    onNotificationsReadAll,
    children,
}: SocketProviderProps) {
    const { t } = useTranslation()
    const { Modals, openModal } = useModalContext()
    const [socketConnected, setSocketConnected] = useState(false)
    const [desktopRuntimeInfo, setDesktopRuntimeInfo] = useState<DesktopRuntimeInfo | null>(null)
    const { zstdReady, zstdRef } = useZstdCodec()

    const socketRef = useRef<Socket | null>(null)
    const websocketStartedRef = useRef(false)
    const connectionErrorAttemptsRef = useRef(0)
    const unavailableToastShownRef = useRef(false)
    const authExpiredRef = useRef(false)
    const interrupted = useRef(false)
    const handleReconnect = useEffectEvent((socketUserId: string) => {
        if (socketUserId === userId) void onReconnect?.()
    })

    const emitGateway = useCallback(
        (event: OutgoingGatewayEvent, payload: unknown) => {
            emitCompressedGateway({
                socket: socketRef.current,
                zstdReady,
                zstd: zstdRef.current,
                event,
                payload,
            })
        },
        [zstdReady],
    )

    useEffect(() => {
        if (typeof window === 'undefined') return
        if (websocketStartedRef.current) return

        websocketStartedRef.current = true
        desktopApi.system.startWebsocket()
    }, [])

    useEffect(() => {
        let active = true
        desktopApi.getRuntimeInfo().then(runtimeInfo => {
            if (active) {
                setDesktopRuntimeInfo(runtimeInfo)
            }
        })
        return () => {
            active = false
        }
    }, [])

    useEffect(() => {
        if (!zstdReady || !desktopRuntimeInfo) return

        const socketAuth = buildRealtimeSocketAuth(appVersion, desktopRuntimeInfo)
        if (!socketRef.current) {
            const newSocket = createRealtimeSocket(socketAuth)
            socketRef.current = newSocket
            return
        }

        updateRealtimeSocketAuth(socketRef.current, socketAuth)
    }, [appVersion, desktopRuntimeInfo, zstdReady])

    useEffect(() => {
        const currentSocket = socketRef.current
        if (!currentSocket) return

        const resetSocketFailures = () => {
            unavailableToastShownRef.current = false
        }

        const notifyUnavailableIfNeeded = () => {
            connectionErrorAttemptsRef.current += 1
            if (connectionErrorAttemptsRef.current < CONNECTION_ERROR_TOAST_THRESHOLD) return
            if (unavailableToastShownRef.current) return

            unavailableToastShownRef.current = true
            toast.custom('error', t('common.somethingWrongTitle'), t('common.serverUnavailable'))
        }

        const handleGatewayMessage = createDecodedGatewayHandler({
            t,
            setSocketConnected,
            setUser,
            onLogout,
            onAchievementsUpdate,
            onAddonStoreUpdated,
            onNotificationCreated,
            onNotificationRead,
            onNotificationsReadAll,
            onPremiumUnlocked: () => openModal(Modals.PREMIUM_UNLOCKED),
            resetSocketFailures,
        })

        const onGatewayMessage = (buf: ArrayBuffer | Uint8Array) => handleGatewayMessage(parseGatewayFrame(buf, zstdRef.current))

        const onConnect = () => {
            if (interrupted.current) handleReconnect(userId)
            interrupted.current = false
            resetSocketFailures()
            connectionErrorAttemptsRef.current = 0
            setSocketConnected(true)
            toast.custom('success', t('common.connectionEstablished'))
        }

        const onConnectionLost = () => {
            interrupted.current = true
            if (!authExpiredRef.current) notifyUnavailableIfNeeded()
            authExpiredRef.current = false
            setSocketConnected(false)
        }

        currentSocket.on(IncomingSocketEvents.CONNECT, onConnect)
        currentSocket.on(IncomingSocketEvents.DISCONNECT, onConnectionLost)
        currentSocket.on(IncomingSocketEvents.CONNECT_ERROR, onConnectionLost)
        currentSocket.on(IncomingSocketEvents.GATEWAY, onGatewayMessage)
        currentSocket.io.on(IncomingSocketEvents.RECONNECT, resetSocketFailures)

        return () => {
            resetSocketFailures()
            currentSocket.off(IncomingSocketEvents.CONNECT, onConnect)
            currentSocket.off(IncomingSocketEvents.DISCONNECT, onConnectionLost)
            currentSocket.off(IncomingSocketEvents.CONNECT_ERROR, onConnectionLost)
            currentSocket.off(IncomingSocketEvents.GATEWAY, onGatewayMessage)
            currentSocket.io.off(IncomingSocketEvents.RECONNECT, resetSocketFailures)
        }
    }, [
        onAchievementsUpdate,
        onAddonStoreUpdated,
        onLogout,
        onNotificationCreated,
        onNotificationRead,
        onNotificationsReadAll,
        Modals.PREMIUM_UNLOCKED,
        openModal,
        setUser,
        t,
        userId,
        zstdReady,
        desktopRuntimeInfo,
    ])

    useEffect(() => {
        const currentSocket = socketRef.current
        if (!currentSocket || !zstdReady || !desktopRuntimeInfo || userId === '-1') return
        interrupted.current = false
        const stopReconnecting = reconnectOnAuthExpiry(currentSocket, () => {
            authExpiredRef.current = true
        })
        currentSocket.connect()
        return () => {
            stopReconnecting()
            currentSocket.disconnect()
        }
    }, [userId, zstdReady, desktopRuntimeInfo])

    const value = useMemo(
        () => ({
            socketConnected,
            emitGateway,
        }),
        [emitGateway, socketConnected],
    )

    return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
}
