import { useEffect, useRef } from 'react'

import { useNotifications } from '@app/providers/notifications'

export function useFriendshipUpdates(refetch: () => Promise<unknown>, userId?: string) {
    const { notifications } = useNotifications()
    const notificationId = notifications.find(
        item => (item.type === 'friend.requested' || item.type === 'friend.accepted') && (!userId || item.payload?.userId === userId),
    )?.id
    const lastSeen = useRef(notificationId)

    useEffect(() => {
        if (!notificationId || notificationId === lastSeen.current) return
        lastSeen.current = notificationId
        void refetch().catch(() => undefined)
    }, [notificationId, refetch])
}
