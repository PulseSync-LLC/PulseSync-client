import { gql } from '@apollo/client'

const GET_ME_PROFILE_QUERY = gql`
    query GetMeProfile {
        getMeProfile {
            id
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
            currentTrack
        }
    }
`

export default GET_ME_PROFILE_QUERY
