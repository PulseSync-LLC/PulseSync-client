import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { Avatar } from '@pulsesync/uikit/data-display'
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { LuCheck, LuCheckCheck, LuInbox } from 'react-icons/lu'

import { isListeningRoomNotification } from '@common/notificationPresentation'
import { useFriends } from '@app/providers/FriendsProvider'
import { useNotifications } from '@app/providers/notifications'
import { getAvatarMediaUrls } from '@shared/lib/mediaVariants'
import toast from '@shared/ui/toast'

import { getNotificationRowPresentation } from './notificationRowPresentation'
import VirtualNotificationsList from './VirtualNotificationsList'

import * as styles from './NotificationsBell.module.scss'

import type { NotificationListPosition } from './VirtualNotificationsList'
import type { NotificationItem, NotificationTab, NotificationUnreadCounts } from '@app/providers/notifications/types'
import type { KeyboardEvent, ReactNode } from 'react'

const tabs = ['all', 'friends', 'rooms', 'addons', 'subscription'] as const

function tabFor(item: NotificationItem): NotificationTab {
    if (item.type === 'friend.requested' || item.type === 'friend.accepted') return 'friends'
    if (isListeningRoomNotification(item)) return 'rooms'
    if (item.category === 'addon' || item.type.startsWith('module.') || item.type.startsWith('addon.')) return 'addons'
    if (item.category === 'subscription' || item.type.startsWith('subscription.')) return 'subscription'
    return 'all'
}

function NotificationAvatar({ payload, name }: { payload: NotificationItem['payload']; name: string }) {
    const media = getAvatarMediaUrls({
        hash: typeof payload?.avatarHash === 'string' ? payload.avatarHash : null,
        ext: typeof payload?.avatarType === 'string' ? payload.avatarType : null,
    })
    return (
        <Avatar
            className={styles.avatar}
            shape="rounded"
            size="sm"
            src={media?.src}
            srcSet={media?.srcSet}
            sizes="34px"
            alt=""
            loading="lazy"
            decoding="async"
            fallback={Array.from(name)[0]?.toUpperCase()}
        />
    )
}

function NotificationsShimmer() {
    return (
        <div className={styles.shimmerList} aria-hidden="true">
            <div className={styles.day}>
                <span className={styles.shimmerDay} />
            </div>
            {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className={styles.row} data-divider={index > 0}>
                    <div className={styles.entry}>
                        <span className={styles.glyph} />
                        <div className={styles.summary}>
                            <span className={styles.shimmerName} />
                            <span className={styles.shimmerDescription} />
                        </div>
                    </div>
                    <div className={styles.tail}>
                        <div className={styles.time}>
                            <span className={styles.shimmerTime} />
                        </div>
                    </div>
                </div>
            ))}
        </div>
    )
}

interface PanelProps {
    giveawaysEnabled: boolean
    soundButton: ReactNode
    onOpen: (item: NotificationItem) => void
    roomAction: (item: NotificationItem, now: number) => ReactNode
}

