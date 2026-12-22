import { useLayoutEffect, useRef } from 'react'

import { skipToken, useQuery } from '@apollo/client/react'
import { Button, IconButton } from '@pulsesync/uikit/actions'
import { Avatar } from '@pulsesync/uikit/data-display'
import { Skeleton } from '@pulsesync/uikit/feedback'
import { Typography } from '@pulsesync/uikit/layout'
import { useTranslation } from 'react-i18next'
import { MdHeadphones, MdOpenInNew, MdPersonOutline } from 'react-icons/md'

import { useModalContext } from '@app/providers/modal'
import FriendButton from '@widgets/userProfileModal/tabs/ProfileTab/FriendButton'
import getUserProfileQuery from '@entities/user/api/getUserProfile.query'
import { desktopApi } from '@shared/desktop/desktopApi'
import { getEffectiveLevelInfo } from '@shared/lib/levelInfo'
import { getAvatarMediaUrls } from '@shared/lib/mediaVariants'
import { getProfileSlug } from '@shared/lib/profileSlug'
import { Banner } from '@shared/ui/PSUI/Image'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'
import TooltipButton from '@shared/ui/tooltip_button'

import FriendRoomRequestButton from './FriendRoomRequestButton'

import * as styles from './friends.module.scss'

import type { ExtendedUser } from '@entities/user/model/extendUser.interface'
import type UserInterface from '@entities/user/model/user.interface'
import type { FriendCandidate } from '@features/friendships/api'

