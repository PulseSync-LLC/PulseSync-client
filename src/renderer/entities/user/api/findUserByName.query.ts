import gql from 'graphql-tag'

export default gql`
    query findUserByName($name: String!) {
        findUserByName(name: $name) {
            id
            username
            nickname
        }
    }
`
