import React, { useContext } from 'react'

import { useTranslation } from 'react-i18next'

import AuthorAddons from '@widgets/userProfileModal/tabs/ProfileTab/AuthorAddons'
import ErrorMessage from '@widgets/userProfileModal/tabs/ProfileTab/ErrorMessage'
import FriendButton from '@widgets/userProfileModal/tabs/ProfileTab/FriendButton'
import LoadingIndicator from '@widgets/userProfileModal/tabs/ProfileTab/LoadingIndicator'
import ProfileHeader from '@widgets/userProfileModal/tabs/ProfileTab/ProfileHeader'
import UserStatus from '@widgets/userProfileModal/tabs/ProfileTab/UserStatus'
import userContext from '@entities/user/model/context'

import type UserInterface from '@entities/user/model/user.interface'

interface ProfileTabProps {
    userProfile: UserInterface | null
    loading: boolean
    error: string | null
    profileName: string
}

const ProfileTab: React.FC<ProfileTabProps> = ({ userProfile, loading, error, profileName }) => {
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

    return (
        <>
            <UserStatus userProfile={userProfile} />
            <ProfileHeader userProfile={userProfile}>
                <FriendButton userProfile={userProfile} user={user} profileName={profileName} />
            </ProfileHeader>
            <AuthorAddons key={userProfile.id} userId={userProfile.id} />
        </>
    )
}

export default ProfileTab
