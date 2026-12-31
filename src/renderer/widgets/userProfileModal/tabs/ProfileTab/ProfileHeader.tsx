import React, { useEffect, useMemo, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'

import UserStatus from '@widgets/userProfileModal/tabs/ProfileTab/UserStatus'
import { getUserBadgesWithSubscription } from '@entities/user/lib/userBadges'
import { staticAsset } from '@shared/lib/staticAssets'
import { Avatar, Banner } from '@shared/ui/PSUI/Image'
import TooltipButton from '@shared/ui/tooltip_button'

import * as scrollbarStyles from '@shared/ui/PSUI/Scrollbar/Scrollbar.module.scss'
import * as styles from '@widgets/userProfileModal/userProfileModal.module.scss'

import type UserInterface from '@entities/user/model/user.interface'

interface ProfileHeaderProps {
    userProfile: UserInterface
    children?: React.ReactNode
}

const ProfileHeader: React.FC<ProfileHeaderProps> = ({ userProfile, children }) => {
    const { t, i18n } = useTranslation()
    const headerRef = useRef<HTMLDivElement>(null)
    const [allowAnimate, setAllowAnimate] = useState(true)
    const visibleBadges = useMemo(() => getUserBadgesWithSubscription(userProfile), [userProfile])

    useEffect(() => {
        const threshold = 380
        const header = headerRef.current
        if (!header) return

        const getScrollContainer = () => {
            let current: HTMLElement | null = header.parentElement
            while (current) {
                if (current.classList.contains(scrollbarStyles.scrollContent)) {
                    return current
                }
                current = current.parentElement
            }

            return null
        }

        const scrollContainer = getScrollContainer()
        const useWindowScroll = !scrollContainer

        const updateAllowAnimate = () => {
            const scrollTop = useWindowScroll
                ? window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0
                : (scrollContainer?.scrollTop ?? 0)

            setAllowAnimate(scrollTop < threshold)
        }

        updateAllowAnimate()

        if (useWindowScroll) {
            window.addEventListener('scroll', updateAllowAnimate, { passive: true })
            return () => {
                window.removeEventListener('scroll', updateAllowAnimate)
            }
        }

        scrollContainer?.addEventListener('scroll', updateAllowAnimate, { passive: true })
        return () => {
            scrollContainer?.removeEventListener('scroll', updateAllowAnimate)
        }
    }, [])

    return (
        <div className={styles.bannerBackground} ref={headerRef}>
            <Banner
                className={styles.bannerImage}
                hash={userProfile.bannerHash}
                ext={userProfile.bannerType}
                sizes="(max-width: 1024px) 100vw, 1010px"
                alt=""
                allowAnimate={allowAnimate}
            />
            <div className={styles.bannerGradient} />
            <div className={styles.profileMetaContainer}>
                <div className={styles.userImage}>
                    <Avatar
                        className={styles.avatarWrapper}
                        hash={userProfile.avatarHash}
                        ext={userProfile.avatarType}
                        sizes="84px"
                        alt="Avatar"
                        width="84"
                        height="84"
                        allowAnimate={allowAnimate}
                    />
                    <div className={styles.userInfo}>
                        <div className={styles.dateCreate}>
                            <div className={styles.dateCreate}>
                                {new Date(userProfile.createdAt) <= new Date(2025, 0, 17) ? (
                                    <TooltipButton
                                        styleComponent={{
                                            padding: 0,
                                            background: 'transparent',
                                        }}
                                        tooltipText={
                                            <div className={styles.dateCreateTooltip}>
                                                {new Date(userProfile.createdAt).toLocaleString(i18n.language, {
                                                    year: 'numeric',
                                                    month: 'long',
                                                    day: 'numeric',
                                                    hour: '2-digit',
                                                    minute: '2-digit',
                                                    second: '2-digit',
                                                })}
                                            </div>
                                        }
                                        side="top"
                                    >
                                        {t('profile.sinceBeginning')}
                                    </TooltipButton>
                                ) : (
                                    <TooltipButton
                                        styleComponent={{
                                            padding: 0,
                                            background: 'transparent',
                                        }}
                                        tooltipText={
                                            <div className={styles.dateCreateTooltip}>
                                                {new Date(userProfile.createdAt).toLocaleString(i18n.language, {
                                                    year: 'numeric',
                                                    month: 'long',
                                                    day: 'numeric',
                                                    hour: '2-digit',
                                                    minute: '2-digit',
                                                    second: '2-digit',
                                                })}
                                            </div>
                                        }
                                        side="top"
                                    >
                                        {t('profile.registrationDate')}{' '}
                                        {new Date(userProfile.createdAt).toLocaleDateString(i18n.language, {
                                            month: 'long',
                                            year: 'numeric',
                                        })}
                                    </TooltipButton>
                                )}
                            </div>
                        </div>
                        <div className={styles.userName}>
                            {userProfile.nickname || t('profile.noNickname')}
                            {visibleBadges.length > 0 && (
                                <div className={styles.userBadges}>
                                    {visibleBadges
                                        .sort((a, b) => (b.level ?? 0) - (a.level ?? 0))
                                        .map(badge => (
                                            <TooltipButton
                                                tooltipText={badge.name}
                                                side="top"
                                                className={styles.badge}
                                                key={badge.uuid || badge.type}
                                            >
                                                <img src={staticAsset(`assets/badges/${badge.type}.svg`)} alt={badge.type} />
                                            </TooltipButton>
                                        ))}
                                </div>
                            )}
                        </div>
                        <div className={styles.userUsername}>@{userProfile.username}</div>
                    </div>
                    <UserStatus userProfile={userProfile} />
                </div>
                <div className={styles.userButtons}>{children}</div>
            </div>
        </div>
    )
}

export default ProfileHeader
