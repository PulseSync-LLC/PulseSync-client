import { type ReactNode, useEffect, useState } from 'react'

import { Button, IconButton } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { MdAccessTime, MdClose, MdContentCopy, MdLink, MdLogout } from 'react-icons/md'

import { hostIsLoading } from '@common/listening/playback'
import { useFriends } from '@app/providers/FriendsProvider'
import { useListening } from '@app/providers/ListeningProvider'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import TooltipButton from '@shared/ui/tooltip_button'

import ListeningLayout from './ListeningLayout'
import ParticipantProfile, { ParticipantName } from './ParticipantProfile'
import RoomActionMenu from './RoomActionMenu'
import RoomInviteMenu from './RoomInviteMenu'
import RoomPlayback from './RoomPlayback'
import RoomRequests from './RoomRequests'

import * as styles from '../joint.module.scss'

import type { ListeningOperation, ListeningRoom } from '@common/listening/types'

interface Props {
    room: ListeningRoom
    busy: boolean
    roomFull: boolean
    run: (operation: ListeningOperation) => Promise<boolean>
    inviteCode?: string
    expiresAt: number | null
    copyCode: () => Promise<void>
    children: ReactNode
}

function InviteLifetime({ expiresAt }: { expiresAt: number }) {
    const { t } = useTranslation()
    const [minutes, setMinutes] = useState(() => Math.ceil((expiresAt - performance.now()) / 60000))
    useEffect(() => {
        if (minutes <= 1) return
        const tick = window.setTimeout(
            () => setMinutes(Math.ceil((expiresAt - performance.now()) / 60000)),
            Math.ceil(expiresAt - performance.now() - (minutes - 1) * 60000) + 1,
        )
        return () => window.clearTimeout(tick)
    }, [expiresAt, minutes])
    return (
        <span className={styles.lifetime}>
            <MdAccessTime aria-hidden="true" size={18} />
            {t('pages.joint.ui.timeLeft', { count: minutes })}
        </span>
    )
}

