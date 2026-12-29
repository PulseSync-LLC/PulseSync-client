import {
    LuBadgeCheck,
    LuBell,
    LuClock3,
    LuGift,
    LuHeadphones,
    LuLanguages,
    LuLayers,
    LuPuzzle,
    LuTrophy,
    LuUserPlus,
    LuUserRoundCheck,
} from 'react-icons/lu'

import type { NotificationItem } from '@common/notificationPresentation'
import type { TFunction } from 'i18next'
import type { IconType } from 'react-icons'

type NotificationRowPresentation = {
    title: string
    subtitle: string
    note?: string
    Icon: IconType
    tone?: 'error' | 'warning'
}

const items = 'header.notifications.items'
const rows = 'header.notifications.rows'

function payloadText(value: unknown): string | undefined {
    return typeof value === 'string' ? value.trim() || undefined : undefined
}

function positiveNumber(value: unknown): number | undefined {
    const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
    return Number.isFinite(number) && number > 0 ? number : undefined
}

function payloadDate(value: unknown): Date | undefined {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined

    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? undefined : date
}

function dateFormat(date: Date, month: 'short' | 'long' = 'short'): Intl.DateTimeFormatOptions {
    return {
        day: 'numeric',
        month,
        year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    }
}

export function getNotificationRowPresentation(item: NotificationItem, t: TFunction): NotificationRowPresentation {
    const payload = item.payload ?? {}
    const name = payloadText(payload.name)

    switch (item.type) {
        case 'friend.requested':
        case 'friend.accepted': {
            const accepted = item.type === 'friend.accepted'
            return {
                title: name ?? t(`${items}.friendFallbackName`),
                subtitle: t(accepted ? `${rows}.friendAccepted` : `${items}.friendRequestedTitle`),
                Icon: accepted ? LuUserRoundCheck : LuUserPlus,
            }
        }
        case 'listening.friend.invite':
        case 'listening.friend.request':
        case 'listening.friend.approved':
            return {
                title: name ?? t(`${items}.friendFallbackName`),
                subtitle: t(
                    item.type === 'listening.friend.approved'
                        ? `${items}.roomApprovedTitle`
                        : item.type === 'listening.friend.invite'
                          ? `${items}.roomInviteTitle`
                          : `${items}.roomRequestTitle`,
                ),
                Icon: LuHeadphones,
            }
        case 'addon.review.accepted':
            return { title: name ?? t('store.unknownAddon'), subtitle: t(`${items}.addonAcceptedTitle`), Icon: LuPuzzle }
        case 'addon.review.pending':
            return { title: name ?? t('store.unknownAddon'), subtitle: t(`${rows}.addonPending`), Icon: LuPuzzle }
        case 'addon.review.rejected':
            return {
                title: name ?? t('store.unknownAddon'),
                subtitle: t(`${items}.addonRejectedTitle`),
                note: payloadText(payload.moderationNote) ?? payloadText(payload.reviewNote),
                Icon: LuPuzzle,
                tone: 'error',
            }
        case 'module.review.accepted':
            return { title: name ?? t(`${items}.unknownModuleName`), subtitle: t(`${rows}.moduleAccepted`), Icon: LuLayers }
        case 'module.review.pending':
            return { title: name ?? t(`${items}.unknownModuleName`), subtitle: t(`${rows}.modulePending`), Icon: LuLayers }
        case 'module.review.rejected':
            return {
                title: name ?? t(`${items}.unknownModuleName`),
                subtitle: t(`${items}.moduleRejectedTitle`),
                note: payloadText(payload.reviewNote) ?? payloadText(payload.moderationNote),
                Icon: LuLayers,
                tone: 'error',
            }
        case 'achievement.completed': {
            const points = positiveNumber(payload.points)
            return {
                title: payloadText(payload.title) ?? t('profile.achievements.title'),
                subtitle: points === undefined ? t(`${rows}.achievement`) : t(`${rows}.achievementPoints`, { count: points }),
                Icon: LuTrophy,
            }
        }
        case 'localization.suggestion.approved':
            return { title: t(`${rows}.localizationApproved`), subtitle: t(`${rows}.localizationPublished`), Icon: LuLanguages }
        case 'localization.suggestion.rejected':
            return {
                title: t(`${rows}.localizationRejected`),
                subtitle: payloadText(payload.reviewNote) ?? t(`${rows}.viewDetails`),
                Icon: LuLanguages,
                tone: 'error',
            }
        case 'subscription.giveaway.started': {
            const date = payloadDate(payload.endsAt)
            return {
                title: payloadText(payload.giveawayTitle) ?? t(`${items}.giveawayFallbackTitle`),
                subtitle: date
                    ? t(`${rows}.giveawayDeadline`, { date, formatParams: { date: dateFormat(date) } })
                    : t(`${items}.giveawayStartedTitle`),
                Icon: LuGift,
            }
        }
        case 'subscription.giveaway.won': {
            const planName = payloadText(payload.planName)
            const months = positiveNumber(payload.durationMonths)
            const prize = planName ? (months ? t(`${items}.giveawayWonPrize`, { name: planName, months }) : planName) : ''
            return {
                title: payloadText(payload.giveawayTitle) ?? t(`${items}.giveawayFallbackTitle`),
                subtitle:
                    payload.claimRequired === true
                        ? t(`${items}.giveawayClaimAction`)
                        : prize
                          ? t(`${rows}.giveawayWon`, { prize })
                          : t(`${items}.giveawayWonTitle`),
                Icon: LuGift,
            }
        }
        case 'subscription.purchase.succeeded':
        case 'subscription.expiring.soon': {
            const expiring = item.type === 'subscription.expiring.soon'
            const date = payloadDate(payload.expireAt)
            const planName = payloadText(payload.planName)
            const subscriptionName = payloadText(payload.subscriptionName)
            return {
                title: (expiring ? (subscriptionName ?? planName) : (planName ?? subscriptionName)) ?? t(`${items}.subscriptionFallbackPlan`),
                subtitle: date
                    ? t(expiring ? `${rows}.subscriptionEnds` : `${rows}.subscriptionPurchased`, {
                          date,
                          formatParams: { date: dateFormat(date, expiring ? 'long' : 'short') },
                      })
                    : t(expiring ? `${items}.subscriptionExpiringSoonTitle` : `${items}.subscriptionPurchaseSucceededTitle`),
                Icon: expiring ? LuClock3 : LuBadgeCheck,
                tone: expiring ? 'warning' : undefined,
            }
        }
        default:
            return { title: t(`${items}.genericTitle`), subtitle: t(`${rows}.viewDetails`), Icon: LuBell }
    }
}
