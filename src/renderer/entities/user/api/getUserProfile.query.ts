import { gql } from '@apollo/client'

const GET_USER_PROFILE_QUERY = gql`
    query GetUserProfile($name: String!) {
        findUserByName(name: $name) {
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

export default GET_USER_PROFILE_QUERY
