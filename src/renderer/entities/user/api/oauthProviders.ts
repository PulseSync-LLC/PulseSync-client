import { gql } from '@apollo/client'

import type { TypedDocumentNode } from '@apollo/client'

export const authorizationEndpoints = {
    yandex: 'https://oauth.yandex.ru/authorize',
    discord: 'https://discord.com/api/v10/oauth2/authorize',
    google: 'https://accounts.google.com/o/oauth2/v2/auth',
    github: 'https://github.com/login/oauth/authorize',
} as const

export type Provider = keyof typeof authorizationEndpoints

export type AccountConnections = {
    getMe: { id: string; email: string | null } | null
    getOAuthProviders: { provider: string; linked: boolean; email: string | null }[]
}

export const getOAuthProviders: TypedDocumentNode<AccountConnections, Record<string, never>> = gql`
    query GetOAuthProviders {
        getMe {
            id
            email
        }
        getOAuthProviders {
            provider
            linked
            email
        }
    }
`

export const createOAuthLink: TypedDocumentNode<{ createOAuthLink: { url: string } }, { provider: Provider; from: 'desktop' }> = gql`
    mutation CreateOAuthLink($provider: String!, $from: String!) {
        createOAuthLink(provider: $provider, from: $from) {
            url
        }
    }
`

export const unlinkOAuthProvider: TypedDocumentNode<{ unlinkOAuthProvider: { ok: boolean } }, { provider: Provider }> = gql`
    mutation UnlinkOAuthProvider($provider: String!) {
        unlinkOAuthProvider(provider: $provider) {
            ok
        }
    }
`

export function getAuthorizationUrl(provider: Provider, value: string): string {
    const url = new URL(value)
    if (
        url.username ||
        url.password ||
        url.origin + url.pathname !== authorizationEndpoints[provider] ||
        url.searchParams.get('response_type') !== 'code' ||
        !url.searchParams.get('state')
    ) {
        throw new Error('Invalid OAuth authorization URL')
    }
    return url.href
}
