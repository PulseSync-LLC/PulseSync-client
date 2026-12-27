import { markUiNotReady } from './uiReady'

import type { BrowserWindow } from 'electron'

const RENDERER_IDLE_TIMEOUT_MS = 60_000

let suspended = false
let unloading: Promise<void> | undefined
let restoring: Promise<void> | undefined
let timer: NodeJS.Timeout | undefined
let window: BrowserWindow | undefined
let savedHash = ''
let restoreRenderer: ((hash: string) => Promise<void>) | undefined
let canSuspend: () => boolean = () => false

export const isRendererSuspended = (): boolean => suspended

function isHiddenOrMinimized(target: BrowserWindow | undefined): target is BrowserWindow {
    return !!target && !target.isDestroyed() && (!target.isVisible() || target.isMinimized())
}

function cancelRendererSuspension(): void {
    clearTimeout(timer)
    timer = undefined
}

export function scheduleRendererSuspension(): void {
    // Background preference changes must not restart the idle countdown.
    if (timer || suspended || !isHiddenOrMinimized(window)) return
    timer = setTimeout(() => {
        timer = undefined
        const target = window
        if (suspended || !isHiddenOrMinimized(target)) return
        if (!canSuspend() || target.webContents.isDevToolsOpened() || target.webContents.isLoading()) {
            scheduleRendererSuspension()
            return
        }
        savedHash = new URL(target.webContents.getURL()).hash
        suspended = true
        markUiNotReady()
        unloading = target
            .loadURL('about:blank')
            .then(() => {
                if (!target.isDestroyed()) target.webContents.navigationHistory.clear()
            })
            .catch(error => {
                console.warn('Could not suspend the hidden renderer:', error)
            })
            .finally(() => {
                unloading = undefined
            })
    }, RENDERER_IDLE_TIMEOUT_MS)
    timer.unref()
}

export function ensureRendererLoaded(hash?: string): Promise<void> {
    cancelRendererSuspension()
    if (hash && suspended) savedHash = hash
    const restore = restoreRenderer
    if (!suspended || !restore) return Promise.resolve()

    restoring ??= (async () => {
        await unloading
        await restore(savedHash)
        suspended = false
        // The window may have been minimized again while the UI was loading.
        scheduleRendererSuspension()
    })().finally(() => {
        restoring = undefined
    })
    return restoring
}

export function configureRendererMemory(target: BrowserWindow, options: { canSuspend(): boolean; restore(hash: string): Promise<void> }): void {
    window = target
    restoreRenderer = options.restore
    canSuspend = options.canSuspend
    const onReveal = () => {
        void ensureRendererLoaded().catch(error => console.warn('Could not restore the renderer:', error))
    }
    target.on('hide', scheduleRendererSuspension)
    target.on('minimize', scheduleRendererSuspension)
    target.on('show', onReveal)
    target.on('restore', onReveal)
    target.once('closed', cancelRendererSuspension)
}
