import { useQuery } from '@apollo/client/react'
import { Button, IconButton } from '@pulsesync/uikit/actions'
import { Avatar, Badge } from '@pulsesync/uikit/data-display'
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

import * as styles from './friends.module.scss'

import type { ExtendedUser } from '@entities/user/model/extendUser.interface'
import type UserInterface from '@entities/user/model/user.interface'
import type { FriendshipUser } from '@features/friendships/api'

export default function FriendProfile({ person, viewer }: { person: FriendshipUser; viewer: UserInterface }) {
    const { t, i18n } = useTranslation()
    const { Modals, openModal } = useModalContext()
    const profileName = getProfileSlug(person)
    const { data, loading, error, refetch } = useQuery<{ findUserByName: ExtendedUser | null }, { name: string }>(getUserProfileQuery, {
        variables: { name: profileName },
        fetchPolicy: 'no-cache',
    })
    const profile = data?.findUserByName
    const name = profile?.nickname || person.nickname || profile?.username || person.username
    const avatar = getAvatarMediaUrls({ hash: profile?.avatarHash || person.avatarHash, ext: profile?.avatarType || person.avatarType })
    const registered = profile?.createdAt == null ? null : new Date(profile.createdAt)
    const isOnline = profile?.status === 'online'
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

    return (
        <Scrollbar className={styles.profileScroll} classNameInner={styles.scrollContent}>
            <section className={styles.summary} aria-label={name}>
                {profile?.bannerHash && (
                    <Banner
                        hash={profile.bannerHash}
                        ext={profile.bannerType}
                        className={styles.cover}
                        alt=""
                        sizes="(min-width: 1075px) calc(100vw - 420px), (min-width: 675px) calc(100vw - 375px), calc(100vw - 48px)"
                    />
                )}
                <div className={styles.identityRow} data-cover={Boolean(profile?.bannerHash)}>
                    <Avatar
                        src={avatar?.src}
                        srcSet={avatar?.srcSet}
                        sizes="98px"
                        size="xl"
                        shape="rounded"
                        className={styles.profileAvatar}
                        fallback={Array.from(name)[0]}
                    />
                    <div className={styles.profileCopy}>
                        <Typography as="h2" variant="heading2">
                            {name}
                        </Typography>
                        <div className={styles.profileIdentity}>
                            <Typography variant="bodySmall" tone="secondary">
                                @{profile?.username || person.username}
                            </Typography>
                            {profile && (
                                <Badge size="sm" uppercase={false} variant={isOnline ? 'success' : 'neutral'}>
                                    {t(isOnline ? 'userStatus.online' : 'userStatus.offline')}
                                </Badge>
                            )}
                        </div>
                    </div>
                    <div className={styles.identityActions}>
                        <Button
                            size="sm"
                            variant="secondary"
                            icon={<MdPersonOutline />}
                            uppercase={false}
                            onClick={() => openModal(Modals.USER_PROFILE, { profileName })}
                        >
                            {t('pages.friends.openProfile')}
                        </Button>
                        <FriendButton userProfile={person} user={viewer} profileName={profileName} />
                    </div>
                </div>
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
                                <IconButton
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    aria-label={openTrackLabel}
                                    title={openTrackLabel}
                                    onClick={() => void desktopApi.system.openExternal(trackUrl)}
                                >
                                    <MdOpenInNew aria-hidden="true" />
                                </IconButton>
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
                    {loading && <Skeleton height={18} width={148} borderRadius={5} />}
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
