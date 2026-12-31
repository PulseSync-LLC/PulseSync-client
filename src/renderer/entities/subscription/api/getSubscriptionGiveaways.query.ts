import gql from 'graphql-tag'

const giveawayFields = gql`
    fragment GiveawayFields on subscription_giveaway {
        uuid
        title
        description
        planCode
        durationMonths
        winnersCount
        status
        startsAt
        endsAt
    }
`

export default gql`
    query GetSubscriptionGiveawaysSnapshot {
        getSubscriptionGiveaways {
            ...GiveawayFields
            planType
        }
        getEnteredSubscriptionGiveawayIds
    }
    ${giveawayFields}
`

export const GetLegacySubscriptionGiveaways = gql`
    query GetLegacySubscriptionGiveawaysSnapshot {
        getSubscriptionGiveaways {
            ...GiveawayFields
        }
        getEnteredSubscriptionGiveawayIds
    }
    ${giveawayFields}
`
