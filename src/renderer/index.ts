import { RENDERER_ENTRY_PATH } from '@common/rendererAssets'

import assetWorkerUrl from './rendererAssetWorker?worker&url'

async function retireOlderAssetWorkers(current: URL): Promise<void> {
    const versions = new URL('../', current).href
    const scope = new URL('./', current).href
    for (const registration of await navigator.serviceWorker.getRegistrations()) {
        if (!registration.scope.startsWith(versions) || registration.scope === scope) continue
        if (!/^\d+\/$/u.test(registration.scope.slice(versions.length))) continue
        if (registration.active?.scriptURL.startsWith(`${registration.scope}rendererAssetWorker-`)) await registration.unregister()
    }
}

async function prepareAssetRecovery(): Promise<void> {
    if (PULSESYNC_DIST !== 'remote' || !('serviceWorker' in navigator)) return
    if (!RENDERER_ENTRY_PATH.test(location.pathname)) return

    const workers = navigator.serviceWorker
    const script = new URL(assetWorkerUrl, location.href)
    if (workers.controller?.scriptURL === script.href) return

    // Registration resolves before clients.claim(). Bound the wait inside Electron's startup deadline.
    const deadline = AbortSignal.timeout(1200)
    const { promise, resolve } = Promise.withResolvers<void>()
    workers.addEventListener('controllerchange', () => resolve(), { once: true, signal: deadline })
    deadline.addEventListener('abort', () => resolve(), { once: true })
    void workers
        .register(script)
        .catch(() => workers.register(script))
        .then(() => workers.ready)
        .then(() => retireOlderAssetWorkers(script))
        .catch(error => {
            console.warn('Renderer asset worker setup failed', error)
            resolve()
        })
    await promise
}

void prepareAssetRecovery()
    .catch(error => console.warn('Renderer asset recovery unavailable', error))
    .then(() => import('./app/index'))