export default function ActiveRoom({ room, busy, roomFull, run, inviteCode, expiresAt, copyCode, children }: Props) {
    const { t } = useTranslation()
    const state = useListening()
    const { available: friendsEnabled } = useFriends()
    const [exitAction, setExitAction] = useState<'leave' | 'close' | null>(null)
    const [successorId, setSuccessorId] = useState('')
    const { userId } = state
    const owner = room.ownerUserId === userId
    const connected = state.connection === 'connected'
    const disabled = busy || !connected
    const canInviteFriends = friendsEnabled && state.friendRoomsAvailable && room.status === 'open'
    const hostIndex = room.participants.findIndex(member => member.userId === room.hostUserId)
    const host = room.participants[hostIndex]
    const playback =
        connected && room.status === 'open' && room.controller?.connection === 'online'
            ? hostIsLoading(room)
                ? 'buffering'
                : (room.playback?.actual.status ?? 'waiting')
            : 'waiting'
    const playbackLabel = t('pages.joint.ui.playback.' + playback)
    const item = room.queue.items.find(entry => entry.itemId === room.playback?.actual.itemId)
    const successors =
        owner && state.ownerSuccessionAvailable && (state.multiParticipantSuccessionAvailable || room.participants.length === 2)
            ? room.participants.filter(member => member.userId !== userId && member.connection === 'online')
            : []
    const transfer = exitAction === 'leave'
    const canConfirm = owner && !disabled && (!transfer || successors.some(member => member.userId === successorId))
    const closeLabel = t(room.participants.length > 1 ? 'pages.joint.ui.closeForAll' : 'pages.joint.close')
    const inviteLabel = t(inviteCode ? 'pages.joint.copyInvite' : 'pages.joint.ui.createAndCopy')

    function leave() {
        if (!owner) {
            void run({ type: 'leave' })
        } else if (successors.length) {
            setSuccessorId(successors[0].userId)
            setExitAction('leave')
        } else {
            setExitAction('close')
        }
    }

    return (
        <>
            <ListeningLayout
                title={playbackLabel}
                nowPlaying={
                    playback !== 'waiting' &&
                    item &&
                    room.playback && (
                        <RoomPlayback
                            trackId={item.trackId}
                            status={playback}
                            label={playbackLabel}
                            actual={room.playback.actual}
                            ageMs={room.serverNowMs - room.playback.anchorServerMs + (state.diagnostics?.snapshotAgeMs ?? 0)}
                        />
                    )
                }
                detail={
                    host && (
                        <>
                            {t('pages.joint.ui.hostLabel')} — <ParticipantName participant={host} index={hostIndex} self={host.userId === userId} />
                        </>
                    )
                }
                actions={
                    owner && (
                        <>
                            {canInviteFriends && (
                                <RoomInviteMenu
                                    disabled={disabled || roomFull}
                                    participants={room.participants}
                                    onInviteFriend={id => run({ type: 'inviteFriendToRoom', roomId: room.roomId, userId: id })}
                                />
                            )}
                            <RoomActionMenu
                                header
                                label={t('pages.joint.ui.roomActions')}
                                items={[
                                    {
                                        key: 'code',
                                        icon: <MdContentCopy />,
                                        label: inviteLabel,
                                        disabled: disabled || roomFull,
                                        onClick: () => void copyCode(),
                                    },
                                    {
                                        key: 'close',
                                        icon: <MdClose />,
                                        label: closeLabel,
                                        disabled,
                                        danger: true,
                                        onClick: () => setExitAction('close'),
                                    },
                                ]}
                            />
                        </>
                    )
                }
                tools={
                    owner &&
                    !roomFull &&
                    (inviteCode && expiresAt ? (
                        <div className={styles.code}>
                            <MdLink aria-hidden="true" size={22} />
                            <strong>{t('pages.joint.ui.roomCode')}</strong>
                            <span className={styles.codeValue}>{inviteCode}</span>
                            <TooltipButton as="span" side="top" tooltipText={inviteLabel}>
                                <IconButton
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    aria-label={inviteLabel}
                                    disabled={disabled}
                                    onClick={() => void copyCode()}
                                >
                                    <MdContentCopy size={18} aria-hidden="true" />
                                </IconButton>
                            </TooltipButton>
                            <InviteLifetime key={expiresAt} expiresAt={expiresAt} />
                        </div>
                    ) : (
                        <Button
                            className={canInviteFriends ? styles.copyCode : styles.createCode}
                            size="sm"
                            variant={canInviteFriends ? 'ghost' : 'primary'}
                            uppercase={false}
                            disabled={disabled}
                            icon={<MdLink />}
                            onClick={() => void copyCode()}
                        >
                            {t('pages.joint.copyInvite')}
                        </Button>
                    ))
                }
                footerAction={
                    <Button
                        size="sm"
                        variant="ghost"
                        uppercase={false}
                        icon={<MdLogout />}
                        className={styles.leaveButton}
                        disabled={disabled}
                        onClick={leave}
                    >
                        {owner && !successors.length ? closeLabel : t('pages.joint.ui.exit')}
                    </Button>
                }
            >
                {children}
                {room.hostOffer?.targetUserId === userId && (
                    <section className={styles.offer}>
                        <p>{t('pages.joint.offerHint')}</p>
                        <div className={styles.actions}>
                            <Button
                                variant="primary"
                                size="sm"
                                uppercase={false}
                                disabled={disabled || !state.modReady}
                                onClick={() => void run({ type: 'accept' })}
                            >
                                {t('pages.joint.accept')}
                            </Button>
                            <Button variant="secondary" size="sm" uppercase={false} disabled={disabled} onClick={() => void run({ type: 'decline' })}>
                                {t('pages.joint.decline')}
                            </Button>
                        </div>
                    </section>
                )}
                {owner && friendsEnabled && <RoomRequests disabled={disabled || roomFull} />}
                <section className={styles.members} aria-labelledby="listening-participants-title">
                    <div className={styles.sectionHeader}>
                        <h2 id="listening-participants-title">{t('pages.joint.ui.participantsTitle')}</h2>
                        <span className={styles.count}>
                            {room.participants.length}
                            {room.participantLimit !== undefined && ` / ${room.participantLimit}`}
                        </span>
                        {roomFull && (
                            <span className={styles.hint} role="status">
                                {t(
                                    room.participantLimit !== undefined && room.participants.length > room.participantLimit
                                        ? 'pages.joint.ui.overCapacity'
                                        : 'pages.joint.errors.ROOM_FULL',
                                )}
                            </span>
                        )}
                    </div>
                    {connected && userId !== room.hostUserId && playback === 'buffering' && (
                        <p className={styles.hint} role="status">
                            {t('pages.joint.ui.waitingForHostMusic')}
                        </p>
                    )}
                    {room.status !== 'open' && (
                        <p className={styles.hint} role="status">
                            {t('pages.joint.roomStatus.' + room.status)}
                        </p>
                    )}
                    <ul className={styles.memberList}>
                        {room.participants.map((participant, index) => (
                            <ParticipantProfile
                                key={participant.userId}
                                participant={participant}
                                index={index}
                                room={room}
                                userId={userId}
                                connected={connected}
                                busy={busy}
                                playbackStatus={playback}
                                moderationAvailable={state.moderationAvailable === true}
                                roomOwnershipTransferAvailable={state.roomOwnershipTransferAvailable === true}
                                run={run}
                            />
                        ))}
                    </ul>
                </section>
            </ListeningLayout>
            <CustomModalPS
                isOpen={owner && exitAction !== null}
                onClose={() => setExitAction(null)}
                title={transfer ? t('pages.joint.leaveAndTransfer') : closeLabel}
                text={transfer ? t('pages.joint.ui.chooseSuccessor') : t('pages.joint.ui.confirmClose')}
                buttons={[
                    { text: t('common.cancel'), variant: 'secondary', initialFocus: true, onClick: () => setExitAction(null) },
                    {
                        text: transfer ? t('pages.joint.leaveAndTransfer') : closeLabel,
                        variant: transfer ? 'primary' : 'danger',
                        disabled: !canConfirm,
                        onClick: () => {
                            if (!canConfirm) return
                            setExitAction(null)
                            void run(transfer ? { type: 'leave', successorUserId: successorId } : { type: 'close' })
                        },
                    },
                ]}
            >
                {transfer && (
                    <div className={styles.successors}>
                        {successors.map(member => (
                            <label key={member.userId}>
                                <input
                                    type="radio"
                                    name="successor"
                                    value={member.userId}
                                    checked={member.userId === successorId}
                                    onChange={() => setSuccessorId(member.userId)}
                                />
                                <ParticipantName participant={member} index={room.participants.indexOf(member)} self={false} />
                            </label>
                        ))}
                        {!successors.length && <span role="alert">{t('pages.joint.ui.noSuccessor')}</span>}
                    </div>
                )}
            </CustomModalPS>
        </>
    )
}
