import { sendAnnouncementEvent } from '../api/announcements'

import type { AnnouncementDelivery, AnnouncementEvent } from './types'

const pendingByUser = new Map<string, Record<string, AnnouncementEvent>>()
const sendingByUser = new Map<string, Promise<void>>()

const storageKey = (userId: string) => `desktop-announcement-events:${userId}`
const deliveryKey = ({ id, deliveryVersion, preview }: AnnouncementEvent | AnnouncementDelivery) => `${preview}:${id}:${deliveryVersion}`

function pendingEvents(userId: string): Record<string, AnnouncementEvent> {
    const cached = pendingByUser.get(userId)
    if (cached) return cached
    let restored: Record<string, AnnouncementEvent> = {}
    try {
        const value = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}')
        if (value && typeof value === 'object' && !Array.isArray(value)) restored = value
    } catch {}
    pendingByUser.set(userId, restored)
    return restored
}

function persist(userId: string) {
    const events = pendingEvents(userId)
    try {
        if (Object.keys(events).length) localStorage.setItem(storageKey(userId), JSON.stringify(events))
        else localStorage.removeItem(storageKey(userId))
    } catch {}
}

export function isAnnouncementClosing(userId: string, delivery: AnnouncementDelivery): boolean {
    const event = pendingEvents(userId)[deliveryKey(delivery)]
    return !!event && event.event !== 'shown'
}

export function queueAnnouncementEvent(event: AnnouncementEvent) {
    if (event.preview && event.event === 'shown') return
    const events = pendingEvents(event.userId)
    const key = deliveryKey(event)
    if (event.event === 'shown' && events[key]) return
    events[key] = event
    persist(event.userId)
    void flushAnnouncementEvents(event.userId)
}

export function flushAnnouncementEvents(userId: string): Promise<void> {
    const active = sendingByUser.get(userId)
    if (active) return active
    const events = pendingEvents(userId)
    if (!Object.keys(events).length) return Promise.resolve()
    const sending = (async () => {
        let next = Object.entries(events)[0]
        while (next) {
            const [key, event] = next
            try {
                await sendAnnouncementEvent(event)
            } catch {
                return
            }
            if (events[key] === event) {
                delete events[key]
                persist(userId)
            }
            next = Object.entries(events)[0]
        }
    })().finally(() => sendingByUser.delete(userId))
    sendingByUser.set(userId, sending)
    return sending
}
