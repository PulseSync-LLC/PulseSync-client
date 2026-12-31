import type { NotificationItem } from '@common/notificationPresentation'
import type { ReactNode } from 'react'
export type { NotificationCategory, NotificationItem } from '@common/notificationPresentation'

export type NotificationTab = 'all' | 'friends' | 'rooms' | 'addons' | 'subscription'
export type NotificationUnreadCounts = Record<NotificationTab, number> & { desktop?: number }
export type NotificationPage = {
    notifications: NotificationItem[]
    nextCursor: string | null
}

export type NotificationsContextValue = {
    hasMore: boolean
    loadingMore: boolean
    loadMoreError: NotificationTab | null
    loadMore: (tab: NotificationTab) => Promise<void>
    loading: boolean
    loadError: boolean
    notifications: NotificationItem[]
    liveRoomNotifications: NotificationItem[]
    getRecentRoomNotifications: () => Promise<NotificationItem[]>
    tabPages: Partial<Record<NotificationTab, NotificationPage>>
    unreadCount: number
    unreadCounts?: NotificationUnreadCounts
    refresh: () => Promise<void>
    setHistoryOpen: (open: boolean) => void
    markRead: (id: string) => Promise<void>
    markAllRead: (tab: NotificationTab, visibleUnreadIds: readonly string[]) => Promise<void>
}

export type NotificationsProviderProps = {
    children: ReactNode
    value: NotificationsContextValue
}
