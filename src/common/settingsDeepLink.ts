export const SETTINGS_DEEP_LINK_SECTIONS = [
    'general',
    'startup',
    'account',
    'connections',
    'integrations',
    'addons',
    'obs',
    'updates',
    'system',
    'developer',
    'experiments',
    'metrics',
    'components',
    'navigation',
] as const

export type SettingsDeepLinkSection = (typeof SETTINGS_DEEP_LINK_SECTIONS)[number]

const connectionResults = ['linked', 'cancelled', 'taken', 'failed'] as const
export type ConnectionResult = (typeof connectionResults)[number]
export const isConnectionResult = (value: unknown): value is ConnectionResult => connectionResults.some(result => result === value)

export type OpenSettingsModalPayload = {
    activeSection: SettingsDeepLinkSection
    connectionResult?: ConnectionResult
    modalName: 'SETTINGS'
}

export const isSettingsDeepLinkSection = (value: unknown): value is SettingsDeepLinkSection =>
    typeof value === 'string' && SETTINGS_DEEP_LINK_SECTIONS.some(section => section === value)
