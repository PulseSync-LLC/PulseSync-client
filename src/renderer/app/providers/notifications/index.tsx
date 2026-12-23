import { createContext, useContext } from 'react'

import type { NotificationsContextValue, NotificationsProviderProps } from '@app/providers/notifications/types'

const noop = async (): Promise<void> => undefined

const defaultNotificationsContextValue: NotificationsContextValue = {
    hasMore: false,
    loadingMore: false,
    loadMoreError: null,
    loadMore: noop,
    loading: false,
    loadError: false,
    notifications: [],
    liveRoomNotifications: [],
    getRecentRoomNotifications: async () => [],
    tabPages: {},
    unreadCount: 0,
    refresh: noop,
    setHistoryOpen: () => undefined,
    markRead: noop,
    markAllRead: noop,
}

export const NotificationsContext = createContext<NotificationsContextValue>(defaultNotificationsContextValue)

export function NotificationsProvider({ children, value }: NotificationsProviderProps) {
    return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
}

export function useNotifications() {
    return useContext(NotificationsContext)
}
