import { useSyncExternalStore } from 'react'

import { isRestrictedLegacyAddon } from '@entities/addon/lib/legacyAddonRestrictions'
import { desktopApi } from '@shared/desktop/desktopApi'
import { compareVersions } from '@shared/lib/utils'

import type Addon from '@entities/addon/model/addon.interface'
import type { StoreAddon } from '@entities/addon/model/storeAddon.interface'

export function getStoreUpdates(addons: Addon[], publications: StoreAddon[], restrictLegacy: boolean) {
    const releases = { stable: new Map<string, StoreAddon>(), dev: new Map<string, StoreAddon>() }
    for (const publication of publications) {
        const release = publication.currentRelease
        if (release?.status !== 'accepted' || !release.downloadUrl) continue
        if (release.releaseChannels?.includes('stable') !== false) releases.stable.set(publication.id, publication)
        if (release.releaseChannels?.includes('dev') !== false) releases.dev.set(publication.id, publication)
    }

    const updates = new Map<Addon, StoreAddon>()
    const available = new Map<string, Addon>()
    for (const addon of addons) {
        const id = addon.storeAddonId?.trim()
        if (addon.installSource !== 'store' || !id || !addon.version) continue
        const update = releases[addon.storeReleaseChannel === 'dev' ? 'dev' : 'stable'].get(id)
        if (!update?.currentRelease || compareVersions(update.currentRelease.version, addon.version) <= 0) continue

        updates.set(addon, update)
        if (isRestrictedLegacyAddon(addon, restrictLegacy) && update.type === 'script') continue
        available.set(id, addon)
    }
    return { updates, available: new Set(available.values()) }
}

export type AddonUpdateProgress = { done: number; total: number }

// Keep a single queue while the user navigates away from the add-ons page and back.
let progress: AddonUpdateProgress | null = null
const listeners = new Set<() => void>()

function setProgress(next: AddonUpdateProgress | null) {
    progress = next
    listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function useAddonUpdateProgress() {
    return useSyncExternalStore(subscribe, () => progress)
}

export async function updateStoreAddons(targets: Addon[], overrideGroup: string | undefined, refresh: () => Promise<unknown>) {
    if (progress || !targets.length) return

    const total = targets.length
    const failed: string[] = []
    let done = 0
    setProgress({ done, total })
    try {
        for (const addon of targets) {
            try {
                const result = (await desktopApi.addons.installStore({
                    id: addon.storeAddonId,
                    title: addon.name,
                    releaseChannel: addon.storeReleaseChannel ?? 'stable',
                    updateOnly: true,
                    openAfterInstall: false,
                    legacyAddonRestrictionsOverrideGroup: overrideGroup,
                })) as { success?: boolean; reason?: string }
                if (!result?.success) throw new Error(result?.reason || 'STORE_ADDON_UPDATE_FAILED')
                done++
                setProgress({ done, total })
            } catch (error) {
                console.error('[ExtensionPage] failed to update store addon', addon.name, error)
                failed.push(addon.name)
            }
        }
        await refresh()
        return { done, total, failed }
    } finally {
        setProgress(null)
    }
}
