import { useSyncExternalStore } from 'react'

import { selectStoreAddonUpdates } from '@common/addons/storeUpdates'
import { isRestrictedLegacyAddon } from '@entities/addon/lib/legacyAddonRestrictions'
import { desktopApi } from '@shared/desktop/desktopApi'

import type Addon from '@entities/addon/model/addon.interface'
import type { StoreAddon } from '@entities/addon/model/storeAddon.interface'

export function getStoreUpdates(addons: Addon[], publications: StoreAddon[], restrictLegacy: boolean) {
    const updates = new Map<Addon, StoreAddon>()
    const available = new Map<string, Addon>()
    for (const { addon, publication, channel } of selectStoreAddonUpdates(addons, publications)) {
        updates.set(addon, publication)
        if (isRestrictedLegacyAddon(addon, restrictLegacy) && publication.type === 'script') continue
        available.set(`${channel}:${publication.id.toLowerCase()}`, addon)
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
