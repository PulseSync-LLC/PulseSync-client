import { useEffect, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { MdHeadphones } from 'react-icons/md'

import { useListening } from '@app/providers/ListeningProvider'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

export default function FriendRoomButton({ userId }: { userId: string }) {
    const { t } = useTranslation()
    const state = useListening()
    const [friendRoomId, setFriendRoomId] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [sentRoomId, setSentRoomId] = useState<string | null>(null)
    const inRoom = state.room !== null
    const ownRoomId =
        state.friendRoomsAvailable && state.connection === 'connected' && state.room?.status === 'open' && state.room.ownerUserId === state.userId
            ? state.room.roomId
            : null
    const roomId = inRoom ? ownRoomId : friendRoomId
    const invite = ownRoomId !== null
    const sent = sentRoomId !== null && sentRoomId === roomId

    useEffect(() => {
        setFriendRoomId(null)
        if (!state.available || inRoom) return
        let disposed = false
        let checking = false
        let retry = 0
        const check = async (mayRetry = true) => {
            if (disposed || checking || document.hidden) return
            checking = true
            try {
                const result = await desktopApi.listening.run({ type: 'friendRoomStatus', userId })
                if (disposed) return
                if (result.error === 'BUSY') {
                    if (mayRetry) {
                        window.clearTimeout(retry)
                        retry = window.setTimeout(() => void check(false), 1200)
                    }
                    return
                }
                setFriendRoomId(result.friendRoomId ?? null)
            } catch {
                if (!disposed) setFriendRoomId(null)
            } finally {
                checking = false
            }
        }
        const refreshRoom = () => void check()
        const firstCheck = window.setTimeout(refreshRoom, 350)
        const refresh = window.setInterval(refreshRoom, 30000)
        document.addEventListener('visibilitychange', refreshRoom)
        return () => {
            disposed = true
            window.clearTimeout(firstCheck)
            window.clearTimeout(retry)
            window.clearInterval(refresh)
            document.removeEventListener('visibilitychange', refreshRoom)
        }
    }, [inRoom, state.available, userId])

    useEffect(() => {
        if (!sentRoomId) return
        const reset = window.setTimeout(() => setSentRoomId(null), 60000)
        return () => window.clearTimeout(reset)
    }, [sentRoomId])

    const send = async () => {
        if (!roomId || busy || sent) return
        setBusy(true)
        try {
            const result = await desktopApi.listening.run({ type: invite ? 'inviteFriendToRoom' : 'requestFriendRoom', roomId, userId })
            if (!result.ok) throw new Error(result.error ?? 'UNAVAILABLE')
            setSentRoomId(roomId)
            toast.custom('success', t(invite ? 'pages.friends.rooms.inviteSent' : 'pages.friends.rooms.requestSent'))
        } catch (error) {
            const code = error instanceof Error ? error.message : 'UNAVAILABLE'
            if (!invite && (code === 'ROOM_CLOSED' || code === 'FORBIDDEN')) setFriendRoomId(null)
            const message =
                invite && code === 'ALREADY_IN_ROOM'
                    ? t('pages.friends.rooms.friendAlreadyInRoom')
                    : t(`pages.joint.errors.${code}`, { defaultValue: t('pages.joint.errors.UNAVAILABLE') })
            toast.custom('error', t('common.errorTitle'), message)
        } finally {
            setBusy(false)
        }
    }

    if (!roomId || !state.available) return null
    const label = invite ? (sent ? 'inviteSent' : 'invite') : sent ? 'requestSent' : 'request'
    return (
        <Button size="sm" variant="secondary" uppercase={false} icon={<MdHeadphones />} disabled={busy || sent} onClick={() => void send()}>
            {t(`pages.friends.rooms.${label}`)}
        </Button>
    )
}
