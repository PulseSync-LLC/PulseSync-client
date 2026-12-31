import { CombinedGraphQLErrors, ServerError } from '@apollo/client'
import gql from 'graphql-tag'

import apolloClient from '@shared/api/apolloClient'
import { getUserTokenAsync } from '@shared/lib/auth/getUserToken'

import EnterSubscriptionGiveaway from './enterSubscriptionGiveaway.mutation'
import GetSubscriptionGiveaways, { GetLegacySubscriptionGiveaways } from './getSubscriptionGiveaways.query'

export type SubscriptionGiveaway = {
    uuid: string
    title: string
    description?: string | null
    planCode: string
    planType?: 'basic' | 'infinite' | null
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
    prizeStatus: 'available' | 'subscription_claimed' | 'upgrade_claimed'
    upgradeDays: number | null
    claimAfterInfinite: boolean
    giveaway: Pick<SubscriptionGiveaway, 'title' | 'planCode' | 'planType' | 'durationMonths'>
}

const GET_PRIZES = gql`
    query GetMySubscriptionGiveawayPrizes {
        getMySubscriptionGiveawayPrizes {
            uuid
            prizeStatus
            upgradeDays
            claimAfterInfinite
            giveaway {
                title
                planCode
                planType
                durationMonths
            }
        }
    }
`

const CLAIM_PRIZE = gql`
    mutation ClaimSubscriptionGiveawayPrize($entryId: String!, $expectedUpgradeDays: Int) {
        claimSubscriptionGiveawayPrize(entryId: $entryId, expectedUpgradeDays: $expectedUpgradeDays) {
            prizeStatus
            upgradeDays
            claimAfterInfinite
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

export async function loadSubscriptionGiveawaysSnapshot(options?: {
    force?: boolean
    onPreview?: (snapshot: SubscriptionGiveawaysSnapshot) => void
}): Promise<SubscriptionGiveawaysSnapshot> {
    const authKey = (await getUserTokenAsync()) ?? ''
    if (!authKey) return { giveaways: [], enteredIds: new Set() }
    const currentSnapshot = cachedSnapshot
    const cached = currentSnapshot?.authKey === authKey && Date.now() - currentSnapshot.fetchedAt < CACHE_TTL_MS ? currentSnapshot.value : null
    if (cached) options?.onPreview?.(cached)
    const currentRequest = snapshotRequest
    if (currentRequest && currentRequest.authKey === authKey) {
        return currentRequest.promise
    }

    if (!options?.force && cached) return cached

    const fetchSnapshot = (query: typeof GetSubscriptionGiveaways) =>
        apolloClient.query<SubscriptionGiveawaysResponse>({
            query,
            fetchPolicy: 'no-cache',
            context: requestContext(authKey),
        })
    const request = fetchSnapshot(GetSubscriptionGiveaways)
        .catch(error => {
            if (!isMissingField(error, 'planType', 'subscription_giveaway')) throw error
            return fetchSnapshot(GetLegacySubscriptionGiveaways)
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

function isMissingField(error: unknown, field: string, type: string): boolean {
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
        errors[0].message.startsWith(`Cannot query field "${field}" on type "${type}"`)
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
        if (isMissingField(error, 'getMySubscriptionGiveawayPrizes', 'Query')) return null
        throw error
    }
}

export type GiveawayPrizeClaim = Pick<SubscriptionGiveawayPrize, 'prizeStatus' | 'upgradeDays' | 'claimAfterInfinite'>

export async function claimSubscriptionGiveawayPrize(entryId: string, expectedUpgradeDays: number): Promise<GiveawayPrizeClaim> {
    const token = await getUserTokenAsync()
    if (!token) throw new Error('Subscription giveaway authentication required')

    const { data } = await apolloClient.mutate<{ claimSubscriptionGiveawayPrize: GiveawayPrizeClaim }>({
        mutation: CLAIM_PRIZE,
        variables: { entryId, expectedUpgradeDays },
        fetchPolicy: 'no-cache',
        context: requestContext(token),
    })
    const claim = data?.claimSubscriptionGiveawayPrize
    if (!claim?.prizeStatus) throw new Error('Failed to claim giveaway prize')
    return claim
}
