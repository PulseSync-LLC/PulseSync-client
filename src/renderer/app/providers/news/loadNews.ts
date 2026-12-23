import GET_VISIBLE_NEWS from '@entities/news/api/getVisibleNews.query'

import type { GetVisibleNewsData, NewsContextValue } from './types'
import type { ApolloClient } from '@apollo/client'

const NEWS_TIMEOUT_MS = 15_000

type NewsState = Omit<NewsContextValue, 'refresh'>

export function createNewsLoader(client: ApolloClient, update: (state: NewsState) => void) {
    let current: AbortController | undefined

    function cancel() {
        current?.abort()
        current = undefined
    }

    async function refresh() {
        cancel()
        const controller = new AbortController()
        current = controller
        const { signal } = controller
        const news = client.readQuery<GetVisibleNewsData>({ query: GET_VISIBLE_NEWS })?.getVisibleNews ?? []
        update({ news, loading: true, error: null })

        const timer = setTimeout(() => controller.abort(new Error('News request timed out')), NEWS_TIMEOUT_MS)
        try {
            // Include async authentication in the deadline, even before HttpLink starts fetch.
            const { data } = await Promise.race([
                client.query<GetVisibleNewsData>({
                    query: GET_VISIBLE_NEWS,
                    fetchPolicy: 'no-cache',
                    context: { optionalAuth: true, queryDeduplication: false, fetchOptions: { signal } },
                }),
                new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
            ])
            if (current !== controller || signal.aborted) return
            // A superseded response must not replace the cache used by the next attempt.
            if (data) client.writeQuery({ query: GET_VISIBLE_NEWS, data })
            update({ news: data?.getVisibleNews ?? [], loading: false, error: null })
        } catch (error) {
            if (current === controller) update({ news, loading: false, error: error instanceof Error ? error : new Error(String(error)) })
        } finally {
            clearTimeout(timer)
            if (current === controller) current = undefined
        }
    }

    return { refresh, cancel }
}
