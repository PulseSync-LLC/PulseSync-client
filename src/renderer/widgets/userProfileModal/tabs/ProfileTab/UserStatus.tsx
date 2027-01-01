import { useTranslation } from 'react-i18next'
import { LuArrowUpRight, LuAudioLines } from 'react-icons/lu'

import { desktopApi } from '@shared/desktop/desktopApi'
import { getPlayingTrack, getStatus, getStatusColor } from '@shared/lib/userStatus'

import * as styles from '@widgets/userProfileModal/userProfileModal.module.scss'

import type { UserProfile } from '@entities/user/model/user.interface'
import type { CSSProperties } from 'react'

export default function UserStatus({ userProfile }: { userProfile: UserProfile }) {
    const { t } = useTranslation()
    const currentTrack = getPlayingTrack(userProfile)
    const style = { '--statusColorProfile': getStatusColor(userProfile, !currentTrack && userProfile.status !== 'online') } as CSSProperties

    if (!currentTrack) {
        if (!userProfile.status || userProfile.profileClosed) return null
        const { text, detail } = getStatus(userProfile)
        return (
            <div className={styles.presence} style={style}>
                <span>{detail ? `${text} ${detail}` : text}</span>
            </div>
        )
    }

    const title = currentTrack.title?.trim()
    const artists = currentTrack.artists
        ?.map(artist => artist.name)
        .filter(Boolean)
        .join(', ')
    const albumId = currentTrack.albums?.[0]?.id
    const track = (
        <>
            <LuAudioLines className={styles.equalizer} size={16} role="img" aria-label={t('userStatus.listening')} />
            <span>
                <strong>{title || artists || t('userStatus.listening')}</strong>
                {title && artists && <span className={styles.artists}> · {artists}</span>}
            </span>
        </>
    )

    if (currentTrack.trackSource === 'UGC' || !albumId || !currentTrack.realId) {
        return (
            <div className={styles.track} style={style}>
                {track}
            </div>
        )
    }

    return (
        <button
            type="button"
            className={styles.track}
            style={style}
            aria-description={t('pages.friends.openTrack')}
            onClick={event => {
                event.stopPropagation()
                void desktopApi.system.openExternal(`yandexmusic://album/${encodeURIComponent(albumId)}/track/${currentTrack.realId}`)
            }}
        >
            {track}
            <LuArrowUpRight className={styles.openTrack} size={14} aria-hidden="true" />
        </button>
    )
}
