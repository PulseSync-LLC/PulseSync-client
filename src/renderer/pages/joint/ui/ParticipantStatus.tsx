import { useTranslation } from 'react-i18next'
import { MdCircle, MdPauseCircleOutline, MdSync, MdWarningAmber, MdWifiOff } from 'react-icons/md'

import * as styles from '../joint.module.scss'

import type { ListeningActual, ListeningParticipant } from '@common/listening/types'

interface Props {
    participant: ListeningParticipant
    connected: boolean
    playbackStatus: ListeningActual['status'] | 'waiting'
}

const statusIcons = {
    reconnecting: MdWifiOff,
    unavailable: MdWarningAmber,
    paused: MdPauseCircleOutline,
    playing: MdCircle,
    waiting: MdSync,
    suspended: MdPauseCircleOutline,
    buffering: MdSync,
}

export default function ParticipantStatus({ participant, connected, playbackStatus }: Props) {
    const { t } = useTranslation()
    const disconnected = !connected || participant.connection === 'reconnecting'
    const status = disconnected ? 'reconnecting' : participant.following === 'following' ? playbackStatus : participant.following
    const Icon = statusIcons[status]
    const indicator = <Icon size={status === 'playing' ? 10 : 18} aria-hidden="true" />

    let label = 'pages.joint.following.' + participant.following
    if (disconnected) label = 'pages.joint.ui.reconnecting'
    else if (status === 'unavailable' && participant.reason) label = 'pages.joint.reasons.' + participant.reason
    else if (participant.following === 'following' && playbackStatus !== 'playing') label = 'pages.joint.ui.playback.' + playbackStatus

    return (
        <>
            <span className={styles.rowIndicator} data-status={status}>
                {indicator}
            </span>
            <span className={styles.participantStatus} data-status={status}>
                {indicator}
                <span>{t(label)}</span>
            </span>
        </>
    )
}
