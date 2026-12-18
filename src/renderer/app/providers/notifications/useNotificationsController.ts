import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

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

type NotificationReadResponse = NotificationsUnreadCountResponse & {
    notification: NotificationItem
}

type NotificationCountersPayload = {
    unreadCount?: number
    unreadCounts?: NotificationUnreadCounts
}

type NotificationCreatedPayload = NotificationCountersPayload & {
    notification?: NotificationItem
}

type NotificationReadPayload = NotificationCountersPayload & {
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

function dedupeNotifications(items: NotificationItem[]): NotificationItem[] {
    const seen = new Set<string>()
    return items.filter(item => {
        if (seen.has(item.id)) return false
        seen.add(item.id)
        return true
    })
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
    const createdDuringRefreshRef = useRef<NotificationItem[]>([])
    const refreshOverflowRef = useRef(false)
    const readIdsRef = useRef(new Set<string>())
    const readAllVersionRef = useRef(0)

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
        createdDuringRefreshRef.current = []
        readIdsRef.current.clear()
        setHistory({ notifications: [], nextCursor: null, tabPages: {}, supportsPagination: false })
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

    const refreshNotifications = useCallback(async () => {
        if (userId === '-1') {
            resetNotifications()
            return
        }

        const generation = ++generationRef.current
        const unreadVersion = unreadVersionRef.current
        const readAllVersion = readAllVersionRef.current
        nextPagePendingRef.current = false
        refreshPendingRef.current = true
        createdDuringRefreshRef.current = []
        refreshOverflowRef.current = false
        readIdsRef.current.clear()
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

            const page = listPayload.notifications.map(item =>
                readIdsRef.current.has(item.id) || readAllVersion !== readAllVersionRef.current ? { ...item, read: true } : item,
            )
            const supportsPagination = typeof listPayload.hasMore === 'boolean'
            const retained = refreshOverflowRef.current
                ? createdDuringRefreshRef.current
                : dedupeNotifications([...createdDuringRefreshRef.current, ...page])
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
                readIdsRef.current.clear()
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
            const readAllVersion = readAllVersionRef.current
            readIdsRef.current.clear()
            nextPagePendingRef.current = true
            setLoadingMore(true)
            setLoadMoreError(null)
            try {
                const payload = await requestNotifications<NotificationsListResponse>(
                    '/notifications?limit=' + HISTORY_PAGE_SIZE + '&cursor=' + encodeURIComponent(cursor) + (filtered ? '&tab=' + tab : ''),
                )
                if (generation !== generationRef.current || historyVersion !== historyVersionRef.current) return
                const page = payload.notifications.map(item =>
                    readIdsRef.current.has(item.id) || readAllVersion !== readAllVersionRef.current ? { ...item, read: true } : item,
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
                    readIdsRef.current.clear()
                    setLoadingMore(false)
                }
            }
        },
        [nextCursor, refreshNotifications, requestNotifications, tabPages, unreadCounts, userId],
    )

    const markItemsLocally = useCallback((ids?: readonly string[], updated?: NotificationItem) => {
        const selected = ids && new Set(ids)
        if (!selected) readAllVersionRef.current += 1
        else if (refreshPendingRef.current || nextPagePendingRef.current) {
            for (const id of selected) readIdsRef.current.add(id)
        }
        const read = (item: NotificationItem): NotificationItem => (selected && !selected.has(item.id) ? item : (updated ?? { ...item, read: true }))
        createdDuringRefreshRef.current = createdDuringRefreshRef.current.map(read)
        setHistory(current => applyRead(current, read))
    }, [])

    const markNotificationRead = useCallback(
        async (id: string) => {
            if (userId === '-1') return

            const accountVersion = accountVersionRef.current
            const payload = await requestNotifications<NotificationReadResponse>(`/notifications/${encodeURIComponent(id)}/read`, {
                method: 'PATCH',
            })

            if (accountVersion !== accountVersionRef.current) return
            markItemsLocally([id], payload.notification)
            updateUnread(payload.count, payload.unreadCounts)
        },
        [markItemsLocally, requestNotifications, updateUnread, userId],
    )

    const markAllNotificationsRead = useCallback(
        async (tab: NotificationTab, visibleUnreadIds: readonly string[]) => {
            if (userId === '-1') return

            const accountVersion = accountVersionRef.current
            if (tab !== 'all' && !unreadCounts) {
                for (const id of visibleUnreadIds) {
                    if (accountVersion !== accountVersionRef.current) return
                    await markNotificationRead(id)
                }
                return
            }
            const readAllVersion = readAllVersionRef.current
            const result = await requestNotifications<NotificationsUnreadCountResponse & { notificationIds?: string[] }>(
                tab === 'all' ? '/notifications/read-all' : '/notifications/read-tab/' + tab,
                { method: 'PATCH' },
            )
            if (accountVersion !== accountVersionRef.current || readAllVersion !== readAllVersionRef.current) return
            markItemsLocally(tab === 'all' ? undefined : (result.notificationIds ?? []))
            updateUnread(result.count, result.unreadCounts)
        },
        [markItemsLocally, markNotificationRead, requestNotifications, unreadCounts, updateUnread, userId],
    )

    const handleNotificationCreated = useCallback(
        (payload: unknown) => {
            const data = payload as NotificationCreatedPayload | undefined
            if (!data?.notification) return

            if (refreshPendingRef.current) {
                const created = dedupeNotifications([data.notification, ...createdDuringRefreshRef.current])
                if (created.length > NOTIFICATIONS_PAGE_SIZE) refreshOverflowRef.current = true
                createdDuringRefreshRef.current = created.slice(0, NOTIFICATIONS_PAGE_SIZE)
            }
            const historyOpen = historyOpenRef.current
            const notification = data.notification
            setHistory(current => {
                const history = { ...current, notifications: dedupeNotifications([notification, ...current.notifications]) }
                return historyOpen ? history : limitHistory(history, NOTIFICATIONS_PAGE_SIZE)
            })
            updateUnread(data.unreadCount, data.unreadCounts)

            if (REALTIME_NOTIFICATION_TYPES.has(data.notification.type) && !data.notification.read) {
                const presentation = getNotificationPresentation(data.notification)
                toast.custom(presentation.tone, presentation.title, presentation.body)
                desktopApi.system.showNotification({
                    title: presentation.title,
                    body: presentation.body,
                })
            }
        },
        [updateUnread],
    )

    const handleNotificationRead = useCallback(
        (payload: unknown) => {
            const data = payload as NotificationReadPayload | undefined
            if (data?.notificationId) markItemsLocally([data.notificationId])
            else if (Array.isArray(data?.notificationIds)) markItemsLocally(data.notificationIds)
            updateUnread(data?.unreadCount, data?.unreadCounts)
        },
        [markItemsLocally, updateUnread],
    )

    const handleNotificationsReadAll = useCallback(
        (payload: unknown) => {
            const data = payload as NotificationCountersPayload | undefined
            markItemsLocally()
            updateUnread(data?.unreadCount, data?.unreadCounts)
        },
        [markItemsLocally, updateUnread],
    )

    useEffect(() => {
        resetNotifications()
        if (userId === '-1') {
            return
        }

        void refreshNotifications()
        return () => {
            accountVersionRef.current += 1
            generationRef.current += 1
        }
    }, [refreshNotifications, resetNotifications, userId])

    const notificationsValue = useMemo<NotificationsContextValue>(
        () => ({
            loading: notificationsLoading,
            loadError,
            loadingMore,
            loadMoreError,
            hasMore: nextCursor !== null,
            loadMore: loadMoreNotifications,
            notifications,
            tabPages,
            unreadCount,
            unreadCounts,
            refresh: refreshNotifications,
            setHistoryOpen,
            markRead: markNotificationRead,
            markAllRead: markAllNotificationsRead,
        }),
        [
            loadError,
            loadMoreError,
            loadMoreNotifications,
            loadingMore,
            nextCursor,
            markAllNotificationsRead,
            markNotificationRead,
            notifications,
            notificationsLoading,
            tabPages,
            unreadCount,
            unreadCounts,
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
