import { gql } from '@apollo/client'

const GET_ME_PROFILE_QUERY = gql`
    query GetMeProfile {
        getMeProfile {
            id
            profileClosed
            canViewProfileAddons
            username
            nickname
            createdAt
            bannerHash
            bannerType
            avatarHash
            avatarType
            badges {
                uuid
                name
                type
                level
            }
            subscription {
                uuid
                name
                type
                createdAt
                expireAt
            }
            status
            lastOnline
            currentTrack
        }
    }
`

export default GET_ME_PROFILE_QUERY
