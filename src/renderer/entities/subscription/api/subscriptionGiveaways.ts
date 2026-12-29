import { CombinedGraphQLErrors, ServerError } from '@apollo/client'
import gql from 'graphql-tag'

import apolloClient from '@shared/api/apolloClient'
import { getUserTokenAsync } from '@shared/lib/auth/getUserToken'

import EnterSubscriptionGiveaway from './enterSubscriptionGiveaway.mutation'
import GetSubscriptionGiveaways from './getSubscriptionGiveaways.query'

export type SubscriptionGiveaway = {
    uuid: string
    title: string
    description?: string | null
    planCode: string
    durationMonths?: number | null
    winnersCount: number
    status: string
    startsAt: string
    endsAt: string
}

type SubscriptionGiveawaysResponse = {
    getSubscriptionGiveaways: SubscriptionGiveaway[]
    getEnteredSubscriptionGiveawayIds: string[]
}

export type SubscriptionGiveawaysSnapshot = {
    enteredIds: Set<string>
    giveaways: SubscriptionGiveaway[]
}

export type SubscriptionGiveawayPrize = {
    uuid: string
    prizeStatus:
        | 'available'
        | 'subscription_claimed'
        | 'compensation_requested'
        | 'compensation_approved'
        | 'compensation_paid'
        | 'compensation_rejected'
    giveaway: Pick<SubscriptionGiveaway, 'title' | 'planCode' | 'durationMonths'>
}

const GET_PRIZES = gql`
    query GetMySubscriptionGiveawayPrizes {
        getMySubscriptionGiveawayPrizes {
            uuid
            prizeStatus
            giveaway {
                title
                planCode
                durationMonths
            }
        }
    }
`

const CLAIM_PRIZE = gql`
    mutation ClaimSubscriptionGiveawayPrize($entryId: String!) {
        claimSubscriptionGiveawayPrize(entryId: $entryId) {
            prizeStatus
        }
    }
`

const REQUEST_COMPENSATION = gql`
    mutation RequestSubscriptionGiveawayCompensation($entryId: String!, $boostyUsername: String!) {
        requestSubscriptionGiveawayCompensation(entryId: $entryId, boostyUsername: $boostyUsername) {
            prizeStatus
        }
    }
`

const CACHE_TTL_MS = 5 * 60_000

const requestContext = (token: string) => ({
    authToken: token,
    queryDeduplication: false,
    fetchOptions: { signal: AbortSignal.timeout(15_000) },
})

let cachedSnapshot: { authKey: string; fetchedAt: number; value: SubscriptionGiveawaysSnapshot } | null = null
let snapshotRequest: { authKey: string; promise: Promise<SubscriptionGiveawaysSnapshot> } | null = null

export async function loadSubscriptionGiveawaysSnapshot(options?: { force?: boolean }): Promise<SubscriptionGiveawaysSnapshot> {
    const authKey = (await getUserTokenAsync()) ?? ''
    if (!authKey) return { giveaways: [], enteredIds: new Set() }
    const currentRequest = snapshotRequest
    if (currentRequest && currentRequest.authKey === authKey) {
        return currentRequest.promise
    }

    const currentSnapshot = cachedSnapshot
    if (!options?.force && currentSnapshot && currentSnapshot.authKey === authKey && Date.now() - currentSnapshot.fetchedAt < CACHE_TTL_MS) {
        return currentSnapshot.value
    }

    const request = apolloClient
        .query<SubscriptionGiveawaysResponse>({
            query: GetSubscriptionGiveaways,
            fetchPolicy: 'no-cache',
            context: requestContext(authKey),
        })
        .then(({ data }) => {
            if (!Array.isArray(data?.getSubscriptionGiveaways) || !Array.isArray(data?.getEnteredSubscriptionGiveawayIds)) {
                throw new Error('Failed to load subscription giveaways snapshot')
            }

            const value = {
                giveaways: data.getSubscriptionGiveaways,
                enteredIds: new Set(data.getEnteredSubscriptionGiveawayIds),
            }
            if (snapshotRequest?.promise === request) {
                cachedSnapshot = {
                    authKey,
                    fetchedAt: Date.now(),
                    value,
                }
            }
            return value
        })
    snapshotRequest = { authKey, promise: request }

    try {
        return await request
    } finally {
        if (snapshotRequest?.promise === request) {
            snapshotRequest = null
        }
    }
}

export function invalidateSubscriptionGiveawaysSnapshot(): void {
    cachedSnapshot = null
    snapshotRequest = null
}

export async function enterSubscriptionGiveaway(id: string): Promise<void> {
    const token = await getUserTokenAsync()
    if (!token) throw new Error('Subscription giveaway authentication required')
    const result = await apolloClient.mutate<{ enterSubscriptionGiveaway: { uuid: string } }>({
        mutation: EnterSubscriptionGiveaway,
        variables: { id },
        fetchPolicy: 'no-cache',
        context: requestContext(token),
    })
    if (!result.data?.enterSubscriptionGiveaway?.uuid) throw new Error('Failed to enter subscription giveaway')
    invalidateSubscriptionGiveawaysSnapshot()
}

function isMissingPrizeQuery(error: unknown): boolean {
    let errors: readonly { message?: unknown }[]
    if (CombinedGraphQLErrors.is(error)) {
        errors = error.errors
    } else if (ServerError.is(error) && error.statusCode === 400) {
        try {
            errors = JSON.parse(error.bodyText).errors
        } catch {
            return false
        }
    } else {
        return false
    }

    return (
        Array.isArray(errors) &&
        errors.length === 1 &&
        typeof errors[0]?.message === 'string' &&
        errors[0].message.startsWith('Cannot query field "getMySubscriptionGiveawayPrizes" on type "Query"')
    )
}

export async function loadSubscriptionGiveawayPrizes(): Promise<SubscriptionGiveawayPrize[] | null> {
    const token = await getUserTokenAsync()
    if (!token) return []

    try {
        const { data } = await apolloClient.query<{ getMySubscriptionGiveawayPrizes: SubscriptionGiveawayPrize[] }>({
            query: GET_PRIZES,
            fetchPolicy: 'no-cache',
            context: requestContext(token),
        })
        const prizes = data?.getMySubscriptionGiveawayPrizes
        if (!Array.isArray(prizes) || prizes.some(prize => !prize?.uuid || !prize.prizeStatus || !prize.giveaway?.planCode)) {
            throw new Error('Failed to load giveaway prizes')
        }
        return prizes
    } catch (error) {
        if (isMissingPrizeQuery(error)) return null
        throw error
    }
}

export async function selectSubscriptionGiveawayPrize(entryId: string, boostyUsername?: string): Promise<SubscriptionGiveawayPrize['prizeStatus']> {
    const token = await getUserTokenAsync()
    if (!token) throw new Error('Subscription giveaway authentication required')

    const { data } = await apolloClient.mutate<{
        claimSubscriptionGiveawayPrize?: Pick<SubscriptionGiveawayPrize, 'prizeStatus'>
        requestSubscriptionGiveawayCompensation?: Pick<SubscriptionGiveawayPrize, 'prizeStatus'>
    }>({
        mutation: boostyUsername === undefined ? CLAIM_PRIZE : REQUEST_COMPENSATION,
        variables: boostyUsername === undefined ? { entryId } : { entryId, boostyUsername },
        fetchPolicy: 'no-cache',
        context: requestContext(token),
    })
    const status = (data?.claimSubscriptionGiveawayPrize ?? data?.requestSubscriptionGiveawayCompensation)?.prizeStatus
    if (!status) throw new Error('Failed to select giveaway prize')
    return status
}
