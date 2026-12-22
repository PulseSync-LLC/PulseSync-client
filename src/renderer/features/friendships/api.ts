import { gql, makeVar } from '@apollo/client'
import { CombinedGraphQLErrors } from '@apollo/client/errors'

import type { ApolloClient, TypedDocumentNode } from '@apollo/client'

export type FriendshipKind = 'FRIENDS' | 'INCOMING' | 'OUTGOING'
export type FriendshipAction = 'ACCEPT' | 'DECLINE' | 'CANCEL' | 'REMOVE'

export type Friendship = { id: string; kind: FriendshipKind }
export type FriendshipUser = {
    id: string
    username: string
    nickname: string | null
    avatarHash?: string | null
    avatarType?: string | null
}
export type FriendshipEntry = Friendship & { user: FriendshipUser }
export type FriendCandidate = FriendshipUser & { friendship: Friendship | null }

const FRIENDSHIPS_CACHE_MS = 60000
const cacheExpiresAt = new WeakMap<ApolloClient, number>()
export const friendshipListsRevision = makeVar(0)

export function invalidateFriendshipLists(client: ApolloClient): void {
    cacheExpiresAt.set(client, Date.now() + FRIENDSHIPS_CACHE_MS)
    client.cache.evict({ fieldName: 'myFriendships' })
    friendshipListsRevision(friendshipListsRevision() + 1)
}

export function refreshExpiredFriendshipLists(client: ApolloClient): void {
    const expiresAt = cacheExpiresAt.get(client)
    if (expiresAt === undefined) cacheExpiresAt.set(client, Date.now() + FRIENDSHIPS_CACHE_MS)
    else if (Date.now() >= expiresAt) invalidateFriendshipLists(client)
}

export function getFriendshipErrorKey(error: unknown) {
    if (CombinedGraphQLErrors.is(error)) {
        if (error.errors.some(item => item.message === 'FRIEND_REQUEST_COOLDOWN')) return 'pages.friends.requestCooldown'
        if (error.errors.some(item => item.message === 'FRIEND_REQUEST_LIMIT')) return 'pages.friends.requestLimit'
        if (error.errors.some(item => item.message === 'FRIEND_REQUEST_UNAVAILABLE')) return 'pages.friends.requestUnavailable'
        if (error.errors.some(item => item.message === 'FRIENDS_DISABLED')) return 'pages.friends.unavailable'
    }

    return 'profile.friendButton.actionError'
}

export const FRIENDS_AVAILABLE: TypedDocumentNode<{ friendsAvailable: boolean }> = gql`
    query FriendsAvailable {
        friendsAvailable
    }
`

export const FRIENDSHIP: TypedDocumentNode<{ friendship: Friendship | null }, { userId: string }> = gql`
    query Friendship($userId: ID!) {
        friendship(userId: $userId) {
            id
            kind
        }
    }
`

export const MY_FRIENDSHIPS: TypedDocumentNode<
    { myFriendships: { items: FriendshipEntry[]; hasMore: boolean } },
    { kind: FriendshipKind; page: number }
> = gql`
    query MyFriendships($kind: FriendshipKind!, $page: Int!) {
        myFriendships(kind: $kind, page: $page) {
            hasMore
            items {
                id
                kind
                user {
                    id
                    username
                    nickname
                    avatarHash
                    avatarType
                }
            }
        }
    }
`

export function readCachedFriends(client: ApolloClient): FriendshipUser[] | null {
    const users = new Map<string, FriendshipUser>()
    for (let page = 1; ; page++) {
        const data = client.readQuery({ query: MY_FRIENDSHIPS, variables: { kind: 'FRIENDS', page } })
        if (!data) return null
        for (const { user } of data.myFriendships.items) users.set(user.id, user)
        if (!data.myFriendships.hasMore) return [...users.values()]
    }
}

export const SEND_FRIEND_REQUEST: TypedDocumentNode<{ sendFriendRequest: Friendship }, { userId: string }> = gql`
    mutation SendFriendRequest($userId: ID!) {
        sendFriendRequest(userId: $userId) {
            id
            kind
        }
    }
`

export const SEARCH_FRIEND_CANDIDATES: TypedDocumentNode<{ getUsersWithPagination: { users: FriendCandidate[] } }, { search: string }> = gql`
    query SearchFriendCandidates($search: String!) {
        getUsersWithPagination(page: 1, pageSize: 20, sortOptions: [{ id: "username", desc: false }], search: $search) {
            users {
                id
                username
                nickname
                avatarHash
                avatarType
                friendship {
                    id
                    kind
                }
            }
        }
    }
`

export async function getOnlineFriends(client: ApolloClient, signal: AbortSignal): Promise<FriendshipEntry[]> {
    const onlineFriends = new Map<string, FriendshipEntry>()
    const context = { fetchOptions: { signal }, queryDeduplication: false }
    let page = 1
    let hasMore = true

    while (hasMore) {
        signal.throwIfAborted()
        const { data } = await client.query({
            query: MY_FRIENDSHIPS,
            variables: { kind: 'FRIENDS', page },
            fetchPolicy: 'cache-first',
            context,
        })
        if (!data) throw new Error('Missing friends list')
        const { items } = data.myFriendships
        if (items.length) {
            const keys = items.map((_, index) => `friend${index}`)
            const query = gql`
                query FriendPresence(${keys.map(key => `$${key}: String!`).join(', ')}) {
                    ${keys.map(key => `${key}: findUserById(id: $${key}) { status }`).join('\n')}
                }
            `
            signal.throwIfAborted()
            const statuses = await client.query<Record<string, { status: string } | null>>({
                query,
                variables: Object.fromEntries(items.map((entry, index) => [keys[index], entry.user.id])),
                fetchPolicy: 'no-cache',
                context,
            })
            if (!statuses.data) throw new Error('Missing friend statuses')
            items.forEach((entry, index) => {
                if (statuses.data?.[keys[index]]?.status === 'online') onlineFriends.set(entry.id, entry)
            })
        }
        hasMore = data.myFriendships.hasMore
        page++
    }

    return [...onlineFriends.values()]
}

export const UPDATE_FRIENDSHIP: TypedDocumentNode<{ updateFriendship: Friendship | null }, { friendshipId: string; action: FriendshipAction }> = gql`
    mutation UpdateFriendship($friendshipId: ID!, $action: FriendshipAction!) {
        updateFriendship(friendshipId: $friendshipId, action: $action) {
            id
            kind
        }
    }
`
