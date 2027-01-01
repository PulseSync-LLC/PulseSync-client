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
    status?: string | null
}
export type FriendshipEntry = Friendship & { user: FriendshipUser }
export type FriendCandidate = FriendshipUser & { friendship: Friendship | null }

export const friendshipListsRevision = makeVar(0)
export const profileAccessRevision = makeVar(0)

export function invalidateFriendshipLists(action: FriendshipAction | 'SEND'): void {
    friendshipListsRevision(friendshipListsRevision() + 1)
    if (action === 'ACCEPT' || action === 'REMOVE') profileAccessRevision(profileAccessRevision() + 1)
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
    { kind: FriendshipKind; page: number; includeStatus?: boolean }
> = gql`
    query MyFriendships($kind: FriendshipKind!, $page: Int!, $includeStatus: Boolean! = false) {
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
                    status @include(if: $includeStatus)
                }
            }
        }
    }
`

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
            variables: { kind: 'FRIENDS', page, includeStatus: true },
            fetchPolicy: 'no-cache',
            context,
        })
        if (!data) throw new Error('Missing friends list')
        for (const entry of data.myFriendships.items) {
            if (entry.user.status === 'online') onlineFriends.set(entry.id, entry)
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
