import type { StoreAddon, StoreAddonsPayload } from '@entities/addon/model/storeAddon.interface'

const emptyAddons: StoreAddon[] = []

export interface CatalogFilters {
    releaseChannel: 'stable' | 'dev'
    search: string
    type?: StoreAddon['type']
    sortBy: 'downloads' | 'latestRelease' | 'name'
    sortOrder: 'asc' | 'desc'
}

export function catalogVariables({ releaseChannel, search, type, sortBy, sortOrder }: CatalogFilters) {
    return { pageSize: 50, releaseChannel, search: search.trim() || undefined, type: type ?? 'all', sortBy, sortOrder }
}

export interface CatalogPages {
    key: string
    addons: StoreAddon[]
    page: number
    totalPages: number
    status: 'loading' | 'ready' | 'error'
}

export function selectPages(cached: CatalogPages | undefined, key: string): CatalogPages {
    if (cached?.key === key) return cached
    return { key, addons: emptyAddons, page: 0, totalPages: 0, status: 'loading' }
}

export function requestMore(pages: CatalogPages): CatalogPages {
    if (pages.status === 'loading' || (pages.status === 'ready' && pages.page >= pages.totalPages)) return pages
    return { ...pages, status: 'loading' }
}

export function finishPage(pages: CatalogPages, key: string, page: number, result?: StoreAddonsPayload): CatalogPages {
    if (pages.key !== key || pages.status !== 'loading' || page !== pages.page + 1) return pages
    if (!result || !Array.isArray(result.addons) || !Number.isInteger(result.totalPages) || result.totalPages < 0) {
        return { ...pages, status: 'error' }
    }

    const seen = new Set(pages.addons.map(addon => addon.id))
    const addons = pages.addons.slice()
    for (const addon of result.addons) {
        if (seen.has(addon.id)) continue
        seen.add(addon.id)
        addons.push(addon)
    }
    return { key, addons, page, totalPages: result.totalPages, status: 'ready' }
}
