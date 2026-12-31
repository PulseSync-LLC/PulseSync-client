import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { AnimatePresence, motion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { LuVolume2, LuVolumeX } from 'react-icons/lu'
import { useNavigate } from 'react-router'

import config from '@common/appConfig'
import { isListeningRoomNotification } from '@common/notificationPresentation'
import { getRoomNotificationOperation, useListeningNotifications } from '@app/providers/ListeningNotificationsProvider'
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

const NotificationsBell: React.FC<{ giveawaysEnabled: boolean }> = ({ giveawaysEnabled }) => {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const roomNotifications = useListeningNotifications()
    const notificationsContext = useNotifications()
    const { Modals, openModal } = useModalContext()
    const [isOpen, setOpen] = useState(false)
    const [notificationSound, setNotificationSound] = useState<boolean | null>(null)
    const [savingSound, setSavingSound] = useState(false)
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
        [navigate],
    )

    const handleNotificationClick = useCallback(
        async (notification: NotificationItem) => {
            if (isListeningRoomNotification(notification)) return
            if (!giveawaysEnabled && notification.type.startsWith('subscription.giveaway.')) return
            setOpen(false)

            const opensGiveaways =
                notification.type === 'subscription.giveaway.started' ||
                (notification.type === 'subscription.giveaway.won' && notification.payload?.claimRequired === true)
            if (opensGiveaways) openModal(Modals.SUBSCRIPTION_GIVEAWAYS)

            if (!notification.read) {
                await notificationsContext
                    .markRead(notification.id)
                    .catch(() => toast.custom('error', t('common.errorTitle'), t('header.notifications.markReadError')))
            }

            if (!opensGiveaways) openNotificationTarget(notification)
        },
        [giveawaysEnabled, Modals.SUBSCRIPTION_GIVEAWAYS, notificationsContext, openModal, openNotificationTarget, t],
    )

    const renderRoomAction = (item: NotificationItem, now: number) => {
        const join = item.type !== 'listening.friend.request'
        const handled = roomNotifications.handled[item.id]
        if (!join && (item.payload?.approved === true || (handled?.status === 'done' && item.payload?.autoJoin === true)))
            return <span className={styles.roomStatus}>{t('header.notifications.approved')}</span>
        if (handled) {
            return (
                <span className={styles.roomStatus}>
                    {t(
                        handled.status === 'hidden'
                            ? 'pages.joint.ui.requestHidden'
                            : join
                              ? 'header.notifications.joined'
                              : 'header.notifications.invited',
                    )}
                </span>
            )
        }
        const operation = getRoomNotificationOperation(item, now)
        if (!operation && item.type === 'listening.friend.approved') return null
        if (!operation) return <span className={styles.roomStatus}>{t('header.notifications.expired')}</span>
        if (!roomNotifications.canRun(item)) return null
        const approve = operation.type === 'approveFriendRoomRequest'
        const title = t(
            join ? 'header.notifications.joinRoom' : approve ? 'header.notifications.approveRoomRequest' : 'header.notifications.inviteShort',
        )
        const name = typeof item.payload?.name === 'string' ? item.payload.name : t('header.notifications.items.friendFallbackName')
        return (
            <button
                type="button"
                className={styles.action}
                title={title}
                aria-label={`${title} · ${name}`}
                disabled={roomNotifications.pending}
                onClick={() =>
                    void roomNotifications.run(item).then(ok => {
                        if (ok && join) setOpen(false)
                    })
                }
            >
                {t(join ? 'header.notifications.joinShort' : approve ? 'header.notifications.approveShort' : 'header.notifications.inviteShort')}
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
                            giveawaysEnabled={giveawaysEnabled}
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