export default function NotificationsPanel({ giveawaysEnabled, soundButton, onOpen, roomAction }: PanelProps) {
    const { t, i18n } = useTranslation()
    const { available: friendsEnabled } = useFriends()
    const {
        notifications,
        tabPages,
        unreadCount,
        unreadCounts,
        loading,
        loadError,
        refresh,
        loadMore,
        loadingMore,
        loadMoreError: failedTab,
        hasMore: hasMorePages,
        markRead,
        markAllRead,
    } = useNotifications()
    const [tab, setTab] = useState<NotificationTab>('all')
    const [marking, setMarking] = useState(false)
    const [now, setNow] = useState(Date.now)
    const [initialPosition, setInitialPosition] = useState<NotificationListPosition>()
    const positions = useRef<Partial<Record<NotificationTab, NotificationListPosition>>>({})
    const savePosition = useCallback(
        (position: NotificationListPosition) => {
            positions.current[tab] = position
        },
        [tab],
    )
    const panelId = useId()
    const reduceMotion = useReducedMotion()

    const extra = tabPages[tab]
    const hasMore = hasMorePages && (!extra || !!extra.nextCursor)
    const loadMoreError = failedTab === tab
    const loadNext = useCallback(() => loadMore(tab), [loadMore, tab])
    const items = useMemo(() => {
        if (tab === 'all') return notifications
        const rows = notifications.filter(item => tabFor(item) === tab)
        if (!extra) return rows
        const loaded = new Set(rows.map(item => item.id))
        return rows.concat(extra.notifications.filter(item => tabFor(item) === tab && !loaded.has(item.id)))
    }, [notifications, tab, extra])

    const counts = useMemo(() => {
        if (unreadCounts) return unreadCounts
        const local: NotificationUnreadCounts = { all: 0, friends: 0, rooms: 0, addons: 0, subscription: 0 }
        for (const item of notifications) {
            if (item.read) continue
            const category = tabFor(item)
            local.all++
            if (category !== 'all') local[category]++
        }
        return local
    }, [notifications, unreadCounts])

    const missingUnread = !unreadCounts && counts.all < unreadCount && hasMore
    const canLoad = hasMore && !loading && !loadError && !loadingMore && !loadMoreError
    useEffect(() => {
        if (canLoad && (missingUnread || !items.length)) void loadNext()
    }, [canLoad, missingUnread, items.length, loadNext])

    useEffect(() => {
        const midnight = new Date(now)
        midnight.setHours(24, 0, 0, 0)
        let next = midnight.getTime()
        for (const item of items) {
            const expiry = item.payload?.expiresAt
            if (typeof expiry === 'number' && expiry > now && expiry < next) next = expiry
        }
        const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now() + 1))
        return () => window.clearTimeout(timer)
    }, [items, now])

    const { dayFormat, timeFormat } = useMemo(
        () => ({
            dayFormat: new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'long' }),
            timeFormat: new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
        }),
        [i18n.language],
    )
    const today = new Date(now)
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)

    const count = tab === 'all' ? Math.max(unreadCount, counts.all) : counts[tab]
    const markLabel =
        tab === 'all' ? t('header.notifications.markAllRead') : t('header.notifications.markTabRead', { tab: t(`header.notifications.tabs.${tab}`) })
    const mark = async (id?: string) => {
        if (marking) return
        setMarking(true)
        try {
            if (id) {
                await markRead(id)
            } else {
                const legacyIds = !unreadCounts && tab !== 'all' ? items.filter(item => !item.read).map(item => item.id) : []
                await markAllRead(tab, legacyIds)
            }
        } catch {
            toast.custom('error', t('common.errorTitle'), t('header.notifications.markReadError'))
        } finally {
            setMarking(false)
        }
    }

    const selectTab = (target: NotificationTab) => {
        if (target === tab) return
        setInitialPosition(positions.current[target])
        setTab(target)
    }
    const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        const positions: Record<string, number> = {
            ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length,
            Home: 0,
            End: tabs.length - 1,
        }
        const next = positions[event.key]
        if (next === undefined) return
        event.preventDefault()
        selectTab(tabs[next])
        document.getElementById(panelId + '-' + tabs[next])?.focus()
    }

    const renderRow = (item: NotificationItem, index: number) => {
        const { title, subtitle, note, Icon, tone } = getNotificationRowPresentation(item, t)
        const category = tabFor(item)
        const social = category === 'friends' || category === 'rooms'
        const blockedGiveaway = !giveawaysEnabled && item.type.startsWith('subscription.giveaway.')
        const canOpen = !blockedGiveaway && category !== 'rooms' && (category !== 'friends' || friendsEnabled)
        const description =
            blockedGiveaway && item.type === 'subscription.giveaway.won' && item.payload?.claimRequired === true
                ? t('header.notifications.items.giveawayWonTitle')
                : subtitle
        const created = new Date(item.createdAt)
        const validDate = Number.isFinite(created.getTime())
        const day = created.toDateString()
        const startsDay = validDate && (index === 0 || day !== new Date(items[index - 1].createdAt).toDateString())
        const date = validDate ? dayFormat.format(created) : ''
        const dayTitle =
            day === today.toDateString()
                ? t('header.notifications.today', { date })
                : day === yesterday.toDateString()
                  ? t('header.notifications.yesterday', { date })
                  : date

        const content = (
            <>
                {social ? (
                    <NotificationAvatar payload={item.payload} name={title} />
                ) : (
                    <span className={styles.glyph} data-tone={tone}>
                        <Icon size={18} aria-hidden="true" />
                    </span>
                )}
                <span className={styles.summary}>
                    <span className={styles.name}>{title}</span>
                    <span className={styles.description}>{description}</span>
                    {note && <span className={styles.note}>{note}</span>}
                </span>
            </>
        )
        return (
            <>
                {startsDay && (
                    <div className={styles.day} data-first={index === 0}>
                        {dayTitle}
                    </div>
                )}
                <article className={styles.row} data-divider={!startsDay && index > 0} data-note={!!note}>
                    {canOpen ? (
                        <button type="button" className={styles.entry} onClick={() => onOpen(item)}>
                            {content}
                        </button>
                    ) : (
                        <div className={styles.entry}>{content}</div>
                    )}
                    <div className={styles.tail}>
                        <div className={styles.time}>
                            <time dateTime={validDate ? created.toISOString() : undefined} title={date}>
                                {validDate ? timeFormat.format(created) : String(item.createdAt)}
                            </time>
                            {!item.read && (
                                <button
                                    type="button"
                                    className={styles.read}
                                    title={t('header.notifications.markRead')}
                                    aria-label={t('header.notifications.markRead') + ' · ' + title}
                                    disabled={marking}
                                    onClick={() => void mark(item.id)}
                                >
                                    <LuCheck size={15} aria-hidden="true" />
                                </button>
                            )}
                        </div>
                        {category === 'rooms' && roomAction(item, now)}
                    </div>
                </article>
            </>
        )
    }

    const error = loadError || loadMoreError
    const footer = error ? (
        <div className={styles.pagination} role="status">
            <span>{t(loadError ? 'header.notifications.loadError' : 'header.notifications.loadMoreError')}</span>
            <button type="button" className={styles.action} onClick={() => void (loadError ? refresh() : loadNext())}>
                {t('header.notifications.retry')}
            </button>
        </div>
    ) : loadingMore ? (
        <div className={styles.pagination} role="status">
            {t('header.notifications.loading')}
        </div>
    ) : null

    return (
        <>
            <div className={styles.head}>
                <div className={styles.heading}>
                    {t('header.notifications.title')}
                    {count > 0 && (
                        <span className={styles.count} aria-label={t('header.notifications.unreadCount', { count })}>
                            {count}
                        </span>
                    )}
                </div>
                <div className={styles.actions}>
                    <button
                        type="button"
                        title={markLabel}
                        aria-label={markLabel}
                        disabled={loading || loadError || marking || !count || (tab !== 'all' && missingUnread)}
                        onClick={() => void mark()}
                    >
                        <LuCheckCheck size={19} aria-hidden="true" />
                    </button>
                    {soundButton}
                </div>
            </div>
            <LayoutGroup id={panelId}>
                <div className={styles.tabs} role="tablist" aria-label={t('header.notifications.title')}>
                    {tabs.map((key, index) => {
                        const label = t(`header.notifications.tabs.${key}`)
                        const selected = key === tab
                        const unread = key === 'all' ? unreadCount > 0 || counts.all > 0 : counts[key] > 0
                        return (
                            <button
                                type="button"
                                key={key}
                                role="tab"
                                id={panelId + '-' + key}
                                aria-selected={selected}
                                aria-controls={panelId}
                                aria-label={unread ? t('header.notifications.hasUnread', { label }) : label}
                                tabIndex={selected ? 0 : -1}
                                title={t(`header.notifications.tabDescriptions.${key}`)}
                                onClick={() => selectTab(key)}
                                onKeyDown={event => onTabKeyDown(event, index)}
                            >
                                <span className={styles.tabLabel} data-unread={unread}>
                                    {label}
                                    {selected && (
                                        <motion.span
                                            className={styles.indicator}
                                            layoutId="notification-tab"
                                            transition={{ duration: reduceMotion ? 0 : 0.165, ease: 'easeOut' }}
                                        />
                                    )}
                                </span>
                            </button>
                        )
                    })}
                </div>
            </LayoutGroup>
            <div className={styles.body} data-tab={tab} role="tabpanel" id={panelId} aria-labelledby={panelId + '-' + tab}>
                {loading || (!items.length && hasMore && !error) ? (
                    <NotificationsShimmer />
                ) : items.length ? (
                    <VirtualNotificationsList
                        key={tab}
                        items={items}
                        initialPosition={initialPosition}
                        onSavePosition={savePosition}
                        onEndReached={canLoad ? loadNext : undefined}
                        footer={footer}
                    >
                        {renderRow}
                    </VirtualNotificationsList>
                ) : (
                    (footer ?? (
                        <div className={styles.empty}>
                            <LuInbox size={22} aria-hidden="true" />
                            <strong>{t('header.notifications.emptyTitle')}</strong>
                            <span>{t(tab === 'all' ? 'header.notifications.emptyAll' : 'header.notifications.emptyTab')}</span>
                        </div>
                    ))
                )}
            </div>
        </>
    )
}
