import type { TOptions } from 'i18next'

export type NotificationCategory = 'achievement' | 'localization' | 'subscription' | 'security' | 'system' | string

export type NotificationItem = {
    category: NotificationCategory
    createdAt: string | number
    id: string
    link: string | null
    payload: Record<string, unknown> | null
    read: boolean
    type: string
}

export type NotificationTone = 'success' | 'error' | 'warning'

export function isListeningRoomNotification(item: NotificationItem): boolean {
    return item.type === 'listening.friend.invite' || item.type === 'listening.friend.request' || item.type === 'listening.friend.approved'
}

export const REALTIME_NOTIFICATION_TYPES = new Set([
    'achievement.completed',
    'friend.requested',
    'friend.accepted',
    'listening.friend.invite',
    'listening.friend.request',
    'subscription.giveaway.started',
    'subscription.giveaway.won',
    'subscription.purchase.succeeded',
    'subscription.expiring.soon',
])

export type NotificationPresentation = {
    body: string
    title: string
    tone: NotificationTone
}

export function createNotificationPresenter(t: (key: string, options?: TOptions) => string) {
    function formatPayloadDate(value: unknown): string {
        const rawValue = typeof value === 'string' ? value : ''
        const date = new Date(rawValue)
        if (Number.isNaN(date.getTime())) {
            return t('header.notifications.items.subscriptionFallbackDate')
        }

        return new Intl.DateTimeFormat(undefined, {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
        }).format(date)
    }

    function getNotificationPresentation(notification: NotificationItem): NotificationPresentation {
        switch (notification.type) {
            case 'friend.requested':
            case 'friend.accepted': {
                const accepted = notification.type === 'friend.accepted'
                const name = String(notification.payload?.name || t('header.notifications.items.friendFallbackName'))
                return {
                    tone: 'success',
                    title: t(accepted ? 'header.notifications.items.friendAcceptedTitle' : 'header.notifications.items.friendRequestedTitle'),
                    body: t(accepted ? 'header.notifications.items.friendAcceptedBody' : 'header.notifications.items.friendRequestedBody', { name }),
                }
            }

            case 'listening.friend.invite':
            case 'listening.friend.request': {
                const invite = notification.type === 'listening.friend.invite'
                const name = String(notification.payload?.name || t('header.notifications.items.friendFallbackName'))
                return {
                    tone: 'success',
                    title: t(invite ? 'header.notifications.items.roomInviteTitle' : 'header.notifications.items.roomRequestTitle'),
                    body: t(invite ? 'header.notifications.items.roomInviteBody' : 'header.notifications.items.roomRequestBody', { name }),
                }
            }

            case 'addon.review.pending':
                return {
                    tone: 'warning',
                    title: t('header.notifications.items.addonPendingTitle'),
                    body: t('header.notifications.items.addonPendingBody', {
                        name: String(notification.payload?.['name'] || t('store.unknownAddon')),
                    }),
                }

            case 'addon.review.accepted':
                return {
                    tone: 'success',
                    title: t('header.notifications.items.addonAcceptedTitle'),
                    body: t('header.notifications.items.addonAcceptedBody', {
                        name: String(notification.payload?.['name'] || t('store.unknownAddon')),
                    }),
                }

            case 'addon.review.rejected': {
                const reviewNoteValue = notification.payload?.['moderationNote']
                const reviewNote = typeof reviewNoteValue === 'string' ? reviewNoteValue.trim() : ''
                return {
                    tone: 'error',
                    title: t('header.notifications.items.addonRejectedTitle'),
                    body:
                        reviewNote ||
                        t('header.notifications.items.addonRejectedBody', {
                            name: String(notification.payload?.['name'] || t('store.unknownAddon')),
                        }),
                }
            }

            case 'module.review.pending':
                return {
                    tone: 'warning',
                    title: t('header.notifications.items.modulePendingTitle'),
                    body: t('header.notifications.items.modulePendingBody', {
                        name: String(notification.payload?.['name'] || t('header.notifications.items.unknownModuleName')),
                    }),
                }

            case 'module.review.accepted':
                return {
                    tone: 'success',
                    title: t('header.notifications.items.moduleAcceptedTitle'),
                    body: t('header.notifications.items.moduleAcceptedBody', {
                        name: String(notification.payload?.['name'] || t('header.notifications.items.unknownModuleName')),
                    }),
                }

            case 'module.review.rejected': {
                const name = String(notification.payload?.['name'] || t('header.notifications.items.unknownModuleName'))
                const noteValue = notification.payload?.['reviewNote']
                const note = typeof noteValue === 'string' ? noteValue.trim() : ''
                return {
                    tone: 'error',
                    title: t('header.notifications.items.moduleRejectedTitle'),
                    body: note
                        ? t('header.notifications.items.moduleRejectedWithNoteBody', { name, note })
                        : t('header.notifications.items.moduleRejectedBody', { name }),
                }
            }

            case 'achievement.completed': {
                const achievementTitle = String(notification.payload?.['title'] || t('profile.achievements.title'))
                const points = Number(notification.payload?.['points'] || 0)
                return {
                    tone: 'success',
                    title: t('header.notifications.items.achievementCompletedTitle'),
                    body: t('header.notifications.items.achievementCompletedBody', {
                        title: achievementTitle,
                        points,
                    }),
                }
            }

            case 'localization.suggestion.approved':
                return {
                    tone: 'success',
                    title: t('header.notifications.items.localizationApprovedTitle'),
                    body: t('header.notifications.items.localizationApprovedBody'),
                }

            case 'localization.suggestion.rejected': {
                const reviewNoteValue = notification.payload?.['reviewNote']
                const reviewNote = typeof reviewNoteValue === 'string' ? reviewNoteValue.trim() : ''
                return {
                    tone: 'error',
                    title: t('header.notifications.items.localizationRejectedTitle'),
                    body: reviewNote || t('header.notifications.items.localizationRejectedBody'),
                }
            }

            case 'subscription.giveaway.won': {
                const giveawayTitle = String(notification.payload?.['giveawayTitle'] || t('header.notifications.items.giveawayFallbackTitle'))
                const planName = String(notification.payload?.['planName'] || t('header.notifications.items.giveawayFallbackPrize'))
                const durationMonths = Number(notification.payload?.['durationMonths'] || 0)
                const prize =
                    durationMonths > 0 ? t('header.notifications.items.giveawayWonPrize', { name: planName, months: durationMonths }) : planName
                return {
                    tone: 'success',
                    title: t('header.notifications.items.giveawayWonTitle'),
                    body: t(
                        notification.payload?.['claimRequired'] === true
                            ? 'header.notifications.items.giveawayClaimBody'
                            : 'header.notifications.items.giveawayWonBody',
                        {
                            giveaway: giveawayTitle,
                            prize,
                        },
                    ),
                }
            }

            case 'subscription.giveaway.started': {
                const giveawayTitle = String(notification.payload?.['giveawayTitle'] || t('header.notifications.items.giveawayFallbackTitle'))
                return {
                    tone: 'success',
                    title: t('header.notifications.items.giveawayStartedTitle'),
                    body: t('header.notifications.items.giveawayStartedBody', {
                        giveaway: giveawayTitle,
                        date: formatPayloadDate(notification.payload?.['endsAt']),
                    }),
                }
            }

            case 'subscription.purchase.succeeded': {
                const planName = String(
                    notification.payload?.['planName'] ||
                        notification.payload?.['subscriptionName'] ||
                        t('header.notifications.items.subscriptionFallbackPlan'),
                )
                return {
                    tone: 'success',
                    title: t('header.notifications.items.subscriptionPurchaseSucceededTitle'),
                    body: t('header.notifications.items.subscriptionPurchaseSucceededBody', {
                        plan: planName,
                        date: formatPayloadDate(notification.payload?.['expireAt']),
                    }),
                }
            }

            case 'subscription.expiring.soon': {
                const planName = String(
                    notification.payload?.['subscriptionName'] ||
                        notification.payload?.['planName'] ||
                        t('header.notifications.items.subscriptionFallbackPlan'),
                )
                return {
                    tone: 'warning',
                    title: t('header.notifications.items.subscriptionExpiringSoonTitle'),
                    body: t('header.notifications.items.subscriptionExpiringSoonBody', {
                        plan: planName,
                        date: formatPayloadDate(notification.payload?.['expireAt']),
                    }),
                }
            }

            default:
                return {
                    tone: 'warning',
                    title: t('header.notifications.items.genericTitle'),
                    body: t('header.notifications.items.genericBody'),
                }
        }
    }
    return getNotificationPresentation
}
