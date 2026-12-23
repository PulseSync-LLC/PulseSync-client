export const announcementRoutes = ['/home', '/extensions', '/store', '/friends', '/joint'] as const

export type AnnouncementBlock = { kind: 'text'; text: string } | { kind: 'image'; url: string; alt: string }

export type AnnouncementAction = { id: string; kind: 'close'; label: string } | { id: string; kind: 'link' | 'route'; label: string; target: string }

export type AnnouncementDelivery = {
    id: string
    deliveryVersion: number
    preview: boolean
    expiresAt: string | null
    content: { title: string; blocks: AnnouncementBlock[]; actions: AnnouncementAction[] }
}

export type AnnouncementEvent = Pick<AnnouncementDelivery, 'id' | 'deliveryVersion' | 'preview'> & {
    userId: string
} & ({ event: 'shown' | 'dismissed' } | { event: 'clicked'; actionId: string })
