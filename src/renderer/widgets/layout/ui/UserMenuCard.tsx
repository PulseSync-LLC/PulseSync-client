import React from 'react'

import { motion } from 'framer-motion'
import { useNavigate } from 'react-router'

import { useFriends } from '@app/providers/FriendsProvider'
import { useModalContext } from '@app/providers/modal'
import { getUserBadgesWithSubscription } from '@entities/user/lib/userBadges'
import { getProfileSlug } from '@shared/lib/profileSlug'
import { staticAsset } from '@shared/lib/staticAssets'
import ProgressBar from '@shared/ui/ProgressBar'
import { Avatar, Banner } from '@shared/ui/PSUI/Image'
import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from '@widgets/layout/header.module.scss'

import type { HttpUploadProgress } from '@common/http/types'
import type UserInterface from '@entities/user/model/user.interface'
import type { TFunction } from 'i18next'

type Props = {
    avatarInputRef: React.RefObject<HTMLInputElement | null>
    avatarProgress: HttpUploadProgress | null
    bannerInputRef: React.RefObject<HTMLInputElement | null>
    bannerProgress: HttpUploadProgress | null
    isOpen: boolean
    logout: () => void
    onClose: () => void
    t: TFunction
    user: UserInterface
}

export default function UserMenuCard({ avatarInputRef, avatarProgress, bannerInputRef, bannerProgress, isOpen, logout, onClose, t, user }: Props) {
    const navigate = useNavigate()
    const { available: friendsEnabled } = useFriends()
    const { Modals, openModal } = useModalContext()
    const profileSlug = getProfileSlug(user)
    const visibleBadges = getUserBadgesWithSubscription(user)

    return (
        <motion.div
            className={styles.user_menu}
            initial={{ opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
        >
            <div className={styles.user_info}>
                <div className={styles.user_banner}>
                    <Banner className={styles.banner_image} hash={user.bannerHash} ext={user.bannerType} sizes="280px" alt="" allowAnimate={isOpen} />
                    <div className={styles.banner_gradient} />
                    {bannerProgress && (
                        <ProgressBar
                            className={styles.banner_overlay}
                            label={t('header.uploadBanner')}
                            value={bannerProgress.total ? bannerProgress.loaded : null}
                            max={bannerProgress.total}
                        />
                    )}
                    <div className={styles.hoverUpload} onClick={() => bannerInputRef.current!.showPicker()}>
                        {t('header.uploadBanner')}
                    </div>
                    <div className={styles.badges_container}>
                        {visibleBadges.length > 0 &&
                            visibleBadges
                                .toSorted((a, b) => (b.level ?? 0) - (a.level ?? 0))
                                .map(badge => (
                                    <TooltipButton tooltipText={badge.name} side="bottom" key={badge.uuid || badge.type}>
                                        <div className={styles.badge}>
                                            <img src={staticAsset(`assets/badges/${badge.type}.svg`)} alt={badge.type} />
                                        </div>
                                    </TooltipButton>
                                ))}
                    </div>
                </div>
                <div className={styles.user_avatar}>
                    <Avatar
                        className={styles.avatar}
                        hash={user.avatarHash}
                        ext={user.avatarType}
                        sizes="72px"
                        alt="card_avatar"
                        allowAnimate={isOpen}
                    />
                    {avatarProgress && (
                        <ProgressBar
                            className={styles.overlay}
                            label={t('header.uploadAvatar')}
                            value={avatarProgress.total ? avatarProgress.loaded : null}
                            max={avatarProgress.total}
                            radial
                        />
                    )}
                    <div className={styles.hoverUpload} onClick={() => avatarInputRef.current!.showPicker()}>
                        {t('header.uploadAvatar')}
                    </div>
                    <div className={styles.status}>
                        <div className={styles.dot}></div>
                    </div>
                </div>
                <div className={styles.user_details}>
                    <div className={styles.user_info}>
                        <div
                            onClick={() => {
                                openModal(Modals.USER_PROFILE, { profileName: profileSlug })
                                onClose()
                            }}
                            key={user.username}
                            className={styles.username}
                        >
                            {user.nickname || user.username}
                        </div>
                        <div className={styles.usertag}>@{user.username}</div>
                    </div>
                </div>
            </div>
            <div className={styles.user_menu_buttons}>
                <button
                    onClick={() => {
                        openModal(Modals.USER_PROFILE, { profileName: profileSlug })
                        onClose()
                    }}
                    key={user.id}
                    className={styles.menu_button}
                >
                    {t('header.myProfile')}
                </button>
                {friendsEnabled && (
                    <button
                        type="button"
                        className={styles.menu_button}
                        onClick={() => {
                            onClose()
                            void navigate('/friends')
                        }}
                    >
                        {t('header.friends')}
                    </button>
                )}
                <button
                    type="button"
                    className={styles.menu_button}
                    disabled={user.id === '-1'}
                    onClick={() => {
                        openModal(Modals.SETTINGS, { activeSection: 'profile' })
                        onClose()
                    }}
                >
                    {t('profile.tabs.settings')}
                </button>
                <button
                    className={styles.menu_button}
                    onClick={() => {
                        logout()
                        onClose()
                    }}
                >
                    {t('header.logout')}
                </button>
            </div>
        </motion.div>
    )
}
