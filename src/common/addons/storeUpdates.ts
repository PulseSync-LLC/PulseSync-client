import { compareAddonVersions, parseAddonVersion } from './addonVersion'

export const storeReleaseChannels = ['stable', 'dev'] as const
type StoreReleaseChannel = (typeof storeReleaseChannels)[number]

type InstalledAddon = {
    installSource?: string | null
    storeAddonId?: string | null
    storeReleaseChannel?: StoreReleaseChannel | null
    version?: string
}

type StoreRelease = {
    downloadUrl?: string | null
    releaseChannels?: readonly StoreReleaseChannel[]
    status?: string
    version: string
}

type Publication = {
    id: string
    currentRelease?: StoreRelease | null
    requestedChannel?: StoreReleaseChannel
}

export const getStoreReleaseChannel = (addon: InstalledAddon): StoreReleaseChannel => (addon.storeReleaseChannel === 'dev' ? 'dev' : 'stable')

export function getInstalledStoreAddonIds(addons: readonly InstalledAddon[], channel: StoreReleaseChannel): string[] {
    return [
        ...new Set(
            addons
                .filter(addon => addon.installSource === 'store' && getStoreReleaseChannel(addon) === channel)
                .map(addon => addon.storeAddonId?.trim())
                .filter((id): id is string => !!id),
        ),
    ]
}

export function selectStoreAddonUpdates<Addon extends InstalledAddon, StoreAddon extends Publication>(
    addons: readonly Addon[],
    publications: readonly StoreAddon[],
) {
    type Candidate = { publication: StoreAddon; version: string; downloadUrl: string }
    const candidates = { stable: new Map<string, Candidate>(), dev: new Map<string, Candidate>() }

    for (const publication of publications) {
        const release = publication.currentRelease
        const version = parseAddonVersion(release?.version)
        if (!release?.downloadUrl || !version) continue
        // Older update endpoints can omit status and channel metadata for an already selected release.
        if (release.status !== 'accepted' && !(publication.requestedChannel && release.status == null)) continue

        const id = publication.id.trim().toLowerCase()
        for (const channel of publication.requestedChannel ? [publication.requestedChannel] : storeReleaseChannels) {
            // The dev endpoint can select a stable release because its catalog includes both channels.
            if (publication.requestedChannel !== 'dev' && release.releaseChannels?.includes(channel) === false) continue
            const current = candidates[channel].get(id)
            if (!current || compareAddonVersions(version, current.version) > 0) {
                candidates[channel].set(id, { publication, version, downloadUrl: release.downloadUrl })
            }
        }
    }

    return addons.flatMap(addon => {
        const id = addon.storeAddonId?.trim().toLowerCase()
        const version = parseAddonVersion(addon.version)
        if (addon.installSource !== 'store' || !id || !version) return []
        const channel = getStoreReleaseChannel(addon)
        const candidate = candidates[channel].get(id)
        return candidate && compareAddonVersions(candidate.version, version) > 0 ? [{ addon, channel, ...candidate }] : []
    })
}
