import { gql } from '@apollo/client'

const GET_VISIBLE_NEWS = gql`
    query GetVisibleNews {
        getVisibleNews {
            id
            slug
            title
            description
            image
            date
            author
        }
    }
`

export default GET_VISIBLE_NEWS
