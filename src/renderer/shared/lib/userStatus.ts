import { t } from '@app/i18n'
import { timeAgo } from '@shared/lib/utils'

import type { PublicUser } from '@entities/user/model/user.interface'

export const getPlayingTrack = (user: PublicUser) => {
    if (user.profileClosed || (user.status !== null && user.status !== 'online')) return null
    return user.currentTrack?.status === 'playing' ? user.currentTrack : null
}

export const getStatusColor = (user: PublicUser, dark = false): string => {
    if (getPlayingTrack(user)) {
        return dark ? '#202F16' : '#A8FF66'
    }
    if (user.status === 'online') {
        return dark ? '#224D57' : '#66E3FF'
    }
    return dark ? '#9DA8CE' : '#434B61'
}

export const getStatus = (user: PublicUser): { text: string; detail: string } => {
    if (user.profileClosed) return { text: t('profile.closed'), detail: '' }
    const track = getPlayingTrack(user)
    if (track) {
        const artists = track.artists?.map(a => a.name).join(', ')
        return {
            text: t('userStatus.listening'),
            detail: [track.title, artists].filter(Boolean).join(' - '),
        }
    }
    if (!user.status) return { text: t('profile.statusHidden'), detail: '' }
    if (user.status === 'online') {
        return {
            text: t('userStatus.online'),
            detail: '',
        }
    }
    if (user.lastOnline) {
        return { text: t('userStatus.offline'), detail: `${timeAgo(Number(user.lastOnline))}` }
    }
    return {
        text: t('userStatus.offline'),
        detail: `💤`,
    }
}
