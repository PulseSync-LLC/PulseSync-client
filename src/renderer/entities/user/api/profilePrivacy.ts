import { gql } from '@apollo/client'

import type { TypedDocumentNode } from '@apollo/client'

export const privacyFields = ['avatar', 'banner', 'presence', 'currentTrack', 'badges', 'details', 'addons'] as const
export const interactionFields = ['allowFriendRequests', 'allowListeningInvites', 'allowRoomJoinRequests'] as const
export const privacyFlags = ['closed', ...interactionFields] as const
export const profileAudiences = ['EVERYONE', 'FRIENDS', 'ONLY_ME'] as const
export type ProfileAudience = (typeof profileAudiences)[number]
export type ProfilePrivacy = Record<(typeof privacyFlags)[number], boolean> & Record<(typeof privacyFields)[number], ProfileAudience>

export function isProfilePrivacy(value: ProfilePrivacy | null | undefined): value is ProfilePrivacy {
    return (
        !!value &&
        privacyFlags.every(field => typeof value[field] === 'boolean') &&
        privacyFields.every(field => profileAudiences.includes(value[field]))
    )
}

type PrivacyQuery = { getMe: { id: string } | null; getProfilePrivacy: ProfilePrivacy }

const privacyFragment = gql`
    fragment AccountProfilePrivacy on ProfilePrivacy {
        closed
        avatar
        banner
        presence
        currentTrack
        badges
        details
        addons
        allowFriendRequests
        allowListeningInvites
        allowRoomJoinRequests
    }
`

export const getProfilePrivacy: TypedDocumentNode<PrivacyQuery, Record<string, never>> = gql`
    query GetProfilePrivacy {
        getMe {
            id
        }
        getProfilePrivacy {
            ...AccountProfilePrivacy
        }
    }
    ${privacyFragment}
`

export const updateProfilePrivacy: TypedDocumentNode<{ updateProfilePrivacy: ProfilePrivacy }, { input: Partial<ProfilePrivacy> }> = gql`
    mutation UpdateProfilePrivacy($input: UpdateProfilePrivacyInput!) {
        updateProfilePrivacy(input: $input) {
            ...AccountProfilePrivacy
        }
    }
    ${privacyFragment}
`
