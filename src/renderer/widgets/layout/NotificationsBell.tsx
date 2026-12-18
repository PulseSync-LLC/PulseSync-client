import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { AnimatePresence, motion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { LuVolume2, LuVolumeX } from 'react-icons/lu'
import { useNavigate } from 'react-router'

import config from '@common/appConfig'
import { listeningUuid } from '@common/listening/validation'
import { useFriends } from '@app/providers/FriendsProvider'
import { useListening } from '@app/providers/ListeningProvider'
import { useModalContext } from '@app/providers/modal'
import { useNotifications } from '@app/providers/notifications'
import NotificationsPanel from '@widgets/layout/NotificationsPanel'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import toast from '@shared/ui/toast'
import TooltipButton from '@shared/ui/tooltip_button'

import * as headerStyles from '@widgets/layout/header.module.scss'
import * as styles from '@widgets/layout/NotificationsBell.module.scss'

import type { NotificationItem } from '@app/providers/notifications/types'
import type { ListeningOperation } from '@common/listening/types'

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

function getRoomNotificationOperation(item: NotificationItem, now = Date.now()): ListeningOperation | null {
    const expiresAt = item.payload?.expiresAt
    if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null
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
    const triggerRef = useRef<HTMLButtonElement>(null)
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
                if (rootRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
                setOpen(false)
            }
        }

        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    }, [isOpen])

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
                await notificationsContext
                    .markRead(notification.id)
                    .catch(() => toast.custom('error', t('common.errorTitle'), t('header.notifications.markReadError')))
            }

            openNotificationTarget(notification)
        },
        [handledRoomNotifications, navigate, notificationsContext, openNotificationTarget, roomActionPending, t],
    )

    const renderRoomAction = (item: NotificationItem, now: number) => {
        const join = item.type === 'listening.friend.invite'
        if (handledRoomNotifications.includes(item.id)) {
            return <span className={styles.roomStatus}>{t(join ? 'header.notifications.joined' : 'header.notifications.invited')}</span>
        }
        const operation = getRoomNotificationOperation(item, now)
        if (!operation) return <span className={styles.roomStatus}>{t('header.notifications.expired')}</span>
        const available =
            friendsEnabled &&
            listening.available &&
            (operation.type === 'join'
                ? !listening.room
                : operation.type === 'inviteFriendToRoom' &&
                  listening.friendRoomsAvailable &&
                  listening.connection === 'connected' &&
                  listening.room?.status === 'open' &&
                  listening.room.roomId === operation.roomId &&
                  listening.room.ownerUserId === listening.userId)
        if (!available) return null
        const title = t(join ? 'header.notifications.joinRoom' : 'header.notifications.approveRoomRequest')
        return (
            <button
                type="button"
                className={styles.action}
                title={title}
                aria-label={title}
                disabled={roomActionPending}
                onClick={() => void handleNotificationClick(item)}
            >
                {t(join ? 'header.notifications.joinShort' : 'header.notifications.inviteShort')}
            </button>
        )
    }

    return (
        <div className={styles.notificationTrigger} ref={rootRef}>
            <TooltipButton tooltipText={t('header.notifications.open')} side="bottom" as="div" className={headerStyles.devOverridesTrigger}>
                <button
                    ref={triggerRef}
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
                        <NotificationsPanel
                            onOpen={item => void handleNotificationClick(item)}
                            roomAction={renderRoomAction}
                            soundButton={
                                notificationSound !== null && (
                                    <button
                                        type="button"
                                        title={t(notificationSound ? 'header.notifications.disableSound' : 'header.notifications.enableSound')}
                                        aria-label={t('header.notifications.sound')}
                                        aria-pressed={notificationSound}
                                        disabled={savingSound}
                                        onClick={() => void toggleNotificationSound()}
                                    >
                                        {notificationSound ? <LuVolume2 size={19} aria-hidden="true" /> : <LuVolumeX size={19} aria-hidden="true" />}
                                    </button>
                                )
                            }
                        />
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}

export default NotificationsBell
