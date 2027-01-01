import { useEffect, useRef } from 'react'

import { useNotifications } from '@app/providers/notifications'

export function useFriendshipUpdates(onUpdate: (type: 'friend.requested' | 'friend.accepted') => void, userId?: string) {
    const { notifications } = useNotifications()
    const notification = notifications.find(
        item => (item.type === 'friend.requested' || item.type === 'friend.accepted') && (!userId || item.payload?.userId === userId),
    )
    const lastSeen = useRef(notification?.id)

    useEffect(() => {
        if (!notification || notification.id === lastSeen.current) return
        lastSeen.current = notification.id
        if (notification.type === 'friend.accepted' || notification.type === 'friend.requested') onUpdate(notification.type)
    }, [notification, onUpdate])
}
