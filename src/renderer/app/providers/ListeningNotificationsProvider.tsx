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

type RoomOperation = Extract<ListeningOperation, { type: 'join' | 'inviteFriendToRoom' | 'approveFriendRoomRequest' }>
type Handled = { status: 'done' | 'hidden'; expiresAt: number; joined?: boolean }
type RequestState = { roomId: string; error: boolean; items: NotificationItem[] }
type RoomApproval = { item: NotificationItem; approved: boolean }

export function getRoomNotificationOperation(item: NotificationItem, now = Date.now()): RoomOperation | null {
    const { expiresAt, userId, roomId, requestId, code, autoJoin, approved } = item.payload ?? {}
    if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null
    const validUser = typeof userId === 'string' && userId.length > 0 && userId.length <= 128 && userId.trim() === userId
    if (item.type === 'listening.friend.invite' || item.type === 'listening.friend.approved') {
        if (
            item.type === 'listening.friend.approved' &&
            (item.read || !validUser || !listeningUuid(item.id) || !listeningUuid(roomId) || !listeningUuid(requestId))
        )
            return null
        return typeof code === 'string' && /^[2-9A-HJ-NP-Z]{12}$/u.test(code) ? { type: 'join', invitation: code } : null
    }
    if (item.type !== 'listening.friend.request' || approved === true || !validUser || !listeningUuid(roomId)) return null
    if (autoJoin === undefined || autoJoin === false) return { type: 'inviteFriendToRoom', userId, roomId }
    if (autoJoin !== true || !listeningUuid(item.id)) return null
    return { type: 'approveFriendRoomRequest', userId, roomId, requestId: item.id }
}

function canRun(operation: RoomOperation, listening: ReturnType<typeof useListening>, friendsEnabled: boolean): boolean {
    if (!friendsEnabled || !listening.available) return false
    if (operation.type === 'join') return !listening.room
    if (operation.type === 'approveFriendRoomRequest' && listening.friendRoomApprovalsAvailable !== true) return false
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

function unexpired(entries: Record<string, Handled>): Record<string, Handled> {
    const now = Date.now()
    return Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry?.expiresAt > now && ['done', 'hidden'].includes(entry.status)))
}

function loadHandled(key: string): Record<string, Handled> {
    try {
        return unexpired(JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, Handled>)
    } catch {
        return {}
    }
}

