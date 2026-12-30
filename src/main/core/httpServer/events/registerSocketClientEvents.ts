import RendererEvents from '../../../../common/types/rendererEvents'
import { exchangeBrowserAuthCode, processBrowserAuth } from '../../auth/browserAuth'
import { extractInstallModUpdateFromPayload, installModUpdateFromAsar } from '../../mod/installModUpdateFrom'
import { realtime } from '../../realtime'
import { sendPlayerEvent } from '../playerSubscriptions'

import type { createTrackSources } from '../trackSources'
import type { BrowserWindow } from 'electron'
import type { Socket } from 'socket.io'

interface StateLike {
    get: (key: string) => any
    set: (key: string, value: any) => void
}

interface LoggerLike {
    http: {
        log: (...args: any[]) => void
        warn: (...args: any[]) => void
        error: (...args: any[]) => void
    }
}

interface RegisterSocketClientEventsOptions {
    socket: Socket
    state: StateLike
    logger: LoggerLike
    mainWindow: BrowserWindow
    allowedWebOrigins: readonly string[]
    getAuthorized: () => boolean
    getAuthorizationStatus: () => { authorized: boolean; pending: boolean; validationContext?: string }
    trackSources: ReturnType<typeof createTrackSources>
    sendDataToMusic: (options?: {
        targetSocket?: Socket
        currentAddonStateHashVersion?: number
        currentAddonStateHash?: string
        webHostAddonProtocolVersion?: number
    }) => void
    sendUserValidationToken: (targetSocket?: Socket) => Promise<void>
    handleWebDeeplink: (url: string) => Promise<boolean>
    setAddonSetting: (addonId: string, key: unknown, value: unknown) => boolean
    getAddonSettingsSecret: (addonId: unknown, key: unknown) => Promise<string | null>
}

type WebDeeplinkAck = (result: { ok: boolean; error?: 'forbidden' | 'invalid_deeplink' | 'open_failed' }) => void

