import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { AnimatePresence, motion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { MdDoneAll, MdNotificationsNone, MdNotificationsOff } from 'react-icons/md'
import { useNavigate } from 'react-router'

import config from '@common/appConfig'
import { listeningUuid } from '@common/listening/validation'
import { useFriends } from '@app/providers/FriendsProvider'
import { useListening } from '@app/providers/ListeningProvider'
import { useModalContext } from '@app/providers/modal'
import { useNotifications } from '@app/providers/notifications'
import { getNotificationPresentation } from '@app/providers/notifications/presentation'
import VirtualNotificationsList from '@widgets/layout/VirtualNotificationsList'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import Loader from '@shared/ui/PSUI/Loader'
import toast from '@shared/ui/toast'
import TooltipButton from '@shared/ui/tooltip_button'

import * as headerStyles from '@widgets/layout/header.module.scss'
import * as styles from '@widgets/layout/NotificationsBell.module.scss'

import type { NotificationTone } from '@app/providers/notifications/presentation'
import type { NotificationItem } from '@app/providers/notifications/types'
import type { ListeningOperation } from '@common/listening/types'
import type { MouseEvent } from 'react'

const WEBSITE_ORIGIN = (() => {
    try {
        return new URL(config.WEBSITE_URL).origin
    } catch {
        return null
    }
})()

function getInternalNotificationPath(link: string | null | undefined): string | null {
    if (!WEBSITE_ORIGIN) {
        return null
    }

    const rawLink = link?.trim()
    if (!rawLink) {
        return null
    }

    try {
        const url = new URL(rawLink, WEBSITE_ORIGIN)
        if (url.origin !== WEBSITE_ORIGIN) {
            return null
        }

        const pathname = url.pathname.endsWith('/') && url.pathname !== '/' ? url.pathname.slice(0, -1) : url.pathname
        const isInternalPath =
            pathname === '/' ||
            pathname === '/auth' ||
            pathname === '/auth/callback' ||
            pathname === '/joint' ||
            pathname === '/store' ||
            pathname === '/users' ||
            pathname === '/friends' ||
            /^\/profile\/[^/?#]+$/i.test(pathname)

        return isInternalPath ? `${pathname}${url.search}${url.hash}` : null
    } catch {
        return null
    }
}

function getRoomNotificationOperation(item: NotificationItem): ListeningOperation | null {
    const expiresAt = item.payload?.expiresAt
    if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null
    if (item.type === 'listening.friend.invite') {
        const code = item.payload?.code
        return typeof code === 'string' && /^[2-9A-HJ-NP-Z]{12}$/u.test(code) ? { type: 'join', invitation: code } : null
    }

    const { userId, roomId } = item.payload ?? {}
    return item.type === 'listening.friend.request' && typeof userId === 'string' && listeningUuid(roomId)
        ? { type: 'inviteFriendToRoom', userId, roomId }
        : null
}

const NotificationsBell: React.FC = () => {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { available: friendsEnabled } = useFriends()
    const listening = useListening()
    const notificationsContext = useNotifications()
    const { Modals, openModal } = useModalContext()
    const [isOpen, setOpen] = useState(false)
    const [notificationSound, setNotificationSound] = useState<boolean | null>(null)
    const [savingSound, setSavingSound] = useState(false)
    const [roomActionPending, setRoomActionPending] = useState(false)
    const [handledRoomNotifications, setHandledRoomNotifications] = useState<string[]>([])
    const rootRef = useRef<HTMLDivElement>(null)
    const notificationItems = notificationsContext.notifications
    const hasUnreadNotifications = notificationsContext.unreadCount > 0
    const { refresh, setHistoryOpen } = notificationsContext

    useEffect(() => {
        let disposed = false
        void Promise.all([desktopApi.getRuntimeInfo(), desktopApi.settings.getSnapshot()])
            .then(([runtime, snapshot]) => {
                const sound = snapshot.settings.windowsNotificationSound
                if (!disposed && runtime.platform === 'win32' && typeof sound === 'boolean') setNotificationSound(sound)
            })
            .catch(() => undefined)
        return () => {
            disposed = true
        }
    }, [])

    const toggleNotificationSound = async () => {
        if (notificationSound === null || savingSound) return

        const next = !notificationSound
        setSavingSound(true)
        try {
            await desktopApi.settings.updatePreferences({ windowsNotificationSound: next })
            const { settings } = await desktopApi.settings.getSnapshot()
            if (settings.windowsNotificationSound !== next) throw new Error('Notification sound preference was not saved')
            setNotificationSound(next)
            toast.custom('success', t(next ? 'header.notifications.soundEnabled' : 'header.notifications.soundDisabled'), undefined, {
                id: 'windows-notification-sound',
            })
        } catch {
            toast.custom('error', t('common.errorTitle'), t('common.somethingWrongTitle'))
        } finally {
            setSavingSound(false)
        }
    }

    useLayoutEffect(() => {
        setHistoryOpen(isOpen)
        if (isOpen) void refresh()
        return () => setHistoryOpen(false)
    }, [isOpen, refresh, setHistoryOpen])

    useEffect(() => {
        if (!isOpen) return

        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target as Node
            if (rootRef.current && !rootRef.current.contains(target)) {
                setOpen(false)
            }
        }

        document.addEventListener('pointerdown', handlePointerDown)
        return () => document.removeEventListener('pointerdown', handlePointerDown)
    }, [isOpen])

    useEffect(() => {
        if (!isOpen) return

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false)
            }
        }

        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    }, [isOpen])

    const getNotificationCopy = useCallback((notification: NotificationItem) => getNotificationPresentation(notification), [])

    const getNotificationToneLabel = useCallback(
        (notification: NotificationItem) => {
            if (notification.category === 'addon') {
                return t('header.notifications.categories.addon')
            }

            if (notification.category === 'achievement') {
                return t('header.notifications.categories.achievement')
            }

            if (notification.category === 'localization') {
                return t('header.notifications.categories.localization')
            }

            if (notification.category === 'subscription') {
                return t('header.notifications.categories.subscription')
            }

            if (notification.category === 'security') {
                return t('header.notifications.categories.security')
            }
            if (notification.category === 'social') {
                return t('header.friends')
            }

            return t('header.notifications.categories.system')
        },
        [t],
    )

    const getNotificationToneClassName = useCallback((tone: NotificationTone, read: boolean) => {
        if (tone === 'success') {
            return read ? styles.notificationItemSuccess : styles.notificationItemUnreadSuccess
        }

        if (tone === 'error') {
            return read ? styles.notificationItemError : styles.notificationItemUnreadError
        }

        return read ? styles.notificationItemWarning : styles.notificationItemUnreadWarning
    }, [])

    const openNotificationTarget = useCallback(
        (notification: NotificationItem) => {
            if (notification.type === 'subscription.giveaway.started') {
                openModal(Modals.SUBSCRIPTION_GIVEAWAYS)
                return
            }

            const internalPath = getInternalNotificationPath(notification.link)
            if (internalPath) {
                void navigate(internalPath)
                return
            }

            const rawLink = notification.link?.trim()
            const externalUrl = !rawLink
                ? `${config.WEBSITE_URL}/contribute/localization`
                : /^https?:\/\//i.test(rawLink)
                  ? rawLink
                  : `${config.WEBSITE_URL}${rawLink.startsWith('/') ? rawLink : `/${rawLink}`}`

            desktopApi.system.openExternal(externalUrl)
        },
        [Modals.SUBSCRIPTION_GIVEAWAYS, navigate, openModal],
    )

    const handleNotificationClick = useCallback(
        async (notification: NotificationItem) => {
            if (notification.type === 'listening.friend.invite' || notification.type === 'listening.friend.request') {
                if (roomActionPending || handledRoomNotifications.includes(notification.id)) return
                const operation = getRoomNotificationOperation(notification)
                if (!operation) {
                    toast.custom('error', t('common.errorTitle'), t('header.notifications.roomActionExpired'))
                    return
                }
                setRoomActionPending(true)
                try {
                    const result = await desktopApi.listening.run(operation)
                    if (!result.ok) throw new Error(result.error ?? 'UNAVAILABLE')
                    setHandledRoomNotifications(current => [...current, notification.id])
                    if (operation.type === 'join') {
                        setOpen(false)
                        void navigate('/joint')
                    } else {
                        toast.custom('success', t('pages.friends.rooms.inviteSent'))
                    }
                    if (!notification.read) void notificationsContext.markRead(notification.id).catch(() => undefined)
                } catch (error) {
                    const code = error instanceof Error ? error.message : 'UNAVAILABLE'
                    const message =
                        operation.type === 'inviteFriendToRoom' && code === 'ALREADY_IN_ROOM'
                            ? t('pages.friends.rooms.friendAlreadyInRoom')
                            : t(`pages.joint.errors.${code}`, { defaultValue: t('pages.joint.errors.UNAVAILABLE') })
                    toast.custom('error', t('common.errorTitle'), message)
                } finally {
                    setRoomActionPending(false)
                }
                return
            }
            setOpen(false)

            if (!notification.read) {
                await notificationsContext.markRead(notification.id)
            }

            openNotificationTarget(notification)
        },
        [handledRoomNotifications, navigate, notificationsContext, openNotificationTarget, roomActionPending, t],
    )

    const handleMarkRead = useCallback(
        async (event: MouseEvent<HTMLButtonElement>, notificationId: string) => {
            event.stopPropagation()
            await notificationsContext.markRead(notificationId)
        },
        [notificationsContext],
    )

    const handleOpenNotification = useCallback(
        async (event: MouseEvent<HTMLButtonElement>, notification: NotificationItem) => {
            event.stopPropagation()
            await handleNotificationClick(notification)
        },
        [handleNotificationClick],
    )

    const unreadLabel = useMemo(
        () => t('header.notifications.unreadCount', { count: notificationsContext.unreadCount }),
        [notificationsContext.unreadCount, t],
    )

    const formatNotificationDate = useCallback((value: string | number) => {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) {
            return String(value)
        }

        return new Intl.DateTimeFormat(undefined, {
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            month: 'short',
        }).format(date)
    }, [])

    const renderNotification = (item: NotificationItem) => {
        const copy = getNotificationCopy(item)
        const itemClassName = getNotificationToneClassName(copy.tone, item.read)
        const roomNotification = item.type === 'listening.friend.invite' || item.type === 'listening.friend.request'
        const roomOperation = roomNotification ? getRoomNotificationOperation(item) : null
        const actionLabel =
            roomOperation?.type === 'join'
                ? 'header.notifications.joinRoom'
                : roomOperation?.type === 'inviteFriendToRoom'
                  ? 'header.notifications.approveRoomRequest'
                  : 'header.notifications.openItem'
        const canOpen = roomNotification
            ? friendsEnabled &&
              listening.available &&
              !handledRoomNotifications.includes(item.id) &&
              ((roomOperation?.type === 'join' && !listening.room) ||
                  (roomOperation?.type === 'inviteFriendToRoom' &&
                      listening.friendRoomsAvailable &&
                      listening.connection === 'connected' &&
                      listening.room?.status === 'open' &&
                      listening.room.roomId === roomOperation.roomId &&
                      listening.room.ownerUserId === listening.userId))
            : friendsEnabled || (item.type !== 'friend.requested' && item.type !== 'friend.accepted')

        return (
            <article key={item.id} className={itemClassName}>
                <div className={styles.notificationItemHeader}>
                    <span className={styles.notificationTone}>{getNotificationToneLabel(item)}</span>
                    <span className={styles.notificationItemMeta}>{formatNotificationDate(item.createdAt)}</span>
                </div>
                <div className={styles.notificationItemMain}>
                    <div className={styles.notificationItemTitleRow}>
                        <div className={styles.notificationItemTitle}>{copy.title}</div>
                        {!item.read && <span className={styles.notificationUnreadDot} />}
                    </div>
                    <div className={styles.notificationItemBody}>{copy.body}</div>
                </div>
                <div className={styles.notificationItemActions}>
                    {!item.read && (
                        <button type="button" className={styles.notificationActionSecondary} onClick={event => void handleMarkRead(event, item.id)}>
                            {t('header.notifications.read')}
                        </button>
                    )}
                    {canOpen && (
                        <button
                            type="button"
                            className={styles.notificationActionPrimary}
                            disabled={roomNotification && roomActionPending}
                            onClick={event => void handleOpenNotification(event, item)}
                        >
                            {t(actionLabel)}
                        </button>
                    )}
                </div>
            </article>
        )
    }

    return (
        <div className={styles.notificationTrigger} ref={rootRef}>
            <TooltipButton tooltipText={t('header.notifications.open')} side="bottom" as="div" className={headerStyles.devOverridesTrigger}>
                <button
                    type="button"
                    className={headerStyles.headerIconButton}
                    aria-label={t('header.notifications.open')}
                    aria-expanded={isOpen}
                    onClick={() => setOpen(current => !current)}
                >
                    <img
                        className={hasUnreadNotifications ? styles.headerBellIcon : `${styles.headerBellIcon} ${styles.headerBellIconIdle}`}
                        src={staticAsset(hasUnreadNotifications ? 'assets/icons/ui/header-bell.svg' : 'assets/icons/ui/header-bell-idle.svg')}
                        alt=""
                        aria-hidden="true"
                    />
                </button>
            </TooltipButton>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        className={styles.notificationsPanel}
                        role="dialog"
                        aria-label={t('header.notifications.title')}
                        initial={{ opacity: 0, y: -8, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -6, scale: 0.985 }}
                        transition={{ duration: 0.18, ease: 'easeOut' }}
                    >
                        <div className={styles.notificationsHeader}>
                            <div className={styles.notificationsHeaderCopy}>
                                <div className={styles.notificationsTitle}>{t('header.notifications.title')}</div>
                                <div className={styles.notificationsSubtitle}>{unreadLabel}</div>
                            </div>
                            <div className={styles.notificationsHeaderActions}>
                                {notificationSound !== null && (
                                    <button
                                        type="button"
                                        className={styles.notificationSoundToggle}
                                        title={t(notificationSound ? 'header.notifications.disableSound' : 'header.notifications.enableSound')}
                                        aria-label={t('header.notifications.sound')}
                                        aria-pressed={notificationSound}
                                        disabled={savingSound}
                                        onClick={() => void toggleNotificationSound()}
                                    >
                                        {notificationSound ? (
                                            <MdNotificationsNone size={18} aria-hidden="true" />
                                        ) : (
                                            <MdNotificationsOff size={18} aria-hidden="true" />
                                        )}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className={styles.notificationsAction}
                                    onClick={() => void notificationsContext.markAllRead()}
                                    disabled={!notificationsContext.unreadCount}
                                >
                                    {t('header.notifications.markAllRead')}
                                </button>
                            </div>
                        </div>

                        {notificationsContext.loading ? (
                            <div className={styles.notificationsList}>
                                <div className={styles.notificationsEmpty}>
                                    <Loader variant="panel" />
                                </div>
                            </div>
                        ) : notificationItems.length ? (
                            <VirtualNotificationsList
                                items={notificationItems}
                                onEndReached={
                                    notificationsContext.hasMore && !notificationsContext.loadingMore && !notificationsContext.loadMoreError
                                        ? notificationsContext.loadMore
                                        : undefined
                                }
                                footer={
                                    (notificationsContext.loadingMore || notificationsContext.loadMoreError) && (
                                        <div className={styles.notificationsPagination} role="status">
                                            {notificationsContext.loadMoreError ? (
                                                <>
                                                    <span>{t('header.notifications.loadMoreError')}</span>
                                                    <button
                                                        type="button"
                                                        className={styles.notificationActionSecondary}
                                                        onClick={() => void notificationsContext.loadMore()}
                                                    >
                                                        {t('header.notifications.retry')}
                                                    </button>
                                                </>
                                            ) : (
                                                t('header.notifications.loading')
                                            )}
                                        </div>
                                    )
                                }
                            >
                                {renderNotification}
                            </VirtualNotificationsList>
                        ) : (
                            <div className={styles.notificationsList}>
                                <div className={styles.notificationsEmpty}>
                                    <div className={styles.notificationsEmptyIcon}>
                                        <MdDoneAll size={18} />
                                    </div>
                                    <div className={styles.notificationsEmptyTitle}>{t('header.notifications.empty')}</div>
                                </div>
                            </div>
                        )}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}

export default NotificationsBell
