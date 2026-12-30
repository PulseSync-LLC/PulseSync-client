export const announcementRoutes = ['/home', '/extensions', '/store', '/friends', '/joint'] as const

export type AnnouncementBlock = { kind: 'text'; text: string } | { kind: 'image'; url: string; alt: string }

export type AnnouncementCategory = 'news' | 'update' | 'warning' | 'maintenance'

export type AnnouncementAction = { id: string; label: string } & (
    | { kind: 'close' | 'settings' | 'snooze'; target?: null }
    | { kind: 'link' | 'route' | 'addon' | 'profile'; target: string }
)

export type AnnouncementDelivery = {
    id: string
    deliveryVersion: number
    preview: boolean
    expiresAt: string | null
    content: { category: AnnouncementCategory; title: string; blocks: AnnouncementBlock[]; actions: AnnouncementAction[] }
}

export type AnnouncementEvent = Pick<AnnouncementDelivery, 'id' | 'deliveryVersion' | 'preview'> & {
    userId: string
} & ({ event: 'shown' | 'dismissed' } | { event: 'clicked' | 'snoozed'; actionId: string })
