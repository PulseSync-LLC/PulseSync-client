import { gql } from '@apollo/client'

import type { TypedDocumentNode } from '@apollo/client'

export const privacyFields = ['avatar', 'banner', 'presence', 'currentTrack', 'badges', 'details', 'addons'] as const
export const profileAudiences = ['EVERYONE', 'FRIENDS', 'ONLY_ME'] as const
export type ProfileAudience = (typeof profileAudiences)[number]
export type ProfilePrivacy = { closed: boolean } & Record<(typeof privacyFields)[number], ProfileAudience>

export function isProfilePrivacy(value: ProfilePrivacy | null | undefined): value is ProfilePrivacy {
    return typeof value?.closed === 'boolean' && privacyFields.every(field => profileAudiences.includes(value[field]))
}

type PrivacyQuery = { getMe: { id: string } | null; getProfilePrivacy: ProfilePrivacy }

export const getProfilePrivacy: TypedDocumentNode<PrivacyQuery, Record<string, never>> = gql`
    query GetProfilePrivacy {
        getMe {
            id
        }
        getProfilePrivacy {
            closed
            avatar
            banner
            presence
            currentTrack
            badges
            details
            addons
        }
    }
`

export const updateProfilePrivacy: TypedDocumentNode<{ updateProfilePrivacy: ProfilePrivacy }, { input: Partial<ProfilePrivacy> }> = gql`
    mutation UpdateProfilePrivacy($input: UpdateProfilePrivacyInput!) {
        updateProfilePrivacy(input: $input) {
            closed
            avatar
            banner
            presence
            currentTrack
            badges
            details
            addons
        }
    }
`
