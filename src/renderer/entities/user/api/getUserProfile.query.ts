import { gql } from '@apollo/client'

const GET_USER_PROFILE_QUERY = gql`
    query GetUserProfile($name: String!) {
        findUserByName(name: $name) {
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

export default GET_USER_PROFILE_QUERY
