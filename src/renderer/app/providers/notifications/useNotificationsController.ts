import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { REALTIME_NOTIFICATION_TYPES } from '@common/notificationPresentation'
import { getNotificationPresentation } from '@app/providers/notifications/presentation'
import rendererHttpClient from '@shared/api/http/client'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type {
    NotificationItem,
    NotificationPage,
    NotificationsContextValue,
    NotificationTab,
    NotificationUnreadCounts,
} from '@app/providers/notifications/types'

type NotificationsListResponse = {
    unreadCounts?: NotificationUnreadCounts
    notifications: NotificationItem[]
    hasMore?: boolean
    nextCursor?: string | null
    ok: true
}

type NotificationsUnreadCountResponse = {
    unreadCounts?: NotificationUnreadCounts
    count: number
    ok: true
}

type NotificationCreatedPayload = {
    userId?: string
    notification?: NotificationItem
}

type NotificationReadPayload = {
    userId?: string
    notificationId?: string
    notificationIds?: string[]
}

type NotificationsControllerResult = {
    notificationsValue: NotificationsContextValue
    handleNotificationCreated: (payload: unknown) => void
    handleNotificationRead: (payload: unknown) => void
    handleNotificationsReadAll: (payload: unknown) => void
}

type NotificationHistory = NotificationPage & {
    tabPages: NotificationsContextValue['tabPages']
    supportsPagination: boolean
}

const NOTIFICATIONS_PAGE_SIZE = 20
const HISTORY_PAGE_SIZE = 50
const ROOM_NOTIFICATION_WINDOW_MS = 11 * 60 * 1000

// A read receipt can arrive before the corresponding creation event. Keep it across page loads
// for the backend's notification retention window, scoped to the current account.
function rememberReadIds(receipts: Map<string, number>, ids: Iterable<string>) {
    const now = Date.now()
    const cutoff = now - 7 * 24 * 60 * 60 * 1000
    for (const [id, receivedAt] of receipts) {
        if (receivedAt > cutoff) break
        receipts.delete(id)
    }
    for (const id of ids) {
        if (!receipts.has(id)) receipts.set(id, now)
    }
}

function dedupeNotifications(items: NotificationItem[]): NotificationItem[] {
    const seen = new Set<string>()
    return items.filter(item => {
        if (seen.has(item.id)) return false
        seen.add(item.id)
        return true
    })
}

function mergeCreated(items: NotificationItem[], created: NotificationItem[]) {
    if (!created.length) return items
    // Keep the richer list payload (e.g. actor avatars) when a delayed event repeats an existing row.
    return dedupeNotifications([...items, ...created]).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id.localeCompare(a.id),
    )
}

function applyRead(history: NotificationHistory, read: (item: NotificationItem) => NotificationItem): NotificationHistory {
    const tabPages = { ...history.tabPages }
    for (const [tab, page] of Object.entries(history.tabPages)) {
        tabPages[tab as NotificationTab] = { ...page, notifications: page.notifications.map(read) }
    }
    return { ...history, tabPages, notifications: history.notifications.map(read) }
}

function limitHistory(history: NotificationHistory, limit: number): NotificationHistory {
    if (history.notifications.length <= limit) return { ...history, tabPages: {} }
    const notifications = history.notifications.slice(0, limit)
    return {
        ...history,
        tabPages: {},
        notifications,
        nextCursor: history.supportsPagination ? notifications[notifications.length - 1].id : null,
    }
}

