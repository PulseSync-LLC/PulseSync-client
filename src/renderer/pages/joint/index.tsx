import { useContext, useEffect, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { Input } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { MdAdd, MdLink, MdLogin, MdOpenInNew, MdRefresh, MdWarningAmber } from 'react-icons/md'

import { useListeningNotifications } from '@app/providers/ListeningNotificationsProvider'
import { useListening } from '@app/providers/ListeningProvider'
import PageLayout from '@widgets/layout/PageLayout'
import UserContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import toast from '@shared/ui/toast'

import ActiveRoom from './ui/ActiveRoom'
import ListeningLayout from './ui/ListeningLayout'
import { RoomSection } from './ui/RoomTransition'
import { useRoomSubscription } from './useRoomSubscription'

import * as styles from './joint.module.scss'

import type { ListeningOperation } from '@common/listening/types'

const INVITE_LIFETIME_MS = 600000
const ACCESS_REFRESH_INTERVAL_MS = 30000

export default function JointPage() {
    const { t } = useTranslation()
    const { user, socketConnected } = useContext(UserContext)
    const state = useListening()
    const roomNotifications = useListeningNotifications()
    const { subscriptionPageEnabled, actionLabel, openSubscription } = useRoomSubscription()
    const [invitation, setInvitation] = useState('')
    const [rejectedInvitation, setRejectedInvitation] = useState<string | null>(null)
    const [operationBusy, setBusy] = useState(false)
    const busy = operationBusy || roomNotifications.pending
    const [error, setError] = useState('')
    const [subscriptionModalOpen, setSubscriptionModalOpen] = useState(false)
    const accessRefresh = useRef(Promise.resolve())
    const [inviteCode, setInviteCode] = useState<{
        roomId: string
        code: string
        createdAt: number
    } | null>(null)
    const room = state.room
    const refreshRoomAccess = state.available && !state.loading && !room
    const hasSupporter2Badge = user.badges?.some(badge => badge.type === 'supporter2') ?? false
    const roomFull = room?.participantLimit !== undefined && room.participants.length >= room.participantLimit
    const connected = state.connection === 'connected'
    const owner = room?.ownerUserId === state.userId
    useEffect(() => {
        if (!refreshRoomAccess) return
        let current = true
        const refresh = () => {
            accessRefresh.current = accessRefresh.current
                .then(async () => {
                    if (!current || document.hidden) return
                    const view = await desktopApi.listening.get()
                    if (current && view.canCreateRoom === true) setSubscriptionModalOpen(false)
                })
                .catch(() => {})
        }
        refresh()
        const timer = window.setInterval(refresh, ACCESS_REFRESH_INTERVAL_MS)
        window.addEventListener('focus', refresh)
        return () => {
            current = false
            window.clearInterval(timer)
            window.removeEventListener('focus', refresh)
        }
    }, [hasSupporter2Badge, refreshRoomAccess, socketConnected, user.id])
    useEffect(() => setError(''), [state.connection, room?.roomId])
    useEffect(() => {
        if (state.modReady) setError(current => (current === 'MOD_UNAVAILABLE' ? '' : current))
    }, [state.modReady])
    useEffect(() => {
        if (!inviteCode) return
        if (!owner || inviteCode.roomId !== room?.roomId) {
            setInviteCode(null)
            return
        }
        const timer = window.setTimeout(
            () => setInviteCode(current => (current === inviteCode ? null : current)),
            Math.max(0, INVITE_LIFETIME_MS - (performance.now() - inviteCode.createdAt)),
        )
        return () => window.clearTimeout(timer)
    }, [inviteCode, owner, room?.roomId])
    const retry = async () => {
        setBusy(true)
        setError('')
        try {
            await desktopApi.listening.get()
        } catch {
            setError('CONNECTION_FAILED')
        } finally {
            setBusy(false)
        }
    }
    const copyInvitation = async (code: string) => {
        try {
            await desktopApi.system.writeClipboardText(code)
            toast.custom('success', t('pages.joint.ui.codeCopied'))
        } catch {
            toast.custom('error', t('pages.joint.ui.copyFailed'))
        }
    }
    const run = async (operation: ListeningOperation) => {
        setBusy(true)
        setError('')
        setRejectedInvitation(null)
        const friendInvite = operation.type === 'inviteFriendToRoom'
        const failed = (code: string) => {
            if (operation.type === 'create' && code === 'SUBSCRIPTION_REQUIRED') {
                setSubscriptionModalOpen(true)
            } else if (operation.type === 'join' && code === 'INVITE_INVALID') {
                setRejectedInvitation(operation.invitation)
            } else if (friendInvite) {
                const message =
                    code === 'ALREADY_IN_ROOM'
                        ? t('pages.joint.ui.inviteFriendAlreadyInRoom')
                        : t(`pages.joint.errors.${code}`, { defaultValue: t('pages.joint.errors.UNAVAILABLE') })
                toast.custom('error', t('common.errorTitle'), message)
            } else setError(code)
            return false
        }
        try {
            const result = await desktopApi.listening.run(operation)
            if (!result.ok) return failed(result.error ?? 'UNAVAILABLE')
            if (result.invitation) {
                if (room)
                    setInviteCode({
                        roomId: room.roomId,
                        code: result.invitation,
                        createdAt: performance.now(),
                    })
                await copyInvitation(result.invitation)
            }
            if (friendInvite) toast.custom('success', t('pages.joint.ui.inviteSent'))
            return true
        } catch {
            return failed('UNAVAILABLE')
        } finally {
            setBusy(false)
        }
    }
    const showMusicWarning = state.available && !state.loading && !state.modReady
    const issue = error || state.error
    const invalidInvitation = rejectedInvitation === invitation
    const showIssue = issue && issue !== 'SUBSCRIPTION_REQUIRED' && issue !== 'INVITE_INVALID' && !(issue === 'MOD_UNAVAILABLE' && showMusicWarning)
    const participationEnded = issue === 'ROOM_ENDED' || issue === 'ROOM_REMOVED'
    const activeInvite =
        owner && !roomFull && inviteCode && room && inviteCode.roomId === room.roomId && performance.now() - inviteCode.createdAt < INVITE_LIFETIME_MS
            ? inviteCode
            : null
    const copyCode = async () => {
        if (activeInvite && performance.now() - activeInvite.createdAt < INVITE_LIFETIME_MS) {
            await copyInvitation(activeInvite.code)
        } else {
            await run({ type: 'invite' })
        }
    }
    const connecting = state.loading || state.connection === 'connecting'
    const lostRoomConnection = Boolean(room && !connected)
    const canJoin = !busy && !connecting && state.available && state.modReady && Boolean(invitation.trim())
    const subscriptionRequired = state.canCreateRoom === false
    const subscriptionPromo = t(subscriptionPageEnabled ? 'pages.joint.ui.webSubscriptionPromo' : 'pages.joint.ui.subscriptionPromo')
    const notices = (
        <>
            <RoomSection>
                {showMusicWarning && (
                    <div className={styles.notice} role="alert">
                        <MdWarningAmber aria-hidden="true" />
                        <p>{t('pages.joint.modRequired')}</p>
                    </div>
                )}
            </RoomSection>
            <RoomSection>
                {(showIssue || lostRoomConnection) && (
                    <section className={styles.notice} aria-label={t('pages.joint.ui.connectionTitle')}>
                        <MdWarningAmber aria-hidden="true" />
                        <p role="alert">
                            {showIssue
                                ? t('pages.joint.errors.' + issue, { defaultValue: t('pages.joint.errors.UNAVAILABLE') })
                                : t('pages.joint.staleParticipants')}
                        </p>
                        {!connected && !participationEnded && (
                            <Button
                                variant="secondary"
                                size="sm"
                                uppercase={false}
                                icon={<MdRefresh />}
                                disabled={busy || connecting}
                                onClick={() => void retry()}
                            >
                                {t('pages.joint.retry')}
                            </Button>
                        )}
                    </section>
                )}
            </RoomSection>
        </>
    )
    return (
        <PageLayout title={t('pages.joint.title')} titleDetail={room ? { label: t('pages.joint.ui.roomTitle') } : undefined} className={styles.page}>
            {room ? (
                <ActiveRoom
                    key={`${room.roomId}:${room.ownerUserId}`}
                    room={room}
                    busy={busy}
                    roomFull={roomFull}
                    run={run}
                    inviteCode={activeInvite?.code}
                    expiresAt={activeInvite && activeInvite.createdAt + INVITE_LIFETIME_MS}
                    copyCode={copyCode}
                >
                    {notices}
                </ActiveRoom>
            ) : (
                <ListeningLayout
                    title={t('pages.joint.ui.createTitle')}
                    detail={subscriptionRequired ? subscriptionPromo : t('pages.joint.ui.createDescription')}
                    actions={
                        <Button
                            variant="primary"
                            size="sm"
                            uppercase={false}
                            icon={subscriptionRequired ? <MdOpenInNew /> : <MdAdd />}
                            className={styles.createButton}
                            disabled={!subscriptionRequired && (busy || connecting || !state.available || !state.modReady)}
                            onClick={subscriptionRequired ? openSubscription : () => void run({ type: 'create' })}
                        >
                            {subscriptionRequired ? actionLabel : t('pages.joint.create')}
                        </Button>
                    }
                >
                    {notices}
                    <form
                        className={styles.joinForm}
                        aria-labelledby="listening-join-title"
                        onSubmit={event => {
                            event.preventDefault()
                            if (canJoin) void run({ type: 'join', invitation })
                        }}
                    >
                        <div className={styles.joinHeading}>
                            <h2 id="listening-join-title">
                                <label htmlFor="listening-invitation">{t('pages.joint.ui.joinTitle')}</label>
                            </h2>
                            <p id="listening-invitation-hint" role={invalidInvitation ? 'alert' : undefined}>
                                {t(invalidInvitation ? 'pages.joint.errors.INVITE_INVALID' : 'pages.joint.ui.joinDescription')}
                            </p>
                        </div>
                        <div className={styles.joinControls}>
                            <Input
                                id="listening-invitation"
                                aria-label={t('pages.joint.invitation')}
                                leftIcon={<MdLink aria-hidden="true" size={22} />}
                                size="sm"
                                value={invitation}
                                maxLength={64}
                                placeholder="K7MP-4X9D-R2TW"
                                autoCapitalize="characters"
                                autoComplete="off"
                                spellCheck={false}
                                aria-invalid={invalidInvitation}
                                aria-describedby="listening-invitation-hint"
                                onChange={event => {
                                    setRejectedInvitation(null)
                                    setInvitation(event.target.value)
                                }}
                            />
                            <Button type="submit" variant="primary" size="sm" uppercase={false} icon={<MdLogin />} disabled={!canJoin}>
                                {t('pages.joint.join')}
                            </Button>
                        </div>
                    </form>
                </ListeningLayout>
            )}
            <CustomModalPS
                isOpen={subscriptionModalOpen}
                onClose={() => setSubscriptionModalOpen(false)}
                title={t(subscriptionPageEnabled ? 'pages.joint.ui.webSubscriptionTitle' : 'pages.joint.ui.subscriptionModalTitle')}
                text={subscriptionPageEnabled ? subscriptionPromo : t('pages.joint.ui.subscriptionModalDescription')}
                buttons={[
                    { text: actionLabel, onClick: openSubscription },
                    { text: t('pages.joint.ui.closeSubscriptionModal'), onClick: () => setSubscriptionModalOpen(false), variant: 'secondary' },
                ]}
            />
        </PageLayout>
    )
}
