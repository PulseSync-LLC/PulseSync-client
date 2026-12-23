import { useContext } from 'react'

import { useQuery } from '@apollo/client/react'
import { Avatar } from '@pulsesync/uikit/data-display'
import { useTranslation } from 'react-i18next'
import { PiCrownSimple } from 'react-icons/pi'

import getUserIdentityQuery from '@entities/user/api/getUserIdentity.query'
import UserContext from '@entities/user/model/context'
import { getAvatarMediaUrls } from '@shared/lib/mediaVariants'
import TooltipButton from '@shared/ui/tooltip_button'

import ParticipantActions from './ParticipantActions'
import ParticipantStatus from './ParticipantStatus'

import * as styles from '../joint.module.scss'

import type { ListeningParticipant } from '@common/listening/types'
import type { GetUserIdentityData } from '@entities/user/api/getUserIdentity.query'
import type { ComponentProps } from 'react'

interface ProfileProps {
    participant: ListeningParticipant
    index: number
    self: boolean
}

function useParticipantProfile({ participant, index, self }: ProfileProps) {
    const { t } = useTranslation()
    const { user } = useContext(UserContext)
    const ownProfile = participant.userId === user.id
    const { data } = useQuery<GetUserIdentityData>(getUserIdentityQuery, {
        variables: { id: participant.userId },
        skip: ownProfile,
        fetchPolicy: 'cache-first',
    })
    const profile = ownProfile ? user : data?.findUserById?.id === participant.userId ? data.findUserById : null
    const name =
        profile?.nickname?.trim() || profile?.username?.trim() || t(self ? 'pages.joint.you' : 'pages.joint.participant', { number: index + 1 })
    return { name, profile }
}

export function ParticipantName(props: ProfileProps) {
    return <>{useParticipantProfile(props).name}</>
}

type Props = Omit<ComponentProps<typeof ParticipantActions>, 'name'> & {
    index: number
    playbackStatus: ComponentProps<typeof ParticipantStatus>['playbackStatus']
}

export default function ParticipantProfile({ index, playbackStatus, ...actions }: Props) {
    const { t } = useTranslation()
    const { participant, userId, connected, room } = actions
    const self = participant.userId === userId
    const { name, profile } = useParticipantProfile({ participant, index, self })
    const avatar = getAvatarMediaUrls({ hash: profile?.avatarHash, ext: profile?.avatarType })
    const ownerOnly = participant.userId === room.ownerUserId && participant.userId !== room.hostUserId

    return (
        <li className={styles.participantRow}>
            <div className={styles.identity}>
                <Avatar
                    size="md"
                    shape="rounded"
                    className={styles.avatar}
                    src={avatar?.src}
                    srcSet={avatar?.srcSet}
                    sizes="56px"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    fallback={<span aria-hidden="true">{Array.from(name)[0]}</span>}
                />
                <TooltipButton as="span" side="top" className={styles.participantName} tooltipText={name}>
                    {name}
                </TooltipButton>
                {participant.role === 'host' && <PiCrownSimple className={styles.hostIcon} size={22} aria-hidden="true" />}
                {self && name !== t('pages.joint.you') && <span className={styles.self}>{t('pages.joint.you')}</span>}
            </div>
            <span className={styles.role}>
                {t(participant.role === 'host' ? 'pages.joint.host' : 'pages.joint.listener')}
                {ownerOnly && <> · {t('pages.joint.ui.owner')}</>}
            </span>
            <ParticipantStatus participant={participant} connected={connected} playbackStatus={playbackStatus} />
            <div className={styles.participantActions}>
                <ParticipantActions {...actions} name={name} />
            </div>
        </li>
    )
}
