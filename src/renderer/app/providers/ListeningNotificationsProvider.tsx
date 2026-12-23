import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'

import { listeningUuid } from '@common/listening/validation'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import { useFriends } from './FriendsProvider'
import { useListening } from './ListeningProvider'
import { useNotifications } from './notifications'
import { getNotificationPresentation } from './notifications/presentation'

import type { NotificationItem } from './notifications/types'
import type { ListeningOperation, ListeningRoom } from '@common/listening/types'
import type { PropsWithChildren } from 'react'

type RoomOperation = Extract<ListeningOperation, { type: 'join' | 'inviteFriendToRoom' }>
type Handled = { status: 'done' | 'hidden'; expiresAt: number }
type RequestState = { roomId: string; error: boolean; items: NotificationItem[] }

export function getRoomNotificationOperation(item: NotificationItem, now = Date.now()): RoomOperation | null {
    const expiresAt = item.payload?.expiresAt
    if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null
    if (item.type === 'listening.friend.invite') {
        const code = item.payload?.code
        return typeof code === 'string' && /^[2-9A-HJ-NP-Z]{12}$/u.test(code) ? { type: 'join', invitation: code } : null
    }
    const { userId, roomId } = item.payload ?? {}
    return item.type === 'listening.friend.request' && typeof userId === 'string' && userId.length > 0 && listeningUuid(roomId)
        ? { type: 'inviteFriendToRoom', userId, roomId }
        : null
}

function canRun(operation: RoomOperation, listening: ReturnType<typeof useListening>, friendsEnabled: boolean): boolean {
    if (!friendsEnabled || !listening.available) return false
    if (operation.type === 'join') return !listening.room
    const { room } = listening
    return (
        listening.friendRoomsAvailable === true &&
        listening.connection === 'connected' &&
        room?.status === 'open' &&
        room.roomId === operation.roomId &&
        room.ownerUserId === listening.userId &&
        (room.participantLimit === undefined || room.participants.length < room.participantLimit)
    )
}

function loadHandled(key: string): Record<string, Handled> {
    try {
        const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, Handled>
        return Object.fromEntries(
            Object.entries(saved).filter(([, entry]) => entry?.expiresAt > Date.now() && ['done', 'hidden'].includes(entry.status)),
        )
    } catch {
        return {}
    }
}

interface RoomNotifications {
    pending: boolean
    handled: Record<string, Handled>
    canRun: (operation: RoomOperation) => boolean
    run: (item: NotificationItem) => Promise<boolean>
    hide: (item: NotificationItem) => void
    requests: NotificationItem[]
    error: boolean
    retry: () => void
}

const Context = createContext<RoomNotifications>({
    pending: false,
    handled: {},
    canRun: () => false,
    run: async () => false,
    hide: () => {},
    requests: [],
    error: false,
    retry: () => {},
})
export const useListeningNotifications = () => useContext(Context)

