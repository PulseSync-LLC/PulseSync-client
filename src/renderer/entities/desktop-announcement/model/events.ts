import { sendAnnouncementEvent } from '../api/announcements'

import type { AnnouncementDelivery, AnnouncementEvent } from './types'

type PendingEvent = AnnouncementEvent & { previewExpiresAt?: string | null }

const pendingByUser = new Map<string, Record<string, PendingEvent>>()
const sendingByUser = new Map<string, Promise<void>>()

const storageKey = (userId: string) => `desktop-announcement-events:${userId}`
const deliveryKey = ({ id, deliveryVersion, preview }: AnnouncementEvent | AnnouncementDelivery) => `${preview}:${id}:${deliveryVersion}`

function pendingEvents(userId: string): Record<string, PendingEvent> {
    const cached = pendingByUser.get(userId)
    if (cached) return cached
    let restored: Record<string, PendingEvent> = {}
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

export function queueAnnouncementEvent(event: PendingEvent) {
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
        // A failed delivery must not block other announcements or a newer event for the same key.
        const failed = new Set<PendingEvent>()
        while (true) {
            const next = Object.entries(events).find(([, event]) => !failed.has(event))
            if (!next) return
            const [key, event] = next
            try {
                const { previewExpiresAt, ...input } = event
                if (!input.preview || !previewExpiresAt || Date.parse(previewExpiresAt) > Date.now()) {
                    await sendAnnouncementEvent(input)
                }
            } catch {
                // Older clients saved no expiry. Give those previews one full server preview lifetime to retry.
                if (event?.preview && !event.previewExpiresAt && events[key] === event) {
                    event.previewExpiresAt = new Date(Date.now() + 30 * 60_000).toISOString()
                    persist(userId)
                }
                failed.add(event)
                continue
            }
            if (events[key] === event) {
                delete events[key]
                persist(userId)
            }
        }
    })().finally(() => sendingByUser.delete(userId))
    sendingByUser.set(userId, sending)
    return sending
}
