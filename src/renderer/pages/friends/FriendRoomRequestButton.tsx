import { useEffect, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { MdHeadphones } from 'react-icons/md'

import { useListening } from '@app/providers/ListeningProvider'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

export default function FriendRoomRequestButton({ userId }: { userId: string }) {
    const { t } = useTranslation()
    const state = useListening()
    const [busy, setBusy] = useState(false)
    const [result, setResult] = useState<'sent' | 'unavailable' | null>(null)

    useEffect(() => {
        if (!result) return
        const reset = window.setTimeout(() => setResult(null), result === 'sent' ? 60000 : 10000)
        return () => window.clearTimeout(reset)
    }, [result])

    const send = async () => {
        if (state.room || busy || result) return
        setBusy(true)
        try {
            const response = await desktopApi.listening.run({ type: 'requestFriendRoom', userId })
            if (!response.ok) throw new Error(response.error ?? 'UNAVAILABLE')
            setResult('sent')
            toast.custom('success', t('pages.friends.rooms.requestSent'))
        } catch (error) {
            const code = error instanceof Error ? error.message : 'UNAVAILABLE'
            setResult('unavailable')
            const message =
                code === 'ROOM_CLOSED'
                    ? t('pages.friends.rooms.noOpenRoom')
                    : t(`pages.joint.errors.${code}`, { defaultValue: t('pages.joint.errors.UNAVAILABLE') })
            toast.custom('error', t('common.errorTitle'), message)
        } finally {
            setBusy(false)
        }
    }

    if (state.room || !state.available) return null
    return (
        <Button
            size="sm"
            variant="primary"
            uppercase={false}
            icon={<MdHeadphones />}
            loading={busy}
            disabled={busy || Boolean(result)}
            onClick={() => void send()}
        >
            {t(result === 'sent' ? 'pages.friends.rooms.requestSent' : 'pages.friends.rooms.request')}
        </Button>
    )
}