export function useNotificationsController(userId: string): NotificationsControllerResult {
    const [{ notifications, nextCursor, tabPages }, setHistory] = useState<NotificationHistory>({
        notifications: [],
        tabPages: {},
        nextCursor: null,
        supportsPagination: false,
    })
    const [notificationsLoading, setNotificationsLoading] = useState(false)
    const [loadError, setLoadError] = useState(false)
    const [liveRoomNotifications, setLiveRoomNotifications] = useState<NotificationItem[]>([])
    const [{ unreadCount, unreadCounts }, setUnread] = useState<{ unreadCount: number; unreadCounts?: NotificationUnreadCounts }>({ unreadCount: 0 })
    const [loadingMore, setLoadingMore] = useState(false)
    const [loadMoreError, setLoadMoreError] = useState<NotificationTab | null>(null)
    const generationRef = useRef(0)
    // Reopening the panel refreshes the list, but should not cancel a tab's pending read operations.
    const accountVersionRef = useRef(0)
    const historyOpenRef = useRef(false)
    const historyVersionRef = useRef(0)
    const nextPagePendingRef = useRef(false)
    const refreshPendingRef = useRef(false)
    const unreadVersionRef = useRef(0)
    const counterTimerRef = useRef<number | undefined>(undefined)
    const counterRequestRef = useRef<symbol | undefined>(undefined)
    const historyItemsRef = useRef<NotificationItem[]>([])
    const createdDuringRefreshRef = useRef<NotificationItem[]>([])
    const refreshOverflowRef = useRef(false)
    const readIdsRef = useRef(new Map<string, number>())
    const unreadAfterReadAllRef = useRef<ReadonlySet<string> | undefined>(undefined)

    useLayoutEffect(() => {
        historyItemsRef.current = [...notifications, ...Object.values(tabPages).flatMap(page => page.notifications)]
    }, [notifications, tabPages])

    const requestNotifications = useCallback(
        async <T>(path: string, options?: { body?: unknown; method?: 'GET' | 'PATCH' | 'POST' | 'PUT' | 'DELETE' }): Promise<T> => {
            const response = await rendererHttpClient.request<T>({
                url: path,
                method: options?.method || 'GET',
                auth: true,
                body: options?.body,
                timeoutMs: 30000,
                headers: {
                    Accept: 'application/json',
                },
            })

            const payload = response.data as any
            if (!response.ok || payload?.ok === false) {
                throw new Error(payload?.message || payload?.error || 'Request failed')
            }

            return payload as T
        },
        [],
    )

    const updateUnread = useCallback((total?: number, counts?: NotificationUnreadCounts) => {
        const count = counts?.all ?? total
        if (typeof count !== 'number') return
        unreadVersionRef.current += 1
        setUnread({ unreadCount: count, unreadCounts: counts })
    }, [])

    const resetNotifications = useCallback((): void => {
        generationRef.current += 1
        nextPagePendingRef.current = false
        refreshPendingRef.current = false
        counterRequestRef.current = undefined
        historyItemsRef.current = []
        createdDuringRefreshRef.current = []
        readIdsRef.current.clear()
        unreadAfterReadAllRef.current = undefined
        setHistory({ notifications: [], nextCursor: null, tabPages: {}, supportsPagination: false })
        setLiveRoomNotifications([])
        setUnread({ unreadCount: 0 })
        setNotificationsLoading(false)
        setLoadError(false)
        setLoadingMore(false)
        setLoadMoreError(null)
    }, [])

    const setHistoryOpen = useCallback((open: boolean) => {
        if (historyOpenRef.current === open) return
        historyOpenRef.current = open
        if (open) return
        historyVersionRef.current += 1
        setHistory(current => limitHistory(current, NOTIFICATIONS_PAGE_SIZE))
        setLoadMoreError(null)
    }, [])

    const getRecentRoomNotifications = useCallback(async () => {
        if (userId === '-1') return []
        const account = accountVersionRef.current
        const cutoff = Date.now() - ROOM_NOTIFICATION_WINDOW_MS
        const items: NotificationItem[] = []
        let cursor: string | null = null
        do {
            const payload: NotificationsListResponse = await requestNotifications<NotificationsListResponse>(
                '/notifications?tab=rooms&limit=' + HISTORY_PAGE_SIZE + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
            )
            if (account !== accountVersionRef.current) return []
            items.push(...payload.notifications.filter(item => new Date(item.createdAt).getTime() >= cutoff))
            const oldest = payload.notifications.at(-1)
            if (!oldest || new Date(oldest.createdAt).getTime() < cutoff || !payload.hasMore || payload.nextCursor === cursor) break
            cursor = payload.nextCursor ?? null
        } while (cursor)
        return dedupeNotifications(items)
    }, [requestNotifications, userId])

    const refreshNotifications = useCallback(async () => {
        if (userId === '-1') {
            resetNotifications()
            return
        }

        const generation = ++generationRef.current
        const unreadVersion = unreadVersionRef.current
        nextPagePendingRef.current = false
        refreshPendingRef.current = true
        createdDuringRefreshRef.current = []
        refreshOverflowRef.current = false
        setNotificationsLoading(true)
        setLoadError(false)
        setLoadingMore(false)
        setLoadMoreError(null)
        setHistory(current => ({ ...current, nextCursor: null }))
        try {
            const listPayload = await requestNotifications<NotificationsListResponse>(
                '/notifications?limit=' + (historyOpenRef.current ? HISTORY_PAGE_SIZE : NOTIFICATIONS_PAGE_SIZE),
            )
            if (generation !== generationRef.current) return
            // Older servers only expose the account total through a separate endpoint.
            const legacy =
                !listPayload.unreadCounts && unreadVersion === unreadVersionRef.current
                    ? await requestNotifications<NotificationsUnreadCountResponse>('/notifications/unread-count')
                    : undefined
            if (generation !== generationRef.current) return

            rememberReadIds(
                readIdsRef.current,
                listPayload.notifications.filter(item => item.read).map(item => item.id),
            )
            const supportsPagination = typeof listPayload.hasMore === 'boolean'
            const merged = mergeCreated(listPayload.notifications, createdDuringRefreshRef.current)
            const retained = (refreshOverflowRef.current ? merged.slice(0, NOTIFICATIONS_PAGE_SIZE) : merged).map(item =>
                !item.read && readIdsRef.current.has(item.id) ? { ...item, read: true } : item,
            )
            const history: NotificationHistory = {
                notifications: retained,
                tabPages: {},
                supportsPagination,
                nextCursor:
                    refreshOverflowRef.current && supportsPagination
                        ? (retained[retained.length - 1]?.id ?? null)
                        : listPayload.hasMore && listPayload.nextCursor
                          ? listPayload.nextCursor
                          : null,
            }
            setHistory(historyOpenRef.current ? history : limitHistory(history, NOTIFICATIONS_PAGE_SIZE))
            if (unreadVersion === unreadVersionRef.current) updateUnread(legacy?.count, listPayload.unreadCounts ?? legacy?.unreadCounts)
        } catch {
            if (generation !== generationRef.current) return
            setLoadError(true)
        } finally {
            if (generation === generationRef.current) {
                refreshPendingRef.current = false
                createdDuringRefreshRef.current = []
                setNotificationsLoading(false)
            }
        }
    }, [requestNotifications, resetNotifications, updateUnread, userId])

    const loadMoreNotifications = useCallback(
        async (tab: NotificationTab) => {
            const filtered = tab !== 'all' && !!unreadCounts
            const previous = filtered ? tabPages[tab] : undefined
            const cursor = previous ? previous.nextCursor : nextCursor
            if (userId === '-1' || !historyOpenRef.current || !cursor || refreshPendingRef.current || nextPagePendingRef.current) return
            const generation = generationRef.current
            const historyVersion = historyVersionRef.current
            unreadAfterReadAllRef.current = undefined
            nextPagePendingRef.current = true
            setLoadingMore(true)
            setLoadMoreError(null)
            try {
                const payload = await requestNotifications<NotificationsListResponse>(
                    '/notifications?limit=' + HISTORY_PAGE_SIZE + '&cursor=' + encodeURIComponent(cursor) + (filtered ? '&tab=' + tab : ''),
                )
                if (generation !== generationRef.current || historyVersion !== historyVersionRef.current) return
                const page = payload.notifications.map(item =>
                    readIdsRef.current.has(item.id) || unreadAfterReadAllRef.current?.has(item.id) === false ? { ...item, read: true } : item,
                )
                rememberReadIds(
                    readIdsRef.current,
                    page.filter(item => item.read).map(item => item.id),
                )
                const next = payload.hasMore && payload.nextCursor && payload.nextCursor !== cursor ? payload.nextCursor : null
                setHistory(current => {
                    if (current.nextCursor !== nextCursor) return current
                    if (filtered) {
                        const extra = {
                            notifications: dedupeNotifications([...(current.tabPages[tab]?.notifications ?? []), ...page]),
                            nextCursor: next,
                        }
                        return { ...current, tabPages: { ...current.tabPages, [tab]: extra } }
                    }
                    // Once the global feed catches up with a tab, it becomes the next starting point for that tab.
                    const tabPages = { ...current.tabPages }
                    for (const [key, extra] of Object.entries(tabPages)) {
                        if (!next || page.some(item => item.id === extra.nextCursor)) delete tabPages[key as NotificationTab]
                    }
                    return { ...current, tabPages, notifications: dedupeNotifications([...current.notifications, ...page]), nextCursor: next }
                })
            } catch (error) {
                if (generation !== generationRef.current || historyVersion !== historyVersionRef.current) return
                if (error instanceof Error && error.message === 'Invalid notification cursor') await refreshNotifications()
                else setLoadMoreError(tab)
            } finally {
                if (generation === generationRef.current) {
                    nextPagePendingRef.current = false
                    unreadAfterReadAllRef.current = undefined
                    setLoadingMore(false)
                }
            }
        },
        [nextCursor, refreshNotifications, requestNotifications, tabPages, unreadCounts, userId],
    )

    const markItemsLocally = useCallback((ids: readonly string[]) => {
        const selected = new Set(ids)
        rememberReadIds(readIdsRef.current, selected)
        const read = (item: NotificationItem): NotificationItem => (selected.has(item.id) && !item.read ? { ...item, read: true } : item)
        createdDuringRefreshRef.current = createdDuringRefreshRef.current.map(read)
        setHistory(current => applyRead(current, read))
    }, [])

    const markLoadedReadExcept = useCallback((unreadIds: ReadonlySet<string>) => {
        if (nextPagePendingRef.current) unreadAfterReadAllRef.current = unreadIds
        const read = (item: NotificationItem): NotificationItem => (item.read || unreadIds.has(item.id) ? item : { ...item, read: true })
        rememberReadIds(
            readIdsRef.current,
            historyItemsRef.current.filter(item => !unreadIds.has(item.id)).map(item => item.id),
        )
        createdDuringRefreshRef.current = createdDuringRefreshRef.current.map(read)
        setHistory(current => applyRead(current, read))
    }, [])

    const verifyReadAllHead = useCallback(
        async (account: number) => {
            const head = await requestNotifications<NotificationsListResponse>('/notifications?limit=' + HISTORY_PAGE_SIZE).catch(() => undefined)
            if (account !== accountVersionRef.current || !head) return
            markItemsLocally(head.notifications.filter(item => item.read).map(item => item.id))
            return head
        },
        [markItemsLocally, requestNotifications],
    )

    const refreshUnread = useCallback(
        async (account: number, readAll = false) => {
            window.clearTimeout(counterTimerRef.current)
            counterTimerRef.current = undefined
            const request = Symbol()
            const unread = unreadVersionRef.current
            counterRequestRef.current = request
            try {
                const counters = await requestNotifications<NotificationsUnreadCountResponse>('/notifications/unread-count')
                if (account === accountVersionRef.current && counterRequestRef.current === request && unread === unreadVersionRef.current) {
                    if (readAll && counters.count === 0) markLoadedReadExcept(new Set())
                    updateUnread(counters.count, counters.unreadCounts)
                }
                if (readAll && account === accountVersionRef.current) await verifyReadAllHead(account)
            } catch {
                // Keep the read flags and the last known counters until the next successful update.
            }
        },
        [markLoadedReadExcept, requestNotifications, updateUnread, verifyReadAllHead],
    )

    // Socket deliveries can cross both PATCH responses and each other, even for different IDs.
    // Apply the rows immediately, then fetch one current counter snapshot per burst.
    const reconcileSocketCounters = useCallback(() => {
        unreadVersionRef.current += 1
        if (counterTimerRef.current !== undefined) return
        const account = accountVersionRef.current
        counterTimerRef.current = window.setTimeout(() => void refreshUnread(account), 100)
    }, [refreshUnread])

    const applyReadResponse = useCallback(
        async (started: { account: number; unread: number }, payload: NotificationsUnreadCountResponse, ids: readonly string[], readAll = false) => {
            if (started.account !== accountVersionRef.current) return
            markItemsLocally(ids)
            if (started.unread === unreadVersionRef.current) {
                if (readAll && payload.count === 0) markLoadedReadExcept(new Set())
                updateUnread(payload.count, payload.unreadCounts)
                if (readAll) await verifyReadAllHead(started.account)
            } else await refreshUnread(started.account, readAll)
        },
        [markItemsLocally, markLoadedReadExcept, refreshUnread, updateUnread, verifyReadAllHead],
    )

    const markNotificationRead = useCallback(
        async (id: string) => {
            if (userId === '-1') return

            const started = { account: accountVersionRef.current, unread: unreadVersionRef.current }
            const payload = await requestNotifications<NotificationsUnreadCountResponse>(`/notifications/${encodeURIComponent(id)}/read`, {
                method: 'PATCH',
            })

            await applyReadResponse(started, payload, [id])
        },
        [applyReadResponse, requestNotifications, userId],
    )

    const markAllNotificationsRead = useCallback(
        async (tab: NotificationTab, visibleUnreadIds: readonly string[]) => {
            if (userId === '-1') return
            const started = { account: accountVersionRef.current, unread: unreadVersionRef.current }
            if (tab !== 'all' && !unreadCounts) {
                for (const id of visibleUnreadIds) {
                    if (started.account !== accountVersionRef.current) return
                    await markNotificationRead(id)
                }
                return
            }

            const loadedIds = tab === 'all' ? historyItemsRef.current.map(item => item.id) : visibleUnreadIds
            const target = tab === 'all' && unreadCounts?.desktop !== undefined ? 'desktop' : tab
            const result = await requestNotifications<NotificationsUnreadCountResponse & { notificationIds?: string[] }>(
                target === 'all' ? '/notifications/read-all' : '/notifications/read-tab/' + target,
                { method: 'PATCH' },
            )
            await applyReadResponse(started, result, result.notificationIds ?? loadedIds, tab === 'all' && !result.notificationIds)
        },
        [applyReadResponse, markNotificationRead, requestNotifications, unreadCounts, userId],
    )

    const handleNotificationCreated = useCallback(
        (payload: unknown) => {
            const data = payload as NotificationCreatedPayload | undefined
            if (userId === '-1' || !data?.notification || (data.userId && data.userId !== userId)) return

            const item = data.notification
            const notification = !item.read && readIdsRef.current.has(item.id) ? { ...item, read: true } : item
            if (refreshPendingRef.current) {
                const created = mergeCreated(createdDuringRefreshRef.current, [notification])
                if (created.length > NOTIFICATIONS_PAGE_SIZE) refreshOverflowRef.current = true
                createdDuringRefreshRef.current = created.slice(0, NOTIFICATIONS_PAGE_SIZE)
            }
            const historyOpen = historyOpenRef.current
            setHistory(current => {
                const history = { ...current, notifications: mergeCreated(current.notifications, [notification]) }
                return historyOpen ? history : limitHistory(history, NOTIFICATIONS_PAGE_SIZE)
            })
            reconcileSocketCounters()
            if (notification.read) {
                markItemsLocally([notification.id])
                return
            }

            if (REALTIME_NOTIFICATION_TYPES.has(notification.type) && !historyItemsRef.current.some(row => row.id === notification.id)) {
                const presentation = getNotificationPresentation(notification)
                const roomNotification = notification.type === 'listening.friend.invite' || notification.type === 'listening.friend.request'
                if (roomNotification) {
                    setLiveRoomNotifications(current =>
                        mergeCreated(
                            current.filter(item => new Date(item.createdAt).getTime() >= Date.now() - ROOM_NOTIFICATION_WINDOW_MS),
                            [notification],
                        ),
                    )
                } else toast.custom(presentation.tone, presentation.title, presentation.body)
                if (!roomNotification || !document.hasFocus()) {
                    desktopApi.system.showNotification({
                        title: presentation.title,
                        body: presentation.body,
                    })
                }
            }
        },
        [markItemsLocally, reconcileSocketCounters, userId],
    )

    const handleNotificationRead = useCallback(
        (payload: unknown) => {
            const data = payload as NotificationReadPayload | undefined
            if (userId === '-1' || (data?.userId && data.userId !== userId)) return
            const ids = data?.notificationId ? [data.notificationId] : data?.notificationIds
            if (Array.isArray(ids)) markItemsLocally(ids)
            reconcileSocketCounters()
        },
        [markItemsLocally, reconcileSocketCounters, userId],
    )

    const handleNotificationsReadAll = useCallback(
        async (payload: unknown) => {
            const data = payload as NotificationReadPayload | undefined
            if (userId === '-1' || (data?.userId && data.userId !== userId)) return
            if (Array.isArray(data?.notificationIds)) return handleNotificationRead(data)
            const account = accountVersionRef.current
            const unread = ++unreadVersionRef.current
            const loadedUnreadIds = new Set(historyItemsRef.current.filter(item => !item.read).map(item => item.id))
            const isCurrent = () => account === accountVersionRef.current && unread === unreadVersionRef.current
            try {
                // Older servers omit IDs. Include rows whose creation events have not arrived yet,
                // without replacing loaded history or losing the per-tab cursors.
                const head = await verifyReadAllHead(account)
                if (account !== accountVersionRef.current) return
                const counters = head?.unreadCounts
                    ? { count: head.unreadCounts.all, unreadCounts: head.unreadCounts }
                    : await requestNotifications<NotificationsUnreadCountResponse>('/notifications/unread-count')
                if (account !== accountVersionRef.current) return
                if (counters.count === 0) markItemsLocally([...loadedUnreadIds])
                if (!isCurrent()) return
                if (counters.count === 0) {
                    markLoadedReadExcept(new Set())
                } else if (head) {
                    const stillUnread = new Set(head.notifications.filter(item => !item.read).map(item => item.id))
                    if (head.hasMore === false || stillUnread.size === head.unreadCounts?.all) markLoadedReadExcept(stillUnread)
                }
                updateUnread(counters.count, counters.unreadCounts)
            } catch {
                // The event could be delayed. Preserve the current rows and counters when verification fails.
            }
        },
        [handleNotificationRead, markItemsLocally, markLoadedReadExcept, requestNotifications, updateUnread, userId, verifyReadAllHead],
    )

    useLayoutEffect(() => {
        resetNotifications()
        if (userId === '-1') {
            return
        }

        void refreshNotifications()
        return () => {
            window.clearTimeout(counterTimerRef.current)
            counterTimerRef.current = undefined
            accountVersionRef.current += 1
            generationRef.current += 1
        }
    }, [refreshNotifications, resetNotifications, userId])

    const visibleHistory = useMemo(() => {
        let hiddenUnread = 0
        const items = notifications.filter(item => {
            if (item.category !== 'achievement') return true
            if (!item.read) hiddenUnread++
            return false
        })
        const count = unreadCounts?.desktop ?? Math.max(0, unreadCount - hiddenUnread)
        return {
            notifications: items,
            unreadCount: count,
            unreadCounts: unreadCounts && count !== unreadCounts.all ? { ...unreadCounts, all: count } : unreadCounts,
        }
    }, [notifications, unreadCount, unreadCounts])

    const notificationsValue = useMemo<NotificationsContextValue>(
        () => ({
            loading: notificationsLoading,
            loadError,
            loadingMore,
            loadMoreError,
            hasMore: nextCursor !== null,
            loadMore: loadMoreNotifications,
            ...visibleHistory,
            liveRoomNotifications,
            getRecentRoomNotifications,
            tabPages,
            refresh: refreshNotifications,
            setHistoryOpen,
            markRead: markNotificationRead,
            markAllRead: markAllNotificationsRead,
        }),
        [
            loadError,
            liveRoomNotifications,
            getRecentRoomNotifications,
            loadMoreError,
            loadMoreNotifications,
            loadingMore,
            nextCursor,
            markAllNotificationsRead,
            markNotificationRead,
            notificationsLoading,
            tabPages,
            visibleHistory,
            refreshNotifications,
            setHistoryOpen,
        ],
    )

    return {
        notificationsValue,
        handleNotificationCreated,
        handleNotificationRead,
        handleNotificationsReadAll,
    }
}
