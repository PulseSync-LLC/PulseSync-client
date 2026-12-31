import { MdOpenInNew } from 'react-icons/md'

import { desktopApi } from '@shared/desktop/desktopApi'
import { getStatus, getStatusColor } from '@shared/lib/userStatus'

import * as styles from '@widgets/userProfileModal/userProfileModal.module.scss'

import type UserInterface from '@entities/user/model/user.interface'
import type { CSSProperties } from 'react'

export default function UserStatus({ userProfile }: { userProfile: UserInterface }) {
    const { currentTrack, status } = userProfile
    const { text, detail } = getStatus(userProfile)
    const playing = status === 'online' && currentTrack?.status === 'playing'
    const label = detail ? `${text}${playing ? ': ' : ' '}${detail}` : text
    const style = { '--statusColorProfile': getStatusColor(userProfile, status !== 'online') } as CSSProperties
    const albumId = currentTrack?.albums?.[0]?.id

    if (!playing || currentTrack.trackSource === 'UGC' || !albumId || !currentTrack.realId) {
        return (
            <div className={styles.userStatusInfo} style={style}>
                <span>{label}</span>
            </div>
        )
    }

    return (
        <button
            type="button"
            className={styles.userStatusInfo}
            style={style}
            onClick={event => {
                event.stopPropagation()
                void desktopApi.system.openExternal(`yandexmusic://album/${encodeURIComponent(albumId)}/track/${currentTrack.realId}`)
            }}
        >
            <span>{label}</span>
            <MdOpenInNew size={16} aria-hidden="true" />
        </button>
    )
}
