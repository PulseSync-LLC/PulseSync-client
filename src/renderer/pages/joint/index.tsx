import { useContext, useEffect, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { Badge } from '@pulsesync/uikit/data-display'
import { Input } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { MdAdd, MdContentCopy, MdLink, MdLogin, MdLogout, MdOpenInNew, MdRefresh, MdWarningAmber } from 'react-icons/md'

import { hostIsLoading } from '@common/listening/playback'
import { useFriends } from '@app/providers/FriendsProvider'
import { useListeningNotifications } from '@app/providers/ListeningNotificationsProvider'
import { useListening } from '@app/providers/ListeningProvider'
import PageLayout from '@widgets/layout/PageLayout'
import UserContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'
import toast from '@shared/ui/toast'

import ListeningDiagnostics from './ui/ListeningDiagnostics'
import ParticipantActions from './ui/ParticipantActions'
import ParticipantProfile from './ui/ParticipantProfile'
import ParticipantStatus from './ui/ParticipantStatus'
import RoomInviteMenu from './ui/RoomInviteMenu'
import RoomRequests from './ui/RoomRequests'

import * as styles from './joint.module.scss'

import type { ListeningOperation } from '@common/listening/types'

const INVITE_LIFETIME_MS = 600000
const ACCESS_REFRESH_INTERVAL_MS = 30000
const RESPEKS_PURCHASE_URL = 'https://boosty.to/evt/purchase/3449055?ssource=DIRECT&share=subscription_link'

const openSubscription = () => void desktopApi.system.openExternal(RESPEKS_PURCHASE_URL)

export default function JointPage() {
    const { t } = useTranslation()
    const { available: friendsEnabled } = useFriends()
    const { user, socketConnected } = useContext(UserContext)
    const state = useListening()
    const roomNotifications = useListeningNotifications()
    const [invitation, setInvitation] = useState('')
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
    const diagnostics = state.diagnostics
    const connected = state.connection === 'connected'
    const owner = room?.ownerUserId === state.userId
    const successor =
        owner && state.ownerSuccessionAvailable && (state.multiParticipantSuccessionAvailable || room?.participants.length === 2)
            ? room?.participants.find(participant => participant.userId !== state.userId && participant.connection === 'online')
            : undefined
    const offered = room?.hostOffer?.targetUserId === state.userId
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
        const timer = window.setTimeout(
            () => setInviteCode(current => (current === inviteCode ? null : current)),
            Math.max(0, INVITE_LIFETIME_MS - (performance.now() - inviteCode.createdAt)),
        )
        return () => window.clearTimeout(timer)
    }, [inviteCode])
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
    const run = async (operation: ListeningOperation) => {
        setBusy(true)
        setError('')
        const friendInvite = operation.type === 'inviteFriendToRoom'
        const failed = (code: string) => {
            if (operation.type === 'create' && code === 'SUBSCRIPTION_REQUIRED') {
                setSubscriptionModalOpen(true)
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
                await desktopApi.system.writeClipboardText(result.invitation)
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
    const showIssue = issue && issue !== 'SUBSCRIPTION_REQUIRED' && !(issue === 'MOD_UNAVAILABLE' && showMusicWarning)
    const participationEnded = issue === 'ROOM_ENDED' || issue === 'ROOM_REMOVED'
    const activeCode =
        !roomFull && inviteCode && room && inviteCode.roomId === room.roomId && performance.now() - inviteCode.createdAt < INVITE_LIFETIME_MS
            ? inviteCode.code
            : null
    const copyCode = async () => {
        if (!activeCode || !inviteCode || performance.now() - inviteCode.createdAt >= INVITE_LIFETIME_MS) return run({ type: 'invite' })
        try {
            await desktopApi.system.writeClipboardText(activeCode)
        } catch {
            setError('UNAVAILABLE')
        }
    }
    const connecting = state.loading || state.connection === 'connecting'
    const connection = connecting ? 'connecting' : state.connection
    const lostRoomConnection = Boolean(room && !connected)
    const canJoin = !busy && !connecting && state.available && state.modReady && Boolean(invitation.trim())
    const subscriptionRequired = state.canCreateRoom === false
    const playbackStatus =
        connected && room?.status === 'open' && room.controller?.connection === 'online' ? (room.playback?.actual.status ?? 'waiting') : 'waiting'
    return (
        <PageLayout title={t('pages.joint.title')} titleDetail={room ? { label: t('pages.joint.ui.roomTitle') } : undefined} className={styles.page}>
            <Scrollbar className={styles.scrollArea} classNameInner={styles.scrollContent}>
                <div className={styles.content}>
                    {showMusicWarning && (
                        <div className={styles.notice} role="alert">
                            <MdWarningAmber aria-hidden="true" />
                            <p>{t('pages.joint.modRequired')}</p>
                        </div>
                    )}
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
                    <div className={styles.grid}>
                        <div className={styles.mainColumn}>
                            {!room ? (
                                <section className={styles.panel} aria-labelledby="listening-create-title">
                                    <div className={styles.sectionHeading}>
                                        <h2 id="listening-create-title">{t('pages.joint.ui.createTitle')}</h2>
                                        <p>{t(subscriptionRequired ? 'pages.joint.ui.subscriptionPromo' : 'pages.joint.ui.createDescription')}</p>
                                    </div>
                                    <Button
                                        variant="primary"
                                        size="sm"
                                        uppercase={false}
                                        icon={subscriptionRequired ? <MdOpenInNew /> : <MdAdd />}
                                        className={styles.primaryAction}
                                        disabled={!subscriptionRequired && (busy || connecting || !state.available || !state.modReady)}
                                        onClick={subscriptionRequired ? openSubscription : () => void run({ type: 'create' })}
                                    >
                                        {t(subscriptionRequired ? 'pages.joint.ui.buyOnBoosty' : 'pages.joint.create')}
                                    </Button>
                                </section>
                            ) : (
                                <>
                                    {offered && (
                                        <section className={styles.offer}>
                                            <p>{t('pages.joint.offerHint')}</p>
                                            <div className={styles.actions}>
                                                <Button
                                                    variant="primary"
                                                    size="sm"
                                                    uppercase={false}
                                                    disabled={busy || !connected || !state.modReady}
                                                    onClick={() => void run({ type: 'accept' })}
                                                >
                                                    {t('pages.joint.accept')}
                                                </Button>
                                                <Button
                                                    variant="secondary"
                                                    size="sm"
                                                    uppercase={false}
                                                    disabled={busy || !connected}
                                                    onClick={() => void run({ type: 'decline' })}
                                                >
                                                    {t('pages.joint.decline')}
                                                </Button>
                                            </div>
                                        </section>
                                    )}
                                    <section className={styles.panel} aria-labelledby="listening-participants-title">
                                        <div className={styles.sectionHeader}>
                                            <h2 id="listening-participants-title">{t('pages.joint.ui.participantsTitle')}</h2>
                                            <span className={styles.count}>
                                                {room.participants.length}
                                                {room.participantLimit !== undefined && ` / ${room.participantLimit}`}
                                            </span>
                                        </div>
                                        {connected && state.userId !== room.hostUserId && hostIsLoading(room) && (
                                            <p className={styles.hint} role="status">
                                                {t('pages.joint.ui.waitingForHostMusic')}
                                            </p>
                                        )}
                                        {room.status !== 'open' && (
                                            <p className={styles.hint} role="status">
                                                {t('pages.joint.roomStatus.' + room.status)}
                                            </p>
                                        )}
                                        {room.participantLimit !== undefined && room.participants.length > room.participantLimit && (
                                            <p className={styles.hint}>{t('pages.joint.ui.overCapacity')}</p>
                                        )}
                                        <ul className={styles.participants}>
                                            {room.participants.map((participant, index) => (
                                                <li key={participant.userId}>
                                                    <ParticipantStatus
                                                        participant={participant}
                                                        connected={connected}
                                                        playbackStatus={playbackStatus}
                                                    />
                                                    <ParticipantProfile
                                                        participant={participant}
                                                        index={index}
                                                        self={participant.userId === state.userId}
                                                    />
                                                    <ParticipantActions
                                                        participant={participant}
                                                        room={room}
                                                        userId={state.userId}
                                                        connected={connected}
                                                        busy={busy}
                                                        moderationAvailable={state.moderationAvailable === true}
                                                        roomOwnershipTransferAvailable={state.roomOwnershipTransferAvailable === true}
                                                        rttMs={
                                                            participant.userId === state.userId
                                                                ? (diagnostics?.rttMs ?? null)
                                                                : (participant.rttMs ?? null)
                                                        }
                                                        run={run}
                                                    />
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                    {owner && friendsEnabled && <RoomRequests disabled={busy || !connected || roomFull} />}
                                </>
                            )}
                        </div>
                        <aside className={styles.sidebar}>
                            {!room ? (
                                <form
                                    className={styles.panel}
                                    onSubmit={event => {
                                        event.preventDefault()
                                        if (canJoin) void run({ type: 'join', invitation })
                                    }}
                                >
                                    <div className={styles.sectionHeading}>
                                        <h2>{t('pages.joint.ui.joinTitle')}</h2>
                                        <p id="listening-invitation-hint">{t('pages.joint.ui.joinDescription')}</p>
                                    </div>
                                    <div className={styles.field}>
                                        <label htmlFor="listening-invitation">{t('pages.joint.invitation')}</label>
                                        <Input
                                            id="listening-invitation"
                                            aria-label={t('pages.joint.invitation')}
                                            size="sm"
                                            value={invitation}
                                            maxLength={64}
                                            placeholder="K7MP-4X9D-R2TW"
                                            autoCapitalize="characters"
                                            autoComplete="off"
                                            spellCheck={false}
                                            aria-describedby="listening-invitation-hint"
                                            onChange={event => setInvitation(event.target.value)}
                                        />
                                    </div>
                                    <Button type="submit" variant="primary" size="sm" uppercase={false} icon={<MdLogin />} disabled={!canJoin}>
                                        {t('pages.joint.join')}
                                    </Button>
                                </form>
                            ) : (
                                <section className={styles.panel} aria-label={t(owner ? 'pages.joint.ui.inviteTitle' : 'pages.joint.ui.roomTitle')}>
                                    <div className={styles.sectionHeader}>
                                        {owner && <h2>{t('pages.joint.ui.inviteTitle')}</h2>}
                                        <span className={styles.serviceStatus} data-connected={connected} role="status">
                                            <Badge
                                                variant={connected ? 'success' : 'neutral'}
                                                size="sm"
                                                uppercase={false}
                                                className={styles.statusBadge}
                                            >
                                                {t('pages.joint.connection.' + connection)}
                                            </Badge>
                                        </span>
                                    </div>
                                    {owner && (
                                        <>
                                            {roomFull && <p className={styles.hint}>{t('pages.joint.errors.ROOM_FULL')}</p>}
                                            <div className={styles.actions}>
                                                <Button
                                                    type="button"
                                                    variant="primary"
                                                    size="sm"
                                                    uppercase={false}
                                                    icon={activeCode ? <MdContentCopy /> : <MdLink />}
                                                    disabled={busy || !connected || roomFull}
                                                    onClick={() => void copyCode()}
                                                >
                                                    {t(activeCode ? 'pages.joint.copyInvite' : 'pages.joint.ui.createInvite')}
                                                </Button>
                                                {friendsEnabled && state.friendRoomsAvailable && room.status === 'open' && (
                                                    <RoomInviteMenu
                                                        key={room.roomId}
                                                        disabled={busy || !connected || roomFull}
                                                        participants={room.participants}
                                                        onInviteFriend={userId => run({ type: 'inviteFriendToRoom', roomId: room.roomId, userId })}
                                                    />
                                                )}
                                            </div>
                                            {activeCode && (
                                                <div className={styles.field}>
                                                    <Input size="sm" value={activeCode} readOnly aria-label={t('pages.joint.invitation')} />
                                                    <p className={styles.hint}>{t('pages.joint.ui.inviteLifetime')}</p>
                                                </div>
                                            )}
                                        </>
                                    )}
                                    <div className={styles.roomFooter}>
                                        {successor && (
                                            <Button
                                                variant="ghost"
                                                fullWidth
                                                size="sm"
                                                uppercase={false}
                                                icon={<MdLogout />}
                                                disabled={busy || !connected}
                                                onClick={() => void run({ type: 'leave', successorUserId: successor.userId })}
                                            >
                                                {t('pages.joint.leaveAndTransfer')}
                                            </Button>
                                        )}
                                        <Button
                                            variant="ghost"
                                            fullWidth={!owner}
                                            size={owner ? 'compact' : 'sm'}
                                            uppercase={false}
                                            className={styles.leaveButton}
                                            data-room-owner={owner}
                                            icon={<MdLogout />}
                                            disabled={busy || !connected}
                                            onClick={() => void run({ type: owner ? 'close' : 'leave' })}
                                        >
                                            {t(owner ? 'pages.joint.close' : 'pages.joint.leave')}
                                        </Button>
                                    </div>
                                </section>
                            )}
                            {diagnostics && (
                                <ListeningDiagnostics
                                    connection={connection}
                                    modReady={state.modReady}
                                    diagnostics={diagnostics}
                                    queue={room?.queue}
                                    participants={room?.participants}
                                    userId={state.userId}
                                />
                            )}
                        </aside>
                    </div>
                </div>
            </Scrollbar>
            <CustomModalPS
                isOpen={subscriptionModalOpen}
                onClose={() => setSubscriptionModalOpen(false)}
                title={t('pages.joint.ui.subscriptionModalTitle')}
                text={t('pages.joint.ui.subscriptionModalDescription')}
                buttons={[
                    { text: t('pages.joint.ui.buyOnBoosty'), onClick: openSubscription },
                    { text: t('pages.joint.ui.closeSubscriptionModal'), onClick: () => setSubscriptionModalOpen(false), variant: 'secondary' },
                ]}
            />
        </PageLayout>
    )
}