interface RoomNotifications {
    pending: boolean
    handled: Record<string, Handled>
    canRun: (item: NotificationItem) => boolean
    run: (item: NotificationItem) => Promise<boolean>
    hide: (item: NotificationItem) => void
    requests: NotificationItem[]
    approvals: ReadonlyMap<string, RoomApproval>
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
    approvals: new Map(),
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
    const participants = new Set(room?.participants.map(participant => participant.userId))
    const joinedRequests = new Map<string, Handled>()
    for (const item of allRoomItems) {
        const requester = item.payload?.userId
        if (!roomId || item.type !== 'listening.friend.request' || item.payload?.roomId !== roomId || typeof requester !== 'string') continue
        if (typeof item.id !== 'string' || !item.id) continue
        if (participants.has(requester) && !handled[item.id]?.joined) {
            const expiresAt = item.payload?.expiresAt
            if (typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > now) {
                const approved = item.payload?.approved === true || joinedRequests.get(item.id)?.status === 'done'
                joinedRequests.set(item.id, { status: approved ? 'done' : 'hidden', expiresAt, joined: true })
            }
        }
        const previous = latestRequests.get(requester)
        const order = previous ? new Date(item.createdAt).getTime() - new Date(previous.createdAt).getTime() || item.id.localeCompare(previous.id) : 1
        if (order > 0 || (order === 0 && item.payload?.approved === true)) latestRequests.set(requester, item)
    }
    useEffect(() => {
        if (!joinedRequests.size) return
        setHandled(previous => {
            const next = unexpired(previous)
            for (const [id, entry] of joinedRequests) next[id] = next[id]?.status === 'done' ? { ...entry, status: 'done' } : entry
            return next
        })
    }, [joinedRequests])
    const activeRequests = new Map<string, NotificationItem>()
    const approvals = new Map<string, RoomApproval>()
    let nextExpiry = Infinity
    for (const [requester, item] of latestRequests) {
        if (participants.has(requester) || handled[item.id]?.joined) continue
        const expiresAt = item.payload?.expiresAt
        if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now) continue
        const status = handled[item.id]?.status
        const approved = item.payload?.approved === true || status === 'done'
        if (status === 'hidden' && !approved) continue
        const operation = getRoomNotificationOperation(item, now)
        if (item.payload?.autoJoin === true && (approved || operation)) approvals.set(requester, { item, approved })
        if (operation && !approved) activeRequests.set(item.id, item)
        nextExpiry = Math.min(nextExpiry, expiresAt)
    }
    const requests = [...activeRequests.values()].sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
    const canRunItem = (item: NotificationItem, operation = getRoomNotificationOperation(item)) => {
        if (!operation || !canRun(operation, listening, friendsEnabled)) return false
        if (item.type === 'listening.friend.approved') {
            const requestId = item.payload?.requestId
            return (
                listening.modReady &&
                listening.connection === 'idle' &&
                listeningUuid(requestId) &&
                !listening.pendingFriendRoomRequestIds?.includes(requestId)
            )
        }
        if (operation.type === 'join') return true
        const request = activeRequests.get(item.id)
        return request?.payload?.userId === operation.userId && request?.payload?.autoJoin === item.payload?.autoJoin
    }
    useEffect(() => {
        if (!Number.isFinite(nextExpiry)) return
        const timer = window.setTimeout(() => setExpiryTick(current => current + 1), Math.max(0, nextExpiry - Date.now()))
        return () => window.clearTimeout(timer)
    }, [nextExpiry])

    const remember = (item: NotificationItem, status: Handled['status']) => {
        const operation = getRoomNotificationOperation(item)
        const related =
            operation && operation.type !== 'join'
                ? allRoomItems.filter(
                      candidate =>
                          candidate.type === item.type &&
                          candidate.payload?.roomId === operation.roomId &&
                          candidate.payload?.userId === operation.userId &&
                          new Date(candidate.createdAt).getTime() <= new Date(item.createdAt).getTime(),
                  )
                : [item]
        setHandled(previous => {
            const next = unexpired(previous)
            for (const candidate of related)
                next[candidate.id] ??= { status: 'hidden', expiresAt: Number(candidate.payload?.expiresAt) || Date.now() }
            next[item.id] = { ...next[item.id], status, expiresAt: Number(item.payload?.expiresAt) || Date.now() }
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
        if (!operation || !canRunItem(item, operation)) {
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
            else if (operation.type === 'approveFriendRoomRequest') toast.custom('success', t('header.notifications.items.roomApprovedTitle'))
            else toast.custom('success', t('pages.joint.ui.inviteSent'))
            return true
        } catch (error) {
            if (!active.current) return false
            const code = error instanceof Error ? error.message : 'UNAVAILABLE'
            const message =
                operation.type !== 'join' && code === 'ALREADY_IN_ROOM'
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
            if (item.type === 'listening.friend.approved') continue
            if (item.type === 'listening.friend.request' && !activeRequests.has(item.id)) {
                if (presented.current.has(item.id)) toast.dismiss(`listening-room-${item.id}`)
                continue
            }
            const operation = getRoomNotificationOperation(item)
            if (!operation || presented.current.has(item.id) || handled[item.id]) continue
            presented.current.set(item.id, Number(item.payload?.expiresAt))
            const presentation = getNotificationPresentation(item)
            const id = toast.custom(presentation.tone, presentation.title, presentation.body, { id: `listening-room-${item.id}` }, undefined, 12000)
            if (canRunItem(item, operation)) {
                toast.update(id, {
                    action: {
                        label: t(
                            operation.type === 'join'
                                ? 'header.notifications.joinShort'
                                : operation.type === 'approveFriendRoomRequest'
                                  ? 'header.notifications.approveShort'
                                  : 'pages.joint.ui.openRequests',
                        ),
                        onClick: () => {
                            if (operation.type !== 'inviteFriendToRoom') void runRef.current(item)
                            else {
                                toast.dismiss(id)
                                onNavigate()
                            }
                        },
                    },
                })
            }
        }
    }, [activeRequests, canRunItem, friendsLoading, handled, listening.loading, liveRoomNotifications, onNavigate, t, userId])

    return (
        <Context.Provider
            value={{
                pending,
                handled,
                canRun: canRunItem,
                run,
                hide: item => remember(item, 'hidden'),
                requests,
                approvals,
                error: currentPage?.error ?? false,
                retry: () => setRevision(value => value + 1),
            }}
        >
            {children}
        </Context.Provider>
    )
}
