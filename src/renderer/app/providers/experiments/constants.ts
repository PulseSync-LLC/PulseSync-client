export const CLIENT_EXPERIMENTS = {
    ClientListenTogether: 'ClientListenTogether',
    ClientSubscriptionGiveaways: 'ClientSubscriptionGiveaways',
    ClientFriends: 'ClientFriends',
    ClientAddonRelations: 'ClientAddonRelations',
    ClientExtensionStoreAccess: 'ClientExtensionStoreAccess',
    ClientExtensionStorePublishing: 'ClientExtensionStorePublishing',
    ClientLegacyAddonRestrictions: 'ClientLegacyAddonRestrictions',
    ClientUsersPageAccess: 'ClientUsersPageAccess',
    ClientTrackSending: 'ClientTrackSending',
    ClientMetricsSending: 'ClientMetricsSending',
    ClientDevToBetaSwitch: 'ClientDevToBetaSwitch',
    WebSubscriptionsPage: 'WebSubscriptionsPage',
} as const

export const KNOWN_CLIENT_EXPERIMENT_KEYS = Object.values(CLIENT_EXPERIMENTS)

export type KnownClientExperimentKey = (typeof CLIENT_EXPERIMENTS)[keyof typeof CLIENT_EXPERIMENTS]

// Keep support for backend-driven experiments that are not yet added to the local constants map.
export type ClientExperimentKey = KnownClientExperimentKey | (string & {})

export function isKnownClientExperimentKey(key: string): key is KnownClientExperimentKey {
    return KNOWN_CLIENT_EXPERIMENT_KEYS.includes(key as KnownClientExperimentKey)
}

export function isEnabledExperimentGroup(group: string): boolean {
    return group === 'on' || group.startsWith('on_')
}
