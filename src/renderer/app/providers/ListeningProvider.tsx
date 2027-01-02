import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { LISTENING_INVITE_TTL_SECONDS } from '@common/listening/types'
import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import UserContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'

import type { ListeningOperationResult, ListeningView } from '@common/listening/types'
import type { PropsWithChildren } from 'react'

const empty: ListeningView = { available: false, connection: 'idle', userId: null, room: null, modReady: false, error: null }
const Context = createContext<ListeningView & { loading: boolean }>({ ...empty, loading: true })
export const useListening = () => useContext(Context)

type RoomInvite = { roomId: string; code: string; expiresAt: number; ttlSeconds: number }

function useRoomInvite(roomId: string | undefined) {
    const [invite, setInvite] = useState<RoomInvite | null>(null)
    const [pending, setPending] = useState(false)
    const request = useRef<Promise<ListeningOperationResult> | null>(null)
    useLayoutEffect(() => {
        setInvite(null)
        setPending(false)
        return () => {
            request.current = null
        }
    }, [roomId])
    useEffect(() => {
        if (!invite) return
        const timer = window.setTimeout(
            () => setInvite(current => (current === invite ? null : current)),
            Math.max(0, Math.ceil(invite.expiresAt - performance.now())),
        )
        return () => window.clearTimeout(timer)
    }, [invite])
    const active = invite && invite.roomId === roomId && performance.now() < invite.expiresAt ? invite : null
    const getCode = async (ttlSeconds = active?.ttlSeconds ?? LISTENING_INVITE_TTL_SECONDS.default): Promise<ListeningOperationResult> => {
        if (!roomId || request.current) return { ok: false, error: 'UNAVAILABLE' }
        if (active && active.ttlSeconds === ttlSeconds && performance.now() < active.expiresAt) return { ok: true, invitation: active.code }
        const operation = desktopApi.listening.run({ type: 'invite', ttlSeconds })
        request.current = operation
        setPending(true)
        try {
            const result = await operation.catch((): ListeningOperationResult => ({ ok: false, error: 'UNAVAILABLE' }))
            if (request.current !== operation) return { ok: false, error: 'CANCELLED' }
            if (!result.ok) {
                if (
                    ['ACK_TIMEOUT', 'SERVICE_UNAVAILABLE', 'UNAVAILABLE', 'PROTOCOL_INVALID', 'INVITE_EXPIRED', 'RATE_LIMITED'].includes(
                        result.error ?? 'UNAVAILABLE',
                    )
                )
                    setInvite(null)
                return result
            }
            if (!result.invitation || !result.invitationExpiresAt) {
                setInvite(null)
                return { ok: false, error: 'PROTOCOL_INVALID' }
            }
            const remainingMs = result.invitationExpiresAt - Date.now()
            if (remainingMs <= 0) {
                setInvite(null)
                return { ok: false, error: 'INVITE_EXPIRED' }
            }
            setInvite({ roomId, code: result.invitation, expiresAt: performance.now() + remainingMs, ttlSeconds })
            return result
        } finally {
            if (request.current === operation) {
                request.current = null
                setPending(false)
            }
        }
    }
    return { active, pending, getCode }
}

const InviteContext = createContext<ReturnType<typeof useRoomInvite> | null>(null)
export const useListeningInvite = () => useContext(InviteContext)!

export default function ListeningProvider({ children }: PropsWithChildren) {
    const { user, isAutonomousMode } = useContext(UserContext)
    const { loading, isExperimentEnabled } = useExperiments()
    const enabled =
        !loading && !isAutonomousMode && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientListenTogether, false) && desktopApi.listening.supported()
    const [state, setState] = useState<ListeningView>(empty)
    const [resolved, setResolved] = useState('')
    const [identity, setIdentity] = useState('')
    useEffect(() => {
        setState(empty)
        setResolved('')
        if (!enabled) return
        let current = true
        const unsubscribe = desktopApi.listening.onChange(view => {
            if (!current) return
            setIdentity(user.id)
            setState(view)
            if (view.open && view.available) window.location.hash = '/joint'
        })
        void desktopApi.listening
            .get()
            .then(view => {
                if (current) {
                    setIdentity(user.id)
                    setState(view)
                    setResolved(user.id)
                }
            })
            .catch(() => {
                if (current) setResolved(user.id)
            })
        return () => {
            current = false
            unsubscribe()
            if (!desktopApi.background) void desktopApi.listening.stop().catch(() => {})
        }
    }, [enabled, user.id])
    const view = enabled && identity === user.id ? state : empty
    const invite = useRoomInvite(view.connection === 'connected' && view.room?.ownerUserId === view.userId ? view.room.roomId : undefined)
    return (
        <Context.Provider value={{ ...view, loading: enabled && resolved !== user.id }}>
            <InviteContext.Provider value={invite}>{children}</InviteContext.Provider>
        </Context.Provider>
    )
}
