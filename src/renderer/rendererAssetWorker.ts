/// <reference lib="webworker" />

import { getAlternateRendererOrigin, RENDERER_ASSET_NAME } from '@common/rendererAssets'

const worker = self as unknown as ServiceWorkerGlobalScope
const scope = new URL(worker.registration.scope)
const assetRoot = `${scope.pathname}assets/`
const alternateOrigin = getAlternateRendererOrigin(scope.origin)
let preferAlternateUntil = 0

worker.addEventListener('activate', event => {
    event.waitUntil(worker.clients.claim())
})

async function fetchAsset(url: URL, signal: AbortSignal, cache: RequestCache, idleMs: number): Promise<Response | null> {
    // Reset on progress: a slow download of the main bundle can legitimately take longer than idleMs.
    const stalled = new AbortController()
    const startTimer = () => worker.setTimeout(() => stalled.abort(), idleMs)
    let timer = startTimer()
    try {
        const response = await fetch(url, {
            cache,
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([signal, stalled.signal]),
        })
        const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
        const validType = url.pathname.endsWith('.css') ? type === 'text/css' : type === 'text/javascript' || type === 'application/javascript'
        if (response.status !== 200 || !validType || !response.body) {
            await response.body?.cancel()
            return null
        }

        // Read to completion before handing a module to Chromium so a truncated transfer can be retried.
        const chunks: BlobPart[] = []
        const reader = response.body.getReader()
        while (true) {
            worker.clearTimeout(timer)
            timer = startTimer()
            const { done, value } = await reader.read()
            if (done) break
            chunks.push(value)
        }
        // A fresh response keeps relative imports and CSS URLs on the original build's origin.
        const body = new Blob(chunks, { type })
        return body.size ? new Response(body) : null
    } catch {
        signal.throwIfAborted()
        return null
    } finally {
        worker.clearTimeout(timer)
    }
}

async function loadAsset(request: Request, url: URL): Promise<Response> {
    const alternate = alternateOrigin ? new URL(url.pathname, alternateOrigin) : null
    const preferAlternate = alternate && Date.now() < preferAlternateUntil
    const primary = preferAlternate ? alternate : url
    const fallback = preferAlternate ? url : alternate
    const attempts = [primary, primary]
    if (fallback) attempts.push(fallback)

    for (const [index, target] of attempts.entries()) {
        request.signal.throwIfAborted()
        const response = await fetchAsset(target, request.signal, index === 1 ? 'reload' : 'default', index === 2 ? 7000 : 4000)
        if (!response) continue

        // Avoid making each dependency wait through the same outage.
        if (index === 2) preferAlternateUntil = target.origin === scope.origin ? 0 : Date.now() + 60_000
        return response
    }
    return Response.error()
}

worker.addEventListener('fetch', event => {
    const { request } = event
    if (request.method !== 'GET' || (request.destination !== 'script' && request.destination !== 'style')) return
    const url = new URL(request.url)
    if (url.origin !== scope.origin || url.search || !url.pathname.startsWith(assetRoot)) return
    if (!RENDERER_ASSET_NAME.test(url.pathname.slice(assetRoot.length))) return

    event.respondWith(loadAsset(request, url))
})
