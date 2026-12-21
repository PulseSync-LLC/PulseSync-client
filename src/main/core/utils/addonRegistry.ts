import * as fs from 'original-fs'
import * as path from 'path'

import { resolveInstalledAddonVersion } from '@common/addons/addonVersion'

import { resolveAddonInstallSource, resolveAddonPublicationFingerprint } from './addonIdentity'
import { getAddonsRoot, isAddonInventoryEntry } from './addonPaths'
import { listBackgroundAddonEntries, readAddonJson, readBackgroundAddonJson } from './backgroundAddonFiles'

type AddonMetadataRecord = {
    author?: string | string[]
    directoryName: string
    fingerprint?: string
    id?: string
    installSource?: 'local' | 'store'
    name?: string
    storeAddonId?: string
    storeReleaseChannel?: 'stable' | 'dev'
    type?: string
    version?: string
}

const readText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const readAddonMetadata = (directoryName: string, readJson = readAddonJson): AddonMetadataRecord | null => {
    try {
        const parsed = readJson(path.join(getAddonsRoot(), directoryName, 'metadata.json')) as Record<string, unknown> | null | undefined
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
        const installSource = resolveAddonInstallSource(parsed, directoryName)
        return {
            author: (parsed.author as string | string[] | undefined) || undefined,
            directoryName,
            fingerprint: resolveAddonPublicationFingerprint(parsed),
            id: readText(parsed.id),
            installSource,
            name: readText(parsed.name),
            storeAddonId: readText(parsed.storeAddonId),
            storeReleaseChannel: parsed.storeReleaseChannel === 'dev' ? 'dev' : 'stable',
            type: readText(parsed.type),
            version: resolveInstalledAddonVersion(parsed.version, installSource),
        }
    } catch {
        return null
    }
}

export const listAddonMetadata = (background = false): AddonMetadataRecord[] => {
    try {
        const entries = background ? listBackgroundAddonEntries() : fs.readdirSync(getAddonsRoot())
        const readJson = background ? readBackgroundAddonJson : readAddonJson
        return entries
            .filter(isAddonInventoryEntry)
            .map(directoryName => readAddonMetadata(directoryName, readJson))
            .filter((item): item is AddonMetadataRecord => item !== null)
    } catch {
        return []
    }
}

export const resolveAddonDirectory = (ref: unknown): string => {
    const raw = readText(ref)
    if (!raw || !isAddonInventoryEntry(raw)) return ''

    const directPath = path.join(getAddonsRoot(), raw)
    if (fs.existsSync(directPath) && fs.statSync(directPath).isDirectory()) {
        return raw
    }

    const lower = raw.toLowerCase()
    const match = listAddonMetadata().find(
        addon =>
            addon.directoryName.toLowerCase() === lower ||
            readText(addon.id).toLowerCase() === lower ||
            readText(addon.storeAddonId).toLowerCase() === lower ||
            readText(addon.name).toLowerCase() === lower,
    )

    return match?.directoryName || ''
}

export const resolveAddonIdentity = (ref: unknown): { directoryName: string; name: string; id: string } | null => {
    const directoryName = resolveAddonDirectory(ref)
    if (!directoryName) return null
    const metadata = readAddonMetadata(directoryName)
    return { directoryName, name: readText(metadata?.name) || directoryName, id: readText(metadata?.id) || directoryName }
}

export const resolveAddonDisplayName = (ref: unknown): string => resolveAddonIdentity(ref)?.name || ''

export const resolveAddonId = (ref: unknown): string => resolveAddonIdentity(ref)?.id || ''

export const findStoreInstallTarget = (
    storeAddonId: string | undefined,
    fingerprint: string,
    channel?: 'stable' | 'dev',
): AddonMetadataRecord | undefined => {
    const installed = listAddonMetadata()
    const storeId = readText(storeAddonId).toLowerCase()
    const matchingStore = installed
        .filter(
            item =>
                storeId &&
                item.installSource === 'store' &&
                item.storeAddonId?.toLowerCase() === storeId &&
                (!channel || item.storeReleaseChannel === channel),
        )
        .sort((left, right) => left.directoryName.localeCompare(right.directoryName))
    if (channel || matchingStore.length || !fingerprint) return matchingStore[0]
    return installed.find(item => item.installSource === 'local' && item.fingerprint === fingerprint)
}
