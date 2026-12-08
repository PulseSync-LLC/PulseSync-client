import RendererEvents from '@common/types/rendererEvents'

import { mainWindow } from '../createWindow'
import { realtime } from '../realtime'
import { isRendererSuspended } from '../rendererMemory'

import type { IpcMainEvent, WebContents } from 'electron'

type Subscriptions = { full: boolean; played: boolean; status: boolean }
const subscriptions = new WeakMap<WebContents, Subscriptions | undefined>()

export function setPlayerSubscriptions(event: IpcMainEvent, requested: (Partial<Subscriptions> & { initialStatus?: boolean }) | null): void {
    const contents = event.sender
    if (!requested || !mainWindow || mainWindow.isDestroyed() || contents !== mainWindow.webContents || event.senderFrame !== contents.mainFrame)
        return
    if (!subscriptions.has(contents)) {
        contents.on('did-start-navigation', details => {
            if (details.isMainFrame && !details.isSameDocument) subscriptions.set(contents, undefined)
        })
    }
    const state = { full: requested.full === true, played: requested.played === true, status: requested.status === true }
    const sendInitialStatus = state.status && (requested.initialStatus === true || !subscriptions.get(contents)?.status)
    subscriptions.set(contents, state)
    if (sendInitialStatus) contents.send(RendererEvents.PLAYBACK_STATUS, realtime.playbackStatus)
}

export function sendPlayerEvent(channel: string, payload: unknown): void {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const contents = mainWindow.webContents
    if (contents.isDestroyed() || (isRendererSuspended() && contents.getURL() === 'about:blank')) return
    const state = subscriptions.get(contents)
    // Preloads predating subscription negotiation receive the original full events.
    const subscribed =
        channel === RendererEvents.PLAYBACK_STATUS
            ? state?.status
            : channel === RendererEvents.TRACK_INFO
              ? (state?.full ?? true)
              : (state?.played ?? true)
    if (subscribed) contents.send(channel, payload)
}
