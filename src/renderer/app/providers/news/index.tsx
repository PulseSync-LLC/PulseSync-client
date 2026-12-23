import { createContext, useContext, useEffect, useMemo, useState } from 'react'

import { useApolloClient } from '@apollo/client/react'

import { createNewsLoader } from './loadNews'

import type { NewsContextValue, NewsProviderProps } from '@app/providers/news/types'

const noopAsync = async (): Promise<void> => undefined

const defaultNewsContextValue: NewsContextValue = {
    news: [],
    loading: true,
    error: null,
    refresh: noopAsync,
}

export const NewsContext = createContext<NewsContextValue>(defaultNewsContextValue)

export function NewsProvider({ children, enabled = true }: NewsProviderProps) {
    const client = useApolloClient()
    const [state, setState] = useState<Omit<NewsContextValue, 'refresh'>>(defaultNewsContextValue)
    const loader = useMemo(() => createNewsLoader(client, setState), [client])

    useEffect(() => {
        if (enabled) void loader.refresh()
        return loader.cancel
    }, [enabled, loader])

    const value = useMemo(() => (enabled ? { ...state, refresh: loader.refresh } : defaultNewsContextValue), [state, enabled, loader])

    return <NewsContext.Provider value={value}>{children}</NewsContext.Provider>
}

export function useNews() {
    return useContext(NewsContext)
}
