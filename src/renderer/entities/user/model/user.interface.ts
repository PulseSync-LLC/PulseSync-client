import type { Track } from '@entities/track/model/track.interface'
import type SubscriptionInterface from '@entities/user/model/subscription.interface'

export default interface UserInterface {
    id: string
    avatar: string
    banner: string
    username: string
    nickname: string
    email: string
    createdAt: number
    status: string
    lastOnline: string
    currentTrack: Track
    avatarHash: string
    avatarType: string
    bannerHash: string
    bannerType: string
    perms: string
    badges: any[]
    subscription: SubscriptionInterface | null
    hasSupporterBadge: boolean
    active: boolean
}

export type PublicUser = Pick<UserInterface, 'id' | 'username' | 'nickname' | 'avatarHash' | 'badges' | 'subscription'> & {
    profileClosed: boolean
    avatarType: string | null
    bannerHash: string | null
    bannerType: string | null
    createdAt: number | null
    status: string | null
    lastOnline: string | null
    currentTrack: Track | null
}

export type UserProfile = PublicUser & { canViewProfileAddons: boolean }
