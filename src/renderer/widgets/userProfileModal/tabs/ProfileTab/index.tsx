import React, { useContext } from 'react'

import { useTranslation } from 'react-i18next'
import { MdLockOutline } from 'react-icons/md'

import AuthorAddons from '@widgets/userProfileModal/tabs/ProfileTab/AuthorAddons'
import ErrorMessage from '@widgets/userProfileModal/tabs/ProfileTab/ErrorMessage'
import FriendButton from '@widgets/userProfileModal/tabs/ProfileTab/FriendButton'
import LoadingIndicator from '@widgets/userProfileModal/tabs/ProfileTab/LoadingIndicator'
import ProfileHeader from '@widgets/userProfileModal/tabs/ProfileTab/ProfileHeader'
import userContext from '@entities/user/model/context'

import * as styles from '@widgets/userProfileModal/userProfileModal.module.scss'

import type { UserProfile } from '@entities/user/model/user.interface'

interface ProfileTabProps {
    userProfile: UserProfile | null
    loading: boolean
    error: string | null
}

const ProfileTab: React.FC<ProfileTabProps> = ({ userProfile, loading, error }) => {
    const { user } = useContext(userContext)
    const { t } = useTranslation()

    if (loading) {
        return <LoadingIndicator />
    }
    if (error) {
        return <ErrorMessage message={t('profile.errors.withMessage', { message: error })} />
    }
    if (!userProfile?.id || userProfile.id === '-1') {
        return <ErrorMessage message={t('profile.errors.userNotFound')} />
    }

    const relationship = <FriendButton userProfile={userProfile} user={user} />
    if (userProfile.profileClosed) {
        return (
            <section className={styles.closedProfile}>
                <span className={styles.closedIcon} aria-hidden="true">
                    <MdLockOutline size={36} />
                </span>
                <div>
                    <h2>{userProfile.nickname || userProfile.username}</h2>
                    <span>@{userProfile.username}</span>
                </div>
                <p>{t('profile.closed')}</p>
                {relationship}
            </section>
        )
    }

    return (
        <>
            <ProfileHeader userProfile={userProfile}>{relationship}</ProfileHeader>
            {userProfile.canViewProfileAddons && <AuthorAddons key={userProfile.id} userId={userProfile.id} />}
        </>
    )
}

export default ProfileTab
