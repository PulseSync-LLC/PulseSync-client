import { useCallback, useEffect, useMemo, useState } from 'react'

import { type CatalogFilters, type CatalogPages, catalogVariables, finishPage, requestMore, selectPages } from '@pages/store/lib/catalogPages'
import GetStoreAddonsQuery from '@entities/addon/api/getStoreAddons.query'
import apolloClient from '@shared/api/apolloClient'

import type { StoreAddon, StoreAddonsPayload } from '@entities/addon/model/storeAddon.interface'

interface StorePageOptions extends CatalogFilters {
    enabled: boolean
    viewer: { id: string; perms: string }
    searchMode: boolean
}

// Keep the two home lists when browsing other tabs, but retain only the latest search.
type StorePageCache = Partial<Record<'stable' | 'dev' | 'search', CatalogPages>>

export default function useStorePages({ enabled, viewer, searchMode, releaseChannel, search, type, sortBy, sortOrder }: StorePageOptions) {
    const [cache, setCache] = useState<StorePageCache>({})
    const slot = searchMode ? 'search' : releaseChannel
    const variables = useMemo(
        () => catalogVariables({ releaseChannel, search, type, sortBy, sortOrder }),
        [releaseChannel, search, type, sortBy, sortOrder],
    )
    const key = JSON.stringify([viewer.id, viewer.perms, variables])
    const pages = selectPages(cache[slot], key)
    const nextPage = pages.page + 1
    const loading = pages.status === 'loading'

    useEffect(() => {
        if (!enabled || !loading) return
        const controller = new AbortController()
        setCache(current => (current[slot]?.key === key ? current : { ...current, [slot]: selectPages(current[slot], key) }))

        const complete = (result?: StoreAddonsPayload) => {
            if (controller.signal.aborted) return
            setCache(current => {
                const list = current[slot]
                return list ? { ...current, [slot]: finishPage(list, key, nextPage, result) } : current
            })
        }
        void apolloClient
            .query<{ getStoreAddons: StoreAddonsPayload }>({
                query: GetStoreAddonsQuery,
                variables: { ...variables, page: nextPage },
                fetchPolicy: 'no-cache',
                errorPolicy: 'none',
                context: { queryDeduplication: false, fetchOptions: { signal: controller.signal } },
            })
            .then(response => complete(response.data?.getStoreAddons))
            .catch(error => {
                if (!controller.signal.aborted) console.error('[Store] failed to load addons', error)
                complete()
            })
        return () => controller.abort()
    }, [enabled, key, loading, nextPage, slot, variables])

    const updateAddons = useCallback((update: (addon: StoreAddon) => StoreAddon) => {
        setCache(current => {
            const updated = { ...current }
            for (const slot of ['stable', 'dev', 'search'] as const) {
                const list = current[slot]
                if (list) updated[slot] = { ...list, addons: list.addons.map(update) }
            }
            return updated
        })
    }, [])

    return {
        addons: pages.addons,
        initialLoading: loading && !pages.page,
        loading,
        failed: pages.status === 'error',
        hasMore: pages.page < pages.totalPages,
        loadMore: () =>
            setCache(current => {
                const list = current[slot]
                return list?.key === key ? { ...current, [slot]: requestMore(list) } : current
            }),
        updateAddons,
    }
}
