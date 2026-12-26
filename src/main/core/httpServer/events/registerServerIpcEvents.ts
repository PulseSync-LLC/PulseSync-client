import { ipcMain } from 'electron'

import MainEvents from '../../../../common/types/mainEvents'
import { setPlayerSubscriptions } from '../playerSubscriptions'

interface StateLike {
    get: (key: string) => any
}

interface LoggerLike {
    http: {
        log: (...args: any[]) => void
    }
}

interface RegisterServerIpcEventsOptions {
    isAppDev: boolean
    state: StateLike
    logger: LoggerLike
    startSocketServer: () => Promise<void>
    stopSocketServer: () => Promise<void>
    sendDataToMusic: () => void
    sendExtensions: () => Promise<number>
    sendPremiumUserToClients: (args: any) => void
    getCurrentTrack: () => number
    runAddonSettingsAction: (addonId: unknown, actionId: unknown) => Promise<boolean>
    setAddonSettingsSecret: (addonId: unknown, key: unknown, value: unknown) => Promise<boolean>
}

export const registerServerIpcEvents = ({
    isAppDev,
    state,
    logger,
    startSocketServer,
    stopSocketServer,
    sendDataToMusic,
    sendExtensions,
    sendPremiumUserToClients,
    getCurrentTrack,
    runAddonSettingsAction,
    setAddonSettingsSecret,
}: RegisterServerIpcEventsOptions) => {
    ipcMain.on(MainEvents.WEBSOCKET_START, async () => {
        if (isAppDev && !state.get('settings.devSocket')) return
        logger.http.log('WEBSOCKET_START: starting server...')
        await startSocketServer()
    })

    ipcMain.on(MainEvents.WEBSOCKET_STOP, async () => {
        logger.http.log('WEBSOCKET_STOP: stopping server...')
        await stopSocketServer()
    })

    ipcMain.on(MainEvents.REFRESH_MOD_INFO, () => {
        logger.http.log('REFRESH_MOD_INFO: forcing data send...')
        sendDataToMusic()
    })

    ipcMain.on(MainEvents.REFRESH_EXTENSIONS, async () => {
        await sendExtensions()
    })

    ipcMain.on(MainEvents.SEND_PREMIUM_USER, (_event, args) => {
        logger.http.log('SEND_PREMIUM_USER received:', args.ok)
        if (!args.ok) return
        sendPremiumUserToClients(args)
    })

    ipcMain.handle(MainEvents.RUN_ADDON_SETTINGS_ACTION, (_event, addonId, actionId) => runAddonSettingsAction(addonId, actionId))
    ipcMain.handle(MainEvents.SET_ADDON_SETTINGS_SECRET, (_event, addonId, key, value) => setAddonSettingsSecret(addonId, key, value))
    ipcMain.on(MainEvents.PLAYER_SUBSCRIPTIONS, setPlayerSubscriptions)
    ipcMain.on(MainEvents.GET_TRACK_INFO, () => {
        const recipients = getCurrentTrack()
        if (recipients > 0) {
            logger.http.log(`GET_TRACK_INFO: requested current track from ${recipients} music client(s)`)
        }
    })
}