export default function FriendProfile({ person, viewer }: { person?: FriendCandidate; viewer: UserInterface }) {
    const { t, i18n } = useTranslation()
    const { Modals, openModal } = useModalContext()
    const scrollRef = useRef<HTMLDivElement>(null)
    const profileName = person ? getProfileSlug(person) : ''
    const { data, loading, error, refetch } = useQuery<{ findUserByName: ExtendedUser | null }, { name: string }>(
        getUserProfileQuery,
        person ? { variables: { name: profileName }, fetchPolicy: 'cache-and-network' } : skipToken,
    )
    const candidate = data?.findUserByName
    const profile = person && candidate?.id === person.id ? candidate : null
    const pending = !person || (loading && !profile)
    const name = profile?.nickname || person?.nickname || profile?.username || person?.username || t('pages.friends.loading')
    const avatar = getAvatarMediaUrls({ hash: profile?.avatarHash || person?.avatarHash, ext: profile?.avatarType || person?.avatarType })
    const registered = profile?.createdAt == null ? null : new Date(profile.createdAt)
    const isOnline = profile?.status === 'online'
    const presenceLabel = profile ? t(isOnline ? 'userStatus.online' : 'userStatus.offline') : null
    const track = isOnline && profile.currentTrack?.status === 'playing' ? profile.currentTrack : null
    const albumId = track?.albums?.[0]?.id
    const trackUrl =
        track?.realId && albumId && track.trackSource !== 'UGC'
            ? `yandexmusic://album/${encodeURIComponent(albumId)}/track/${encodeURIComponent(track.realId)}`
            : null
    const artists = track?.artists
        ?.map(artist => artist.name)
        .filter(Boolean)
        .join(', ')
    const openTrackLabel = t('pages.friends.openTrack')

    useLayoutEffect(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = 0
    }, [person?.id])

    return (
        <Scrollbar ref={scrollRef} className={styles.profileScroll} classNameInner={styles.scrollContent}>
            <section className={styles.summary} aria-label={name} aria-busy={pending}>
                <header className={styles.profileCard}>
                    <div className={styles.cover}>
                        {pending ? (
                            <Skeleton width="100%" height="100%" borderRadius={12} className={styles.skeletonShape} />
                        ) : (
                            <Banner
                                key={person?.id}
                                hash={profile?.bannerHash}
                                ext={profile?.bannerType}
                                className={styles.coverImage}
                                alt=""
                                sizes="(min-width: 1280px) 864px, (min-width: 804px) calc(100vw - 320px), calc(100vw - 80px)"
                            />
                        )}
                    </div>
                    <div className={styles.identityRow}>
                        <div className={styles.profileAvatarFrame}>
                            {pending ? (
                                <Skeleton width="100%" height="100%" borderRadius={12} className={styles.skeletonShape} />
                            ) : (
                                <Avatar
                                    src={avatar?.src}
                                    srcSet={avatar?.srcSet}
                                    sizes="72px"
                                    size="xl"
                                    shape="rounded"
                                    className={styles.profileAvatar}
                                    fallback={Array.from(name)[0]}
                                />
                            )}
                            {pending ? (
                                <span className={styles.profilePresenceTarget} aria-hidden="true">
                                    <span className={styles.profilePresence}>
                                        <Skeleton width="100%" height="100%" variant="circular" className={styles.skeletonShape} />
                                    </span>
                                </span>
                            ) : (
                                presenceLabel && (
                                    <TooltipButton as="span" side="top" tooltipText={presenceLabel} className={styles.profilePresenceTarget}>
                                        <span
                                            className={styles.profilePresence}
                                            data-online={isOnline}
                                            role="img"
                                            aria-label={presenceLabel}
                                            tabIndex={0}
                                        />
                                    </TooltipButton>
                                )
                            )}
                        </div>
                        <div className={styles.profileCopy} aria-hidden={pending}>
                            {pending ? (
                                <>
                                    <Typography as="div" variant="heading2" className={styles.profileTextSkeleton}>
                                        <Skeleton width="min(100%, 172px)" height={19} borderRadius={5} className={styles.skeletonShape} />
                                    </Typography>
                                    <Typography as="div" variant="bodySmall" className={styles.profileTextSkeleton}>
                                        <Skeleton width="min(100%, 88px)" height={10} borderRadius={4} className={styles.skeletonShape} />
                                    </Typography>
                                </>
                            ) : (
                                <>
                                    <Typography as="h2" variant="heading2">
                                        {name}
                                    </Typography>
                                    <Typography as="div" variant="bodySmall" tone="secondary">
                                        @{profile?.username || person?.username}
                                    </Typography>
                                </>
                            )}
                        </div>
                        <div className={styles.openProfileAction} aria-hidden={pending}>
                            {pending ? (
                                <Skeleton width={152} height={35} borderRadius={8} className={styles.skeletonShape} />
                            ) : (
                                person && (
                                    <Button
                                        size="compact"
                                        variant="secondary"
                                        icon={<MdPersonOutline />}
                                        uppercase={false}
                                        onClick={() => openModal(Modals.USER_PROFILE, { profileName })}
                                    >
                                        {t('pages.friends.openProfile')}
                                    </Button>
                                )
                            )}
                        </div>
                    </div>
                    {!pending && person && (
                        <div
                            className={styles.identityActions}
                            role={person.friendship?.kind === 'INCOMING' ? 'group' : undefined}
                            aria-label={person.friendship?.kind === 'INCOMING' ? t('pages.friends.actionsFor', { name }) : undefined}
                        >
                            {person.friendship?.kind === 'FRIENDS' ? (
                                <FriendRoomRequestButton key={person.id} userId={person.id} />
                            ) : (
                                <FriendButton userProfile={person} user={viewer} profileName={profileName} initialFriendship={person.friendship} />
                            )}
                        </div>
                    )}
                </header>
                <div className={styles.profileDetails}>
                    {track && (
                        <div className={styles.track}>
                            <span className={styles.trackIcon} aria-hidden="true">
                                <MdHeadphones size={18} />
                            </span>
                            <div className={styles.trackCopy}>
                                <Typography as="span" variant="caption" tone="secondary">
                                    {t('userStatus.listening')}
                                </Typography>
                                <Typography as="span" variant="body" className={styles.trackTitle}>
                                    {track.title}
                                </Typography>
                                {artists && (
                                    <Typography as="span" variant="bodySmall" tone="secondary">
                                        {artists}
                                    </Typography>
                                )}
                            </div>
                            {trackUrl && (
                                <TooltipButton as="span" side="top" tooltipText={openTrackLabel}>
                                    <IconButton
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        aria-label={openTrackLabel}
                                        onClick={() => void desktopApi.system.openExternal(trackUrl)}
                                    >
                                        <MdOpenInNew aria-hidden="true" />
                                    </IconButton>
                                </TooltipButton>
                            )}
                        </div>
                    )}
                    {profile && (
                        <dl className={styles.metadata}>
                            <div>
                                <Typography as="dt" variant="bodySmall" tone="secondary">
                                    {t('pages.friends.level')}
                                </Typography>
                                <Typography as="dd" variant="body">
                                    {getEffectiveLevelInfo(profile).currentLevel}
                                </Typography>
                            </div>
                            {registered && !Number.isNaN(registered.getTime()) && (
                                <div>
                                    <Typography as="dt" variant="bodySmall" tone="secondary">
                                        {t('profile.registrationDate')}
                                    </Typography>
                                    <Typography as="dd" variant="body">
                                        <time dateTime={registered.toISOString()}>
                                            {registered.toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' })}
                                        </time>
                                    </Typography>
                                </div>
                            )}
                        </dl>
                    )}
                    {pending && (
                        <dl className={styles.metadata} aria-hidden="true">
                            <div>
                                <Typography as="dt" variant="bodySmall" className={styles.profileTextSkeleton}>
                                    <Skeleton width={48} height={10} borderRadius={4} className={styles.skeletonShape} />
                                </Typography>
                                <Typography as="dd" variant="body" className={styles.profileTextSkeleton}>
                                    <Skeleton width={20} height={12} borderRadius={4} className={styles.skeletonShape} />
                                </Typography>
                            </div>
                            <div>
                                <Typography as="dt" variant="bodySmall" className={styles.profileTextSkeleton}>
                                    <Skeleton width={108} height={10} borderRadius={4} className={styles.skeletonShape} />
                                </Typography>
                                <Typography as="dd" variant="body" className={styles.profileTextSkeleton}>
                                    <Skeleton width={84} height={12} borderRadius={4} className={styles.skeletonShape} />
                                </Typography>
                            </div>
                        </dl>
                    )}
                    {error && (
                        <div className={styles.notice}>
                            <Typography variant="bodySmall" tone="secondary" role="alert">
                                {t('pages.friends.loadError')}
                            </Typography>
                            <Button size="compact" variant="secondary" uppercase={false} onClick={() => void refetch().catch(() => undefined)}>
                                {t('pages.friends.retry')}
                            </Button>
                        </div>
                    )}
                </div>
            </section>
        </Scrollbar>
    )
}
