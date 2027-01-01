import { gql } from '@apollo/client'

import type { TypedDocumentNode } from '@apollo/client'
import type UserInterface from '@entities/user/model/user.interface'

export type ProfileNames = Pick<UserInterface, 'username' | 'nickname'>

const updateUserInfo: TypedDocumentNode<{ updateUserInfo: ProfileNames & { id: string } }, { input: Partial<ProfileNames> }> = gql`
    mutation UpdateUserInfo($input: UpdateUserInput!) {
        updateUserInfo(input: $input) {
            id
            username
            nickname
        }
    }
`

export default updateUserInfo