export const registerSocketClientEvents = ({
    socket,
    state,
    logger,
    mainWindow,
    allowedWebOrigins,
    getAuthorized,
    getAuthorizationStatus,
    trackSources,
    sendDataToMusic,
    sendUserValidationToken,
    handleWebDeeplink,
    setAddonSetting,
    getAddonSettingsSecret,
}: RegisterSocketClientEventsOptions) => {
    const sendToRenderer = (channel: string, ...args: any[]) => {
        if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
        mainWindow.webContents.send(channel, ...args)
    }

    const version = (socket.handshake.query.v as string) || state.get('mod.version')
    const clientType = (socket.handshake.query.type as string) || 'yaMusic'
    ;(socket as any).clientType = clientType
    ;(socket as any).hasPong = false
    const isMusicClient = () => clientType === 'yaMusic' && socket.data.modIntegrityVerified === true
    const isTrustedWebClient = () => {
        const origin = socket.handshake.headers.origin
        return clientType === 'web' && typeof origin === 'string' && allowedWebOrigins.includes(origin)
    }

    logger.http.log(`New client connected: version=${version}, type=${clientType}`)
    socket.emit('PING', { message: 'Connected to server', browserAuthV2: isTrustedWebClient() })

    socket.on(
        'READY',
        async (payload?: {
            addonStateHashVersion?: number
            addonStateHash?: string
            webHostAddonProtocolVersion?: number
            userValidationProtocolVersion?: number
            addonSettingsActionsVersion?: number
        }) => {
            logger.http.log('READY received from client')
            if (!isMusicClient()) return

            sendToRenderer(RendererEvents.CLIENT_READY)
            ;(socket as any).hasPong = true
            socket.data.addonSettingsActionsVersion = payload?.addonSettingsActionsVersion
            ;(socket as any).webHostAddonProtocolVersion = payload?.webHostAddonProtocolVersion
            ;(socket as any).userValidationProtocolVersion = payload?.userValidationProtocolVersion
            socket.emit('AUTH_STATUS', getAuthorizationStatus())
            if (getAuthorized()) {
                void sendUserValidationToken(socket)
                sendDataToMusic({
                    targetSocket: socket,
                    currentAddonStateHashVersion: payload?.addonStateHashVersion,
                    currentAddonStateHash: typeof payload?.addonStateHash === 'string' ? payload.addonStateHash : undefined,
                    webHostAddonProtocolVersion: payload?.webHostAddonProtocolVersion,
                })
            }
        },
    )

    socket.on(
        'ADDON_SETTINGS_SET',
        (request?: { addonId?: unknown; key?: unknown; value?: unknown }, acknowledge?: (result: { ok: boolean; error?: string }) => void) => {
            if (typeof acknowledge !== 'function') return
            if (!isMusicClient() || !getAuthorized()) {
                acknowledge({ ok: false, error: 'Addon settings access denied' })
                return
            }

            const addonId = request?.addonId
            try {
                if (typeof addonId !== 'string' || !setAddonSetting(addonId, request?.key, request?.value)) {
                    acknowledge({ ok: false, error: 'Unknown addon setting or invalid value' })
                    return
                }
            } catch {
                acknowledge({ ok: false, error: 'Could not save addon setting' })
                return
            }

            if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
                sendToRenderer(RendererEvents.ADDON_SETTINGS_CHANGED, addonId)
            }
            acknowledge({ ok: true })
        },
    )

    socket.on(
        'ADDON_SETTINGS_SECRET_GET',
        async (request?: { addonId?: unknown; key?: unknown }, acknowledge?: (result: { ok: boolean; value?: string | null }) => void) => {
            if (typeof acknowledge !== 'function') return
            if (!isMusicClient() || !getAuthorized()) {
                acknowledge({ ok: false })
                return
            }

            try {
                const value = await getAddonSettingsSecret(request?.addonId, request?.key)
                acknowledge(isMusicClient() && getAuthorized() ? { ok: true, value } : { ok: false })
            } catch {
                acknowledge({ ok: false })
            }
        },
    )

    socket.on('IS_PREMIUM_USER', async () => {
        if (!isMusicClient()) return
        logger.http.log('IS_PREMIUM_USER received')
        if (!getAuthorized()) {
            logger.http.warn('Unauthorized IS_PREMIUM_USER request, ignoring.')
        } else {
            sendToRenderer(RendererEvents.IS_PREMIUM_USER)
        }
    })

    socket.on('BROWSER_BAN', (args: any) => {
        logger.http.log('BROWSER_BAN received:', args)
        sendToRenderer(RendererEvents.AUTH_BANNED, { reason: args.reason })
    })

    socket.on('BROWSER_AUTH_V2', async (payload: { code?: unknown } | undefined, acknowledge?: (result: { ok: boolean }) => void) => {
        if (typeof acknowledge !== 'function') return
        if (!isTrustedWebClient() || typeof payload?.code !== 'string') {
            acknowledge({ ok: false })
            return
        }

        try {
            const credentials = await exchangeBrowserAuthCode(payload.code)
            acknowledge({ ok: credentials ? await processBrowserAuth(credentials, { window: mainWindow }) : false })
        } catch {
            logger.http.warn('Could not complete browser authentication over the local socket')
            acknowledge({ ok: false })
        }
    })

    socket.on('OPEN_DEEPLINK', async (payload: { url?: unknown } | undefined, acknowledge?: WebDeeplinkAck) => {
        if (!isTrustedWebClient()) {
            logger.http.warn('OPEN_DEEPLINK rejected: untrusted web client')
            acknowledge?.({ ok: false, error: 'forbidden' })
            return
        }

        const url = typeof payload?.url === 'string' ? payload.url.trim() : ''
        if (!url || url.length > 4_096) {
            logger.http.warn('OPEN_DEEPLINK rejected: invalid payload')
            acknowledge?.({ ok: false, error: 'invalid_deeplink' })
            return
        }

        try {
            const opened = await handleWebDeeplink(url)
            acknowledge?.(opened ? { ok: true } : { ok: false, error: 'invalid_deeplink' })
        } catch (error) {
            logger.http.error('OPEN_DEEPLINK failed:', error)
            acknowledge?.({ ok: false, error: 'open_failed' })
        }
    })

    socket.on('UPDATE_DATA', (payload: any) => {
        if (!isMusicClient()) return
        trackSources.update(socket, payload)
    })

    socket.on('UPDATE_DOWNLOAD_INFO', () => {
        if (!isMusicClient() || !getAuthorized()) return
        sendPlayerEvent(RendererEvents.TRACK_INFO, trackSources.getTrackData())
    })

    socket.on('INSTALL_MOD_UPDATE_FROM', async (payload: any) => {
        if (!isMusicClient() || !getAuthorized()) return
        logger.http.log('INSTALL_MOD_UPDATE_FROM received:', payload)
        const asarPath = extractInstallModUpdateFromPayload(payload)
        if (!asarPath) {
            logger.http.warn('INSTALL_MOD_UPDATE_FROM ignored: invalid payload')
            return
        }

        const result = await installModUpdateFromAsar(asarPath, mainWindow, 'socket')
        if (!result.success) {
            logger.http.warn('INSTALL_MOD_UPDATE_FROM failed:', result)
        }
    })

    socket.on(RendererEvents.SEND_TRACK, (payload: any) => {
        if (!isMusicClient() || !getAuthorized()) return
        realtime.trackPlayedEnough(payload.data)
        sendPlayerEvent(RendererEvents.SEND_TRACK, payload.data)
    })

    socket.on('disconnect', () => {
        logger.http.log('Client disconnected')
        trackSources.remove(socket)
    })

    socket.on('error', (err: any) => {
        logger.http.error('Socket.IO error:', err)
    })
}
