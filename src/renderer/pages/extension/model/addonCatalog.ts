import { useEffect, useState } from 'react'

import semver from 'semver'
import stringSimilarity from 'string-similarity'

import config from '@common/appConfig'

import type Addon from '@entities/addon/model/addon.interface'
import type { AddonWhitelistItem } from '@entities/addon/model/addonWhitelist.interface'

export const defaultOrder = {
    alphabet: 'asc',
    author: 'asc',
    date: 'asc',
    size: 'desc',
    type: 'asc',
} as const

export type SortKey = keyof typeof defaultOrder
export type AddonTypeFilter = 'all' | Addon['type']

const ENABLED_ADDONS_FIRST_KEY = 'pulsesync.addons.enabledFirst'

export function readEnabledAddonsFirst(): boolean {
    try {
        return window.localStorage.getItem(ENABLED_ADDONS_FIRST_KEY) === '1'
    } catch {
        return false
    }
}

export function saveEnabledAddonsFirst(enabled: boolean): void {
    try {
        window.localStorage.setItem(ENABLED_ADDONS_FIRST_KEY, enabled ? '1' : '0')
    } catch {}
}

export function useDebouncedValue<T>(value: T, delay: number) {
    const [debounced, setDebounced] = useState(value)

    useEffect(() => {
        const timeoutId = setTimeout(() => setDebounced(value), delay)
        return () => clearTimeout(timeoutId)
    }, [value, delay])

    return debounced
}

function normalizeSearchText(value: string): string {
    return value.trim().toLowerCase()
}

function tokenizeSearchText(value: string): string[] {
    return normalizeSearchText(value)
        .split(/[^a-z0-9а-яё._-]+/i)
        .map(token => token.trim())
        .filter(Boolean)
}

function matchesTokenSequence(target: string, query: string): boolean {
    const queryTokens = tokenizeSearchText(query)
    if (!queryTokens.length) return true

    const targetTokens = tokenizeSearchText(target)
    if (!targetTokens.length) return false

    return queryTokens.every(queryToken => targetTokens.some(targetToken => targetToken.includes(queryToken)))
}

function matchesFuzzyName(name: string, query: string): boolean {
    const normalizedName = normalizeSearchText(name)
    const normalizedQuery = normalizeSearchText(query)

    if (normalizedQuery.length < 4 || normalizedName.length < 4) {
        return false
    }

    if (normalizedName[0] !== normalizedQuery[0]) {
        return false
    }

    return stringSimilarity.compareTwoStrings(normalizedName, normalizedQuery) >= 0.72
}

export function getUniqueAddonTags(addons: Addon[]): string[] {
    const tags = new Set<string>()

    addons.filter(addon => addon.name !== 'Default').forEach(addon => (addon.tags || []).forEach(tag => tags.add(tag)))

    return Array.from(tags)
}

export function getUniqueAddonCreators(addons: Addon[]): string[] {
    const creators = new Set<string>()

    addons
        .filter(addon => addon.name !== 'Default')
        .forEach(addon => {
            if (typeof addon.author === 'string' && addon.author.trim() !== '') {
                creators.add(addon.author)
            }
        })

    return Array.from(creators)
}

type FilterAndSortAddonsParams = {
    addons: Addon[]
    enabledAddonKeys?: ReadonlySet<string>
    type: AddonTypeFilter
    selectedTags: Set<string>
    selectedCreators: Set<string>
    searchQuery: string
    sort: SortKey
    sortOrder: 'asc' | 'desc'
}

export function filterAndSortAddons({
    addons,
    enabledAddonKeys,
    type,
    selectedTags,
    selectedCreators,
    searchQuery,
    sort,
    sortOrder,
}: FilterAndSortAddonsParams): Addon[] {
    let result = addons.filter(addon => addon.name !== 'Default')

    if (type !== 'all') {
        result = result.filter(addon => addon.type === type)
    }

    if (selectedTags.size > 0) {
        result = result.filter(addon => addon.tags?.some(tag => selectedTags.has(tag)))
    }

    if (selectedCreators.size > 0) {
        result = result.filter(addon => typeof addon.author === 'string' && selectedCreators.has(addon.author))
    }

    if (searchQuery.trim()) {
        result = result.filter(item => {
            const normalizedQuery = normalizeSearchText(searchQuery)
            const authorString =
                typeof item.author === 'string'
                    ? normalizeSearchText(item.author)
                    : Array.isArray(item.author)
                      ? item.author.map(id => normalizeSearchText(String(id))).join(', ')
                      : ''
            const normalizedName = normalizeSearchText(item.name)

            let matches =
                normalizedName.includes(normalizedQuery) ||
                authorString.includes(normalizedQuery) ||
                matchesTokenSequence(normalizedName, normalizedQuery) ||
                matchesTokenSequence(authorString, normalizedQuery)

            if (!matches) {
                matches = matchesFuzzyName(item.name, normalizedQuery)
            }

            return matches
        })
    }

    const direction = sortOrder === 'asc' ? 1 : -1
    const sortResult = (compare: (a: Addon, b: Addon) => number) =>
        result.sort((a, b) => {
            const enabledOrder = enabledAddonKeys ? Number(enabledAddonKeys.has(b.directoryName)) - Number(enabledAddonKeys.has(a.directoryName)) : 0
            return enabledOrder || direction * compare(a, b)
        })

    switch (sort) {
        case 'type':
            return sortResult((a, b) => (a.type || '').localeCompare(b.type || ''))
        case 'alphabet':
            return sortResult((a, b) => a.name.localeCompare(b.name))
        case 'date':
            return sortResult((a, b) => {
                const dateA = Number(a.lastModifiedAt) || 0
                const dateB = Number(b.lastModifiedAt) || 0
                return dateA - dateB
            })
        case 'size':
            return sortResult((a, b) => {
                const sizeA = parseFloat(a.size || '0') || 0
                const sizeB = parseFloat(b.size || '0') || 0
                return sizeA - sizeB
            })
        case 'author':
            return sortResult((a, b) => {
                const authorA = typeof a.author === 'string' ? a.author : ''
                const authorB = typeof b.author === 'string' ? b.author : ''
                return authorA.localeCompare(authorB)
            })
        default:
            return result
    }
}

export function buildAddonImagePath(addon: Addon, fallbackAddonImage: string) {
    if (!addon.image) return fallbackAddonImage
    if (/^(https?:\/\/|data:)/i.test(addon.image.trim())) return addon.image

    return `http://127.0.0.1:${config.MAIN_PORT}/addon_file?directory=${encodeURIComponent(addon.directoryName)}&file=${encodeURIComponent(addon.image)}`
}

export function createWhitelistedAddonNames(addonWhitelist: AddonWhitelistItem[]) {
    return new Set(addonWhitelist.map(addon => addon.name.toLowerCase()))
}

export function isAddonWhitelisted(addon: Addon, whitelistedAddonNames: Set<string>) {
    const name = addon.name.toLowerCase()
    const directoryName = addon.directoryName.toLowerCase()
    return whitelistedAddonNames.has(name) || whitelistedAddonNames.has(directoryName)
}

export function checkAddonVersionSupported(addon: Addon, version: string | undefined | null, whitelistedAddonNames: Set<string>) {
    if (isAddonWhitelisted(addon, whitelistedAddonNames)) {
        return true
    }

    if (!version || !semver.valid(version)) {
        return false
    }

    return addon.supportedVersions?.some(range => semver.satisfies(version, range)) ?? false
}
