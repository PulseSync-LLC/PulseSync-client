import React, { useEffect, useMemo, useRef, useState } from 'react'

import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { MdHeadphones, MdLockOutline, MdNightsStay, MdPower, MdPowerOff } from 'react-icons/md'

import { getUserBadgesWithSubscription } from '@entities/user/lib/userBadges'
import { getProfileSlug } from '@shared/lib/profileSlug'
import { staticAsset } from '@shared/lib/staticAssets'
import { getPlayingTrack, getStatus, getStatusColor } from '@shared/lib/userStatus'
import { Avatar, Banner } from '@shared/ui/PSUI/Image'
import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from '@entities/user/ui/userCardV2/userCard.module.scss'

import type { PublicUser } from '@entities/user/model/user.interface'

interface UserCardProps {
    user: PublicUser
    onClick: (profileSlug: string) => void
    animationsEnabledRef: React.MutableRefObject<boolean>
    scrollDirectionRef: React.MutableRefObject<'up' | 'down'>
    eagerVisible?: boolean
}

type VisibilityState = {
    isIntersecting: boolean
    shouldAnimate: boolean
    entryDirection: 'up' | 'down'
}

const useIntersectionObserver = (
    ref: React.RefObject<HTMLElement | null>,
    animationsEnabledRef: React.MutableRefObject<boolean>,
    scrollDirectionRef: React.MutableRefObject<'up' | 'down'>,
    eagerVisible: boolean,
    options?: IntersectionObserverInit,
) => {
    const [visibilityState, setVisibilityState] = useState<VisibilityState>({
        isIntersecting: eagerVisible,
        shouldAnimate: animationsEnabledRef.current,
        entryDirection: scrollDirectionRef.current,
    })

    useEffect(() => {
        if (eagerVisible) {
            setVisibilityState({
                isIntersecting: true,
                shouldAnimate: animationsEnabledRef.current,
                entryDirection: scrollDirectionRef.current,
            })
            return
        }

        if (!ref.current) return

        const obs = new IntersectionObserver(
            ([entry]) => {
                setVisibilityState(prevState => {
                    if (entry.isIntersecting) {
                        const nextState = {
                            isIntersecting: true,
                            shouldAnimate: animationsEnabledRef.current,
                            entryDirection: scrollDirectionRef.current,
                        }

                        if (
                            prevState.isIntersecting === nextState.isIntersecting &&
                            prevState.shouldAnimate === nextState.shouldAnimate &&
                            prevState.entryDirection === nextState.entryDirection
                        ) {
                            return prevState
                        }

                        return nextState
                    }

                    if (!prevState.isIntersecting) return prevState

                    return {
                        ...prevState,
                        isIntersecting: false,
                    }
                })
            },
            {
                ...options,
                rootMargin: '50%',
            },
        )
        obs.observe(ref.current)
        return () => obs.disconnect()
    }, [animationsEnabledRef, eagerVisible, options, ref, scrollDirectionRef])

    return visibilityState
}

const isInactive = (lastOnline?: number) => {
    if (!lastOnline) return false
    const date = new Date(lastOnline)
    const weekAgo = new Date()
    weekAgo.setDate(weekAgo.getDate() - 31)
    return date < weekAgo
}

const UserCardV2: React.FC<UserCardProps> = ({ user, onClick, animationsEnabledRef, scrollDirectionRef, eagerVisible = false }) => {
    const { t } = useTranslation()
    const containerRef = useRef<HTMLDivElement>(null)
    const [isHovered, setIsHovered] = useState(false)
    const observerOptions = useMemo<IntersectionObserverInit>(() => ({ threshold: 0.1 }), [])
    const visibilityState = useIntersectionObserver(containerRef, animationsEnabledRef, scrollDirectionRef, eagerVisible, observerOptions)

    const profileSlug = getProfileSlug(user)
    const privateStatus = user.profileClosed || !user.status
    const listening = getPlayingTrack(user)
    const inactive = !privateStatus && isInactive(Number(user.lastOnline))
    const statusColor = inactive || (privateStatus && !listening) ? 'var(--text-secondary)' : getStatusColor(user)
    const statusColorDark = getStatusColor(user, true)
    const sortedBadges = useMemo(
        () => (user.profileClosed ? [] : getUserBadgesWithSubscription(user).sort((a, b) => (b.level ?? 0) - (a.level ?? 0))),
        [user],
    )

    return (
        <div ref={containerRef} style={{ width: '100%', height: '150px' }} aria-hidden={!visibilityState.isIntersecting}>
            {visibilityState.isIntersecting ? (
                <div
                    className={cn(
                        styles.container,
                        !visibilityState.shouldAnimate && styles.softFadeIn,
                        visibilityState.shouldAnimate && visibilityState.entryDirection === 'up' && styles.enterFromTop,
                    )}
                    onClick={() => onClick(profileSlug)}
                    onMouseEnter={() => setIsHovered(true)}
                    onMouseLeave={() => setIsHovered(false)}
                    style={
                        {
                            '--statusColorProfile': statusColor,
                            '--statusColorDark': statusColorDark,
                        } as React.CSSProperties
                    }
                >
                    <div className={styles.topSection}>
                        <Banner
                            className={styles.bannerImage}
                            hash={user.bannerHash}
                            ext={user.bannerType}
                            sizes="360px"
                            alt=""
                            allowAnimate={isHovered}
                        />
                        <div className={styles.bannerGradient} />
                        <Avatar
                            loading="lazy"
                            className={styles.userAvatar}
                            hash={user.avatarHash}
                            ext={user.avatarType}
                            sizes="60px"
                            alt=""
                            allowAnimate={isHovered}
                        />
                        <div className={styles.userInfo}>
                            {sortedBadges.length > 0 && (
                                <div className={styles.badges}>
                                    {sortedBadges.map(b => (
                                        <TooltipButton key={`${b.type}-${b.level ?? 0}-${b.uuid || ''}`} tooltipText={b.name} side="bottom">
                                            <div className={styles.badge}>
                                                <img src={staticAsset(`assets/badges/${b.type}.svg`)} alt={b.name} className={styles.badgeIcon} />
                                            </div>
                                        </TooltipButton>
                                    ))}
                                </div>
                            )}
                            <div className={styles.nickname}>{user.nickname || user.username}</div>
                        </div>
                    </div>
                    <div className={styles.bottomSection}>
                        <div className={styles.statusText}>
                            {privateStatus
                                ? getStatus(user).text
                                : inactive
                                  ? t('userStatus.inactive')
                                  : t(user.status === 'online' ? 'userStatus.online' : 'userStatus.offline')}
                        </div>
                        {privateStatus ? (
                            listening ? (
                                <MdHeadphones className={styles.statusIcon} aria-hidden="true" />
                            ) : (
                                <MdLockOutline className={styles.statusIcon} aria-hidden="true" />
                            )
                        ) : inactive ? (
                            <MdNightsStay className={styles.statusIcon} aria-hidden="true" />
                        ) : user.status === 'online' ? (
                            <MdPower className={styles.statusIcon} aria-hidden="true" />
                        ) : (
                            <MdPowerOff className={styles.statusIcon} aria-hidden="true" />
                        )}
                    </div>
                </div>
            ) : null}
        </div>
    )
}

export default React.memo(UserCardV2)