export default function ListeningNotificationsProvider({
    children,
    userId,
    onNavigate,
}: PropsWithChildren<{ userId: string; onNavigate: () => void }>) {
    const { t } = useTranslation()
    const { available: friendsEnabled, loading: friendsLoading } = useFriends()
    const listening = useListening()
    const { notifications, tabPages, liveRoomNotifications, getRecentRoomNotifications, markRead } = useNotifications()
    const storageKey = `listening.handledNotifications.${userId}`
    const [handled, setHandled] = useState(() => loadHandled(storageKey))
    const [pending, setPending] = useState(false)
    const pendingRef = useRef(false)
    const active = useRef(true)
    const [loaded, setLoaded] = useState<RequestState | null>(null)
    const [revision, setRevision] = useState(0)
    const [, setExpiryTick] = useState(0)
    const presented = useRef(new Map<string, number>())
    const previousRoom = useRef<ListeningRoom | null>(null)
    const { room, userId: listeningUserId } = listening
    const roomId = friendsEnabled && listening.room?.ownerUserId === listening.userId ? listening.room?.roomId : undefined

    useEffect(() => {
        const previous = previousRoom.current
        if (previous && room?.roomId === previous.roomId && room.revision <= previous.revision) return
        previousRoom.current = room
        if (!listeningUserId || !room || previous?.roomId !== room.roomId || room.status === 'closed') return

        if (previous.hostUserId !== listeningUserId && room.hostUserId === listeningUserId && room.controller?.connection === 'online')
            toast.custom('success', t('pages.joint.nowHosting'))
        else if (previous.ownerUserId !== listeningUserId && room.ownerUserId === listeningUserId)
            toast.custom('success', t('pages.joint.nowOwnRoom'))
    }, [listeningUserId, room, t])

    useEffect(() => {
        active.current = true
        return () => {
            active.current = false
            for (const id of presented.current.keys()) toast.dismiss(`listening-room-${id}`)
        }
    }, [])

    useEffect(() => {
        if (!roomId) return
        let current = true
        setLoaded({ roomId, error: false, items: [] })
        void getRecentRoomNotifications().then(
            items => {
                if (current) setLoaded({ roomId, error: false, items })
            },
            () => {
                if (current) setLoaded({ roomId, error: true, items: [] })
            },
        )
        return () => {
            current = false
        }
    }, [getRecentRoomNotifications, roomId, revision])

    const currentPage = loaded?.roomId === roomId ? loaded : null
    const allRoomItems = [...(currentPage?.items ?? []), ...notifications, ...(tabPages.rooms?.notifications ?? []), ...liveRoomNotifications]
    const now = Date.now()
    const latestRequests = new Map<string, NotificationItem>()
    for (const item of allRoomItems) {
        const operation = getRoomNotificationOperation(item, now)
        if (operation?.type !== 'inviteFriendToRoom' || operation.roomId !== roomId) continue
        const previous = latestRequests.get(operation.userId)
        if (!previous || new Date(item.createdAt).getTime() > new Date(previous.createdAt).getTime()) latestRequests.set(operation.userId, item)
    }
    const requests = [...latestRequests.values()]
        .filter(item => !handled[item.id] && !listening.room?.participants.some(participant => participant.userId === item.payload?.userId))
        .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
    const nextExpiry = Math.min(...requests.map(item => Number(item.payload?.expiresAt)))
    useEffect(() => {
        if (!Number.isFinite(nextExpiry)) return
        const timer = window.setTimeout(() => setExpiryTick(current => current + 1), Math.max(0, nextExpiry - Date.now()))
        return () => window.clearTimeout(timer)
    }, [nextExpiry])

    const remember = (item: NotificationItem, status: Handled['status']) => {
        const operation = getRoomNotificationOperation(item)
        const related =
            operation?.type === 'inviteFriendToRoom'
                ? allRoomItems.filter(
                      candidate =>
                          candidate.type === item.type &&
                          candidate.payload?.roomId === operation.roomId &&
                          candidate.payload?.userId === operation.userId &&
                          new Date(candidate.createdAt).getTime() <= new Date(item.createdAt).getTime(),
                  )
                : [item]
        setHandled(previous => {
            const next = Object.fromEntries(Object.entries(previous).filter(([, value]) => value.expiresAt > Date.now()))
            for (const candidate of [...related, item]) next[candidate.id] = { status, expiresAt: Number(candidate.payload?.expiresAt) || Date.now() }
            return next
        })
        toast.dismiss(`listening-room-${item.id}`)
        if (!item.read) void markRead(item.id).catch(() => undefined)
    }

    useEffect(() => {
        try {
            sessionStorage.setItem(storageKey, JSON.stringify(handled))
        } catch {
            /* The in-memory state still works. */
        }
    }, [handled, storageKey])

    const run = async (item: NotificationItem): Promise<boolean> => {
        if (!active.current || pendingRef.current || handled[item.id]) return false
        const operation = getRoomNotificationOperation(item)
        if (!operation || !canRun(operation, listening, friendsEnabled)) {
            toast.custom('error', t('common.errorTitle'), t(!operation ? 'header.notifications.roomActionExpired' : 'pages.joint.errors.UNAVAILABLE'))
            toast.dismiss(`listening-room-${item.id}`)
            return false
        }
        pendingRef.current = true
        setPending(true)
        try {
            const result = await desktopApi.listening.run(operation)
            if (!active.current) return false
            if (!result.ok) throw new Error(result.error ?? 'UNAVAILABLE')
            remember(item, 'done')
            if (operation.type === 'join') onNavigate()
            else toast.custom('success', t('pages.joint.ui.inviteSent'))
            return true
        } catch (error) {
            if (!active.current) return false
            const code = error instanceof Error ? error.message : 'UNAVAILABLE'
            const message =
                operation.type === 'inviteFriendToRoom' && code === 'ALREADY_IN_ROOM'
                    ? t('pages.joint.ui.inviteFriendAlreadyInRoom')
                    : t(`pages.joint.errors.${code}`, { defaultValue: t('pages.joint.errors.UNAVAILABLE') })
            toast.custom('error', t('common.errorTitle'), message)
            return false
        } finally {
            pendingRef.current = false
            if (active.current) setPending(false)
        }
    }
    const runRef = useRef(run)
    useLayoutEffect(() => {
        runRef.current = run
    })

    useEffect(() => {
        if (userId === '-1' || friendsLoading || listening.loading) return
        for (const [id, expiry] of presented.current) if (expiry <= Date.now()) presented.current.delete(id)
        for (const item of liveRoomNotifications) {
            const operation = getRoomNotificationOperation(item)
            if (!operation || presented.current.has(item.id) || handled[item.id]) continue
            presented.current.set(item.id, Number(item.payload?.expiresAt))
            const presentation = getNotificationPresentation(item)
            const id = toast.custom(presentation.tone, presentation.title, presentation.body, { id: `listening-room-${item.id}` }, undefined, 12000)
            if (canRun(operation, listening, friendsEnabled)) {
                toast.update(id, {
                    action: {
                        label: t(operation.type === 'join' ? 'header.notifications.joinShort' : 'pages.joint.ui.openRequests'),
                        onClick: () => {
                            if (operation.type === 'join') void runRef.current(item)
                            else {
                                toast.dismiss(id)
                                onNavigate()
                            }
                        },
                    },
                })
            }
        }
    }, [friendsEnabled, friendsLoading, handled, listening, liveRoomNotifications, onNavigate, t, userId])

    return (
        <Context.Provider
            value={{
                pending,
                handled,
                canRun: operation => canRun(operation, listening, friendsEnabled),
                run,
                hide: item => remember(item, 'hidden'),
                requests,
                error: currentPage?.error ?? false,
                retry: () => setRevision(value => value + 1),
            }}
        >
            {children}
        </Context.Provider>
    )
}
