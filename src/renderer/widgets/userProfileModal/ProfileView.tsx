import { useContext, useMemo, useState } from 'react'

import { useQuery } from '@apollo/client/react'
import { useTranslation } from 'react-i18next'

import ProfileTab from '@widgets/userProfileModal/tabs/ProfileTab'
import getMeProfileQuery from '@entities/user/api/getMeProfile.query'
import getUserProfileQuery from '@entities/user/api/getUserProfile.query'
import userContext from '@entities/user/model/context'
import { isProfileSlugForUser } from '@shared/lib/profileSlug'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'

import * as styles from '@widgets/userProfileModal/profileView.module.scss'

import type { UserProfile } from '@entities/user/model/user.interface'

type ProfileViewProps = {
    profileName: string
}

export default function ProfileView({ profileName }: ProfileViewProps) {
    const { user, socketConnected } = useContext(userContext)
    const { t } = useTranslation()

    // Keep an open profile bound to its owner if a rename arrives over the socket before the mutation returns.
    const [isSelf] = useState(() => isProfileSlugForUser(profileName, user))
    const { data, loading, error } = useQuery<{ getMeProfile?: UserProfile | null; findUserByName?: UserProfile | null }>(
        isSelf ? getMeProfileQuery : getUserProfileQuery,
        {
            variables: isSelf ? undefined : { name: profileName },
            fetchPolicy: 'no-cache',
            context: { queryDeduplication: false },
            skip: !profileName,
        },
    )
    const payload = (isSelf ? data?.getMeProfile : data?.findUserByName) ?? null
    const userProfile = useMemo(() => {
        if (!payload || user.id === '-1' || payload.id !== user.id) return payload

        const liveStatus = socketConnected ? 'online' : user.status || payload.status
        const liveLastOnline = user.lastOnline || payload.lastOnline

        return {
            ...payload,
            username: user.username || payload.username,
            nickname: user.nickname || payload.nickname,
            avatarHash: user.avatarHash || payload.avatarHash,
            avatarType: user.avatarType || payload.avatarType,
            bannerHash: user.bannerHash || payload.bannerHash,
            bannerType: user.bannerType || payload.bannerType,
            badges: Array.isArray(user.badges) ? user.badges : payload.badges,
            status: liveStatus,
            lastOnline: liveLastOnline,
            currentTrack: user.currentTrack ?? payload.currentTrack,
            subscription: user.subscription ?? payload.subscription ?? null,
            hasSupporterBadge: user.hasSupporterBadge,
            active: user.active,
        }
    }, [payload, socketConnected, user])

    return (
        <Scrollbar className={styles.scrollArea} classNameInner={styles.scrollAreaInner}>
            <div className={styles.content} data-closed={userProfile?.profileClosed}>
                <ProfileTab
                    userProfile={userProfile}
                    loading={loading && !userProfile}
                    error={error ? error.message || t('profile.errors.loadFailed') : null}
                />
            </div>
        </Scrollbar>
    )
}
