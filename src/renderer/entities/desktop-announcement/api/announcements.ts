import client from '@shared/api/apolloClient'

import nextDesktopAnnouncement from './nextDesktopAnnouncement.mutation'
import recordDesktopAnnouncementEvent from './recordDesktopAnnouncementEvent.mutation'

import type { AnnouncementDelivery, AnnouncementEvent } from '../model/types'

export async function fetchNextAnnouncement(userId: string, version: string, signal: AbortSignal) {
    const { data } = await client.mutate<{ nextDesktopAnnouncement: AnnouncementDelivery | null }>({
        mutation: nextDesktopAnnouncement,
        variables: { input: { userId, version } },
        fetchPolicy: 'no-cache',
        context: { fetchOptions: { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) } },
    })
    return data?.nextDesktopAnnouncement ?? null
}

export async function sendAnnouncementEvent(input: AnnouncementEvent) {
    await client.mutate({
        mutation: recordDesktopAnnouncementEvent,
        variables: { input },
        fetchPolicy: 'no-cache',
        context: { fetchOptions: { signal: AbortSignal.timeout(8000) } },
    })
}
