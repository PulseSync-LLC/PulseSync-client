import { gql } from '@apollo/client'

import type { TypedDocumentNode } from '@apollo/client'
import type UserInterface from '@entities/user/model/user.interface'

type EmailOwner = Pick<UserInterface, 'id' | 'email'>
type EmailRequest = {
    ok: boolean
    email: string
    verified: boolean
    user: EmailOwner | null
    expiresIn: number
    resendAfter: number
}

export const requestPrimaryEmailChange: TypedDocumentNode<{ requestPrimaryEmailChange: EmailRequest }, { email: string }> = gql`
    mutation RequestPrimaryEmailChange($email: String!) {
        requestPrimaryEmailChange(email: $email) {
            ok
            email
            verified
            user {
                id
                email
            }
            expiresIn
            resendAfter
        }
    }
`

export const confirmPrimaryEmailChange: TypedDocumentNode<{ confirmPrimaryEmailChange: EmailOwner }, { code: string }> = gql`
    mutation ConfirmPrimaryEmailChange($code: String!) {
        confirmPrimaryEmailChange(code: $code) {
            id
            email
        }
    }
`
