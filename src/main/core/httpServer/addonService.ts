import { createHash } from 'node:crypto'

import * as fs from 'original-fs'
import * as path from 'path'

import { isAddonSettingsActionId, readAddonSettingsActions } from '@common/addons/handleEvents'

import MainEvents from '../../../common/types/mainEvents'
import RendererEvents from '../../../common/types/rendererEvents'
import { createModuleManifest, type ModuleManifest } from '../addonModules'
import { readLocalModules } from '../addonModules/local'
import { type Descriptor, sha256, throwModuleError } from '../addonModules/protocol'
import { getAddonsRoot, isAddonInventoryEntry, resolveExistingFileInsideBase } from '../utils/addonPaths'
import { listAddonMetadata, resolveAddonDirectory, resolveAddonIdentity } from '../utils/addonRegistry'
import { sanitizeLegacyScript } from '../utils/legacyScriptSanitizer'
import { recoverWebHostStoreAddonIdentity } from '../utils/storeAddonIdentity'
import { validateWebHostAddonRuntime } from '../utils/webHostAddonRuntime'
import { readAddonSecret, writeAddonSecret } from './addonSecrets'
import { isDeclaredAddonSecret, readAddonSettings, readWebHostAddonSettingsSchema, writeAddonSetting } from './addonSettings'

import type { Server as IOServer, Socket } from 'socket.io'

interface StateLike {
    get: (key: string) => any
    set: (key: string, value: any) => void
}

interface LoggerLike {
    http: {
        log: (...args: any[]) => void
        warn: (...args: any[]) => void
    }
}

interface CreateAddonServiceOptions {
    state: StateLike
    logger: LoggerLike
    getIo: () => IOServer | null
    getAuthorized: () => boolean
    getSelectedAddon: () => string
}

interface DataToMusicOptions {
    targetSocket?: Socket
    currentAddonStateHashVersion?: number
    currentAddonStateHash?: string
    webHostAddonProtocolVersion?: number
}

type ThemePayload = {
    name: string
    directoryName?: string
    css: string
    script: string
}

type RefreshedAddonPayload = {
    addon: string
    name: string
    directoryName: string
    id?: string
    css: string | null
    script: string | null
}

type WebHostAssetBase = {
    id: string
    name: string
    directoryName: string
    version?: string
    css: string
}

type WebHostAddonPayload = WebHostAssetBase & {
    type: 'web-addon'
    code: string
    allowedUrls: string[]
    requirements?: { minHostApi?: number; capabilities?: readonly string[] }
    cssScope?: 'addon' | 'global'
    securityManifest?: ModuleManifest
    catalogAddonId?: string
    localModules?: Record<string, Descriptor>
}

type WebHostThemePayload = WebHostAssetBase & {
    type: 'theme'
}

type WebHostAssetPayload = WebHostAddonPayload | WebHostThemePayload

type WebHostAddonsSnapshot = {
    hash: string
    addons: WebHostAssetPayload[]
    allowedUrls: string[]
    clientCapabilities: string[]
}

type AddonStateSnapshot = {
    theme: ThemePayload | null
    extensions: RefreshedAddonPayload[]
}

const canonicalizeAddonState = ({ theme, extensions }: AddonStateSnapshot) => ({
    theme:
        !theme || theme.name.toLowerCase() === 'default'
            ? { name: 'default', css: '', script: '' }
            : {
                  name: theme.name,
                  css: theme.css,
                  script: theme.script,
              },
    extensions: extensions
        .map(extension => ({
            addon: String(extension.addon || ''),
            name: String(extension.name || ''),
            directoryName: String(extension.directoryName || ''),
            id: String(extension.id || ''),
            css: typeof extension.css === 'string' ? extension.css : '',
            script: typeof extension.script === 'string' ? extension.script : '',
        }))
        .sort((left, right) => {
            const leftKey = JSON.stringify(left)
            const rightKey = JSON.stringify(right)
            return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
        }),
})

const hashAddonState = (snapshot: AddonStateSnapshot): string =>
    createHash('sha256')
        .update(JSON.stringify(canonicalizeAddonState(snapshot)))
        .digest('hex')

const WEB_HOST_ADDON_PROTOCOL_VERSION = 1
const WEB_HOST_THEME_PROTOCOL_VERSION = 2

const hashWebHostAddons = (addons: WebHostAssetPayload[], allowedUrls: string[], clientCapabilities: string[]): string =>
    createHash('sha256')
        .update(
            JSON.stringify({
                addons: [...addons].sort((left, right) => {
                    const leftKey = JSON.stringify(left)
                    const rightKey = JSON.stringify(right)
                    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
                }),
                allowedUrls: [...allowedUrls].sort(),
                clientCapabilities: [...clientCapabilities].sort(),
            }),
        )
        .digest('hex')

export const createAddonService = ({ state, logger, getIo, getAuthorized, getSelectedAddon }: CreateAddonServiceOptions) => {
    let syncQueue: Promise<unknown> = Promise.resolve()
    const enqueueSync = <T>(task: () => Promise<T>): Promise<T> => {
        const operation = syncQueue.then(task)
        syncQueue = operation.catch(error => {
            logger.http.warn('Addon synchronization failed:', error)
        })
        return operation
    }
    type LocalModuleApproval = { root: string; fingerprint: string }
    const localApprovals = (): LocalModuleApproval[] => {
        const approvals: unknown = state.get('localAddonModuleApprovals')
        return Array.isArray(approvals) ? approvals.filter(item => typeof item?.root === 'string' && typeof item.fingerprint === 'string') : []
    }
    const localFingerprint = (id: string, code: string, local: NonNullable<ReturnType<typeof readLocalModules>>) =>
        sha256(JSON.stringify([id, code, local.securityManifest, local.localModules]))
    const lastAddonSettings = new Map<string, string>()
    const pendingDataSyncTimers = new Map<string, ReturnType<typeof setTimeout>>()

    const readStoredAddonScripts = (): string[] => {
        const scripts = state.get('addons.scripts')
        if (typeof scripts === 'string') {
            return scripts
                .split(',')
                .map((script: string) => script.trim())
                .filter(Boolean)
        }

        return Array.isArray(scripts) ? scripts.map(script => String(script || '').trim()).filter(Boolean) : []
    }

    const getSelectedThemeDirectory = (): string => {
        const stateTheme = state.get('addons.theme')
        const selectedTheme =
            typeof stateTheme === 'string' && stateTheme.trim()
                ? stateTheme.trim()
                : typeof getSelectedAddon() === 'string' && getSelectedAddon().trim()
                  ? getSelectedAddon().trim()
                  : 'Default'

        return resolveAddonDirectory(selectedTheme) || 'Default'
    }

    const getSelectedScriptDirectories = (): string[] =>
        Array.from(
            new Set(
                readStoredAddonScripts()
                    .map(script => resolveAddonDirectory(script))
                    .filter(Boolean),
            ),
        )

    const selectedStateKey = () => JSON.stringify([getSelectedThemeDirectory(), getSelectedScriptDirectories()])

    const getMusicRecipients = (targetSocket?: Socket): Socket[] => {
        const io = getIo()
        if (!io) return []

        const sockets = targetSocket ? [targetSocket] : Array.from(io.sockets.sockets.values())
        return sockets.filter(sock => {
            const client = sock as any
            return client.clientType === 'yaMusic' && getAuthorized() && client.hasPong
        })
    }

    const getSelectedAddonIdentity = (addonId: string) => {
        const matches = getSelectedScriptDirectories()
            .map(resolveAddonIdentity)
            .filter(identity => identity?.id === addonId)
        return matches.length === 1 ? matches[0] : null
    }

    const getAllAllowedUrls = (): string[] => {
        const addonsFolder = getAddonsRoot()
        const urls = new Set<string>()

        let folders: string[] = []
        try {
            folders = fs.readdirSync(addonsFolder).filter(isAddonInventoryEntry)
        } catch {
            return []
        }

        const themeFolder = getSelectedThemeDirectory()

        const themeMetaPath = path.join(addonsFolder, themeFolder, 'metadata.json')
        if (fs.existsSync(themeMetaPath)) {
            try {
                const meta = JSON.parse(fs.readFileSync(themeMetaPath, 'utf8'))
                if (Array.isArray((meta as any).allowedUrls)) {
                    ;(meta as any).allowedUrls.forEach((u: unknown) => {
                        if (typeof u === 'string' && u.trim()) {
                            urls.add(u.trim())
                        }
                    })
                }
            } catch {}
        }

        const scripts = getSelectedScriptDirectories()

        for (const folder of folders) {
            if (!scripts.includes(folder)) continue
            const metaPath = path.join(addonsFolder, folder, 'metadata.json')
            if (!fs.existsSync(metaPath)) continue
            try {
                const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
                if (Array.isArray((meta as any).allowedUrls)) {
                    ;(meta as any).allowedUrls.forEach((u: unknown) => {
                        if (typeof u === 'string' && u.trim()) {
                            urls.add(u.trim())
                        }
                    })
                }
            } catch {}
        }

        return Array.from(urls)
    }

    const getEnabledAddonNames = (): string[] => {
        const enabled = new Set<string>()

        enabled.add(getSelectedThemeDirectory())
        getSelectedScriptDirectories().forEach(scriptName => enabled.add(scriptName))

        return Array.from(enabled)
    }

    const readThemePayload = async (useDefault = false): Promise<ThemePayload | null> => {
        const themesPath = getAddonsRoot()
        const themeFolder = useDefault ? 'Default' : getSelectedThemeDirectory()
        const themePath = path.join(themesPath, themeFolder)
        const metadataPath = path.join(themePath, 'metadata.json')
        if (!fs.existsSync(metadataPath)) return null

        try {
            const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
            if ((!metadata.type || (metadata.type !== 'theme' && metadata.type !== 'script')) && metadata.name !== 'Default') {
                return null
            }

            const cssPath = path.join(themePath, metadata.css || '')
            const scriptPath = metadata.script ? path.join(themePath, metadata.script) : null
            const css = metadata.css && fs.existsSync(cssPath) && fs.statSync(cssPath).isFile() ? fs.readFileSync(cssPath, 'utf8') : ''
            const script =
                scriptPath && fs.existsSync(scriptPath) && fs.statSync(scriptPath).isFile()
                    ? await sanitizeLegacyScript(fs.readFileSync(scriptPath, 'utf8'))
                    : ''

            return {
                name: useDefault ? 'Default' : metadata.name || themeFolder,
                directoryName: themeFolder,
                css: css || '{}',
                script,
            }
        } catch {
            return null
        }
    }

    const readExtensionPayloads = async (): Promise<RefreshedAddonPayload[]> => {
        const scripts = getSelectedScriptDirectories()

        const addonsFolder = getAddonsRoot()
        let dirs: string[] = []
        try {
            dirs = fs.readdirSync(addonsFolder).filter(isAddonInventoryEntry)
        } catch {
            return []
        }

        const addons: RefreshedAddonPayload[] = []
        for (const folderName of dirs) {
            const metadataPath = path.join(addonsFolder, folderName, 'metadata.json')
            if (!fs.existsSync(metadataPath)) continue

            try {
                const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
                const metaName = typeof meta.name === 'string' ? meta.name.trim() : ''
                const addonName = metaName || folderName
                if (!scripts.includes(folderName) && !(metaName.length > 0 && scripts.includes(metaName))) continue
                if ((!meta.type || (meta.type !== 'theme' && meta.type !== 'script')) && folderName !== 'Default') continue

                let css: string | null = null
                if (meta.css) {
                    const cssFile = path.join(addonsFolder, folderName, meta.css)
                    if (fs.existsSync(cssFile)) css = fs.readFileSync(cssFile, 'utf8')
                }

                let script: string | null = null
                if (meta.script) {
                    const scriptFile = path.join(addonsFolder, folderName, meta.script)
                    if (fs.existsSync(scriptFile)) script = await sanitizeLegacyScript(fs.readFileSync(scriptFile, 'utf8'))
                }

                addons.push({
                    addon: folderName,
                    name: addonName,
                    directoryName: folderName,
                    id: typeof meta.id === 'string' ? meta.id : undefined,
                    css,
                    script,
                })
            } catch {
                continue
            }
        }
        return addons
    }

    const readWebHostAddonPayloads = async (requestedId?: string): Promise<WebHostAddonPayload[]> => {
        const scripts = getSelectedScriptDirectories()
        const addonsFolder = getAddonsRoot()
        let dirs: string[] = []
        try {
            dirs = fs.readdirSync(addonsFolder).filter(isAddonInventoryEntry)
        } catch {
            return []
        }

        const approvals = new Map(localApprovals().map(({ root, fingerprint }) => [root, fingerprint]))
        const addons: Promise<WebHostAddonPayload>[] = []
        for (const folderName of dirs) {
            const metadataPath = path.join(addonsFolder, folderName, 'metadata.json')
            if (!fs.existsSync(metadataPath)) continue

            try {
                const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
                if (meta.type !== 'web-addon') continue
                const storedId = typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : folderName
                if (requestedId !== undefined && storedId !== requestedId) continue
                const addonRoot = path.join(addonsFolder, folderName)
                if (meta.requirements !== undefined) {
                    const requirements = meta.requirements
                    if (
                        !requirements ||
                        typeof requirements !== 'object' ||
                        Array.isArray(requirements) ||
                        !Number.isSafeInteger(requirements.minHostApi ?? 1) ||
                        (requirements.minHostApi ?? 1) < 1 ||
                        (requirements.capabilities !== undefined &&
                            (!Array.isArray(requirements.capabilities) ||
                                requirements.capabilities.length > 64 ||
                                requirements.capabilities.some(
                                    (value: unknown) => typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value),
                                )))
                    )
                        throw new Error('Invalid WebHost requirements')
                }

                const metaName = typeof meta.name === 'string' ? meta.name.trim() : ''
                const addonName = metaName || folderName
                if (!scripts.includes(folderName) && !(metaName.length > 0 && scripts.includes(metaName))) continue

                const cssFile = typeof meta.css === 'string' ? resolveExistingFileInsideBase(addonRoot, meta.css) : null
                const scriptFile = typeof meta.script === 'string' ? resolveExistingFileInsideBase(addonRoot, meta.script) : null
                const css = cssFile && fs.existsSync(cssFile) && fs.statSync(cssFile).isFile() ? fs.readFileSync(cssFile, 'utf8') : ''
                const rawCode = scriptFile && fs.existsSync(scriptFile) && fs.statSync(scriptFile).isFile() ? fs.readFileSync(scriptFile, 'utf8') : ''
                const validation = await validateWebHostAddonRuntime(rawCode)
                if (!validation.ok) {
                    logger.http.warn(`[PulseSync Addons] Blocked isolated addon ${storedId}: ${validation.category}: ${validation.reason}`)
                    continue
                }
                const approvedFingerprint = meta.installSource !== 'store' ? approvals.get(addonRoot) : undefined
                let local: ReturnType<typeof readLocalModules>
                if (approvedFingerprint) {
                    try {
                        const candidate = readLocalModules(addonRoot, meta.allowedUrls)
                        if (candidate && localFingerprint(storedId, validation.code, candidate) === approvedFingerprint) local = candidate
                    } catch (error) {
                        logger.http.warn(`[PulseSync Addons] Local modules unavailable for ${storedId}`, error)
                    }
                }

                const payload: WebHostAddonPayload = {
                    type: 'web-addon',
                    id: storedId,
                    name: addonName,
                    directoryName: folderName,
                    version: typeof meta.version === 'string' ? meta.version : undefined,
                    css,
                    code: validation.code,
                    allowedUrls: Array.isArray(meta.allowedUrls)
                        ? meta.allowedUrls.filter((value: unknown): value is string => typeof value === 'string')
                        : [],
                    ...(meta.requirements ? { requirements: meta.requirements } : {}),
                    ...(meta.cssScope === 'addon' || meta.cssScope === 'global' ? { cssScope: meta.cssScope } : {}),
                    ...(local
                        ? { securityManifest: local.securityManifest, localModules: local.localModules, catalogAddonId: storedId }
                        : meta.modules
                          ? {
                                securityManifest: createModuleManifest(meta.modules, meta.allowedUrls),
                                catalogAddonId: typeof meta.storeAddonId === 'string' ? meta.storeAddonId : storedId,
                            }
                          : {}),
                }
                addons.push(
                    requestedId === undefined
                        ? recoverWebHostStoreAddonIdentity(addonRoot, meta).then(id => ({ ...payload, id: id || storedId }))
                        : Promise.resolve(payload),
                )
            } catch (error) {
                logger.http.warn(
                    `[PulseSync Addons] Failed to read isolated addon ${folderName}: ${error instanceof Error ? error.message : String(error)}`,
                )
                continue
            }
        }
        return Promise.all(addons)
    }

    const readWebHostThemePayload = (): WebHostThemePayload | null => {
        const directoryName = getSelectedThemeDirectory()
        if (directoryName.toLowerCase() === 'default') return null

        const themeRoot = path.join(getAddonsRoot(), directoryName)
        const metadataPath = path.join(themeRoot, 'metadata.json')
        if (!fs.existsSync(metadataPath)) return null

        try {
            const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
            if (metadata.type !== 'theme') return null

            const cssFile = typeof metadata.css === 'string' ? resolveExistingFileInsideBase(themeRoot, metadata.css) : null
            if (!cssFile || !fs.existsSync(cssFile) || !fs.statSync(cssFile).isFile()) return null

            const css = fs.readFileSync(cssFile, 'utf8')
            if (!css.trim() || css.trim() === '{}') return null

            const declaredScript = typeof metadata.script === 'string' && metadata.script.trim() ? metadata.script : null
            const scriptFile = declaredScript ? resolveExistingFileInsideBase(themeRoot, declaredScript) : null
            if (declaredScript && (!scriptFile || !fs.existsSync(scriptFile) || !fs.statSync(scriptFile).isFile())) return null
            const script = scriptFile && fs.existsSync(scriptFile) && fs.statSync(scriptFile).isFile() ? fs.readFileSync(scriptFile, 'utf8') : ''
            if (script.trim()) return null

            const id = typeof metadata.id === 'string' && metadata.id.trim() ? metadata.id.trim() : directoryName
            const name = typeof metadata.name === 'string' && metadata.name.trim() ? metadata.name.trim() : directoryName
            return {
                type: 'theme',
                id,
                name,
                directoryName,
                version: typeof metadata.version === 'string' ? metadata.version : undefined,
                css,
            }
        } catch (error) {
            logger.http.warn(
                `[PulseSync Addons] Failed to read CSS-only theme ${directoryName}: ${error instanceof Error ? error.message : String(error)}`,
            )
            return null
        }
    }

    const createWebHostSnapshotReader = (allowedUrls: string[]) => {
        let addonPayloads: Promise<WebHostAddonPayload[]> | undefined
        const snapshots = new Map<number, { snapshot: WebHostAddonsSnapshot; handlesTheme: boolean }>()
        return async (protocolVersion: number) => {
            const version = Math.min(WEB_HOST_THEME_PROTOCOL_VERSION, Math.max(0, protocolVersion))
            const cached = snapshots.get(version)
            if (cached) return cached
            const addons: WebHostAssetPayload[] =
                version >= WEB_HOST_ADDON_PROTOCOL_VERSION ? [...(await (addonPayloads ??= readWebHostAddonPayloads()))] : []
            const clientCapabilities = ['typed-settings-v1', 'net-per-addon-v1']
            let handlesTheme = false
            if (version >= WEB_HOST_THEME_PROTOCOL_VERSION) {
                const selectedThemeDirectory = getSelectedThemeDirectory()
                const theme = readWebHostThemePayload()
                handlesTheme = selectedThemeDirectory.toLowerCase() === 'default' || theme !== null
                if (theme) addons.unshift(theme)
            }
            const result = {
                snapshot: { hash: hashWebHostAddons(addons, allowedUrls, clientCapabilities), addons, allowedUrls, clientCapabilities },
                handlesTheme,
            }
            snapshots.set(version, result)
            return result
        }
    }

    const readAddonStateSnapshot = async (): Promise<AddonStateSnapshot> => ({
        theme: (await readThemePayload()) || (await readThemePayload(true)),
        extensions: await readExtensionPayloads(),
    })

    const emitAddonStateSnapshot = (
        socket: Socket,
        snapshot: AddonStateSnapshot,
        allowedUrls: string[],
        defaultTheme: ThemePayload | null = null,
        includeTheme = true,
    ): void => {
        const legacyTheme = includeTheme ? snapshot.theme : defaultTheme
        if (legacyTheme) socket.emit('THEME', { theme: legacyTheme })
        socket.emit(MainEvents.REFRESH_EXTENSIONS, { addons: snapshot.extensions })
        socket.emit('ALLOWED_URLS', { allowedUrls })
    }

    const emitWebHostAddonsSnapshot = (socket: Socket, snapshot: WebHostAddonsSnapshot, settings = readAllAddonSettings()): void => {
        socket.emit('ADDON_SETTINGS_SNAPSHOT', { settings })
        socket.emit(MainEvents.WEBHOST_ADDONS_SNAPSHOT, snapshot)
    }

    const getWebHostAddonProtocolVersion = (socket: Socket, protocolVersion?: number): number =>
        Number(protocolVersion ?? (socket as any).webHostAddonProtocolVersion) || 0

    const supportsWebHostAddons = (socket: Socket, protocolVersion?: number): boolean =>
        getWebHostAddonProtocolVersion(socket, protocolVersion) >= WEB_HOST_ADDON_PROTOCOL_VERSION

    const readThemeForSelection = async (): Promise<ThemePayload | null> => {
        const themesPath = getAddonsRoot()
        const selected = getSelectedThemeDirectory()
        const themePath = path.join(themesPath, selected)
        const metadataPath = path.join(themePath, 'metadata.json')
        if (!fs.existsSync(metadataPath)) return null

        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
        const cssPath = path.join(themePath, metadata.css || '')
        const jsPath = metadata.script ? path.join(themePath, metadata.script) : null
        const css = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf8') : ''
        let js = jsPath && fs.existsSync(jsPath) ? fs.readFileSync(jsPath, 'utf8') : ''
        js = await sanitizeLegacyScript(js)

        const themeData = { name: metadata.name || selected, css: css || '{}', script: js || '' }
        if ((!metadata.type || (metadata.type !== 'theme' && metadata.type !== 'script')) && metadata.name !== 'Default') {
            return null
        }
        return themeData
    }

    const sendAddonAssets = async ({
        theme,
        extensions = false,
        withJs = true,
        useDefault = false,
    }: {
        theme?: 'files' | 'selection'
        extensions?: boolean
        withJs?: boolean
        useDefault?: boolean
    }): Promise<number> => {
        const selection = selectedStateKey()
        const sockets = getMusicRecipients()
        const forceSettings = theme === 'selection' && extensions
        if (!sockets.length) {
            if (forceSettings) readAllAddonSettings(true)
            return 0
        }
        const themeData = theme === 'selection' ? await readThemeForSelection() : theme === 'files' ? await readThemePayload(useDefault) : null
        if (!themeData && !extensions) return 0
        const defaultTheme = themeData ? await readThemePayload(true) : null
        const found = extensions ? await readExtensionPayloads() : undefined
        const allowedUrls = getAllAllowedUrls()
        const readWebHostAddonsSnapshot = createWebHostSnapshotReader(allowedUrls)
        const minVersion = extensions ? WEB_HOST_ADDON_PROTOCOL_VERSION : WEB_HOST_THEME_PROTOCOL_VERSION
        let settings: ReturnType<typeof readAllAddonSettings> | undefined
        let recipients = 0
        const sendWebHost = (socket: Socket, snapshot: WebHostAddonsSnapshot) => {
            settings ??= readAllAddonSettings(forceSettings)
            emitWebHostAddonsSnapshot(socket, snapshot, settings)
            recipients++
        }

        for (const sock of sockets) {
            const version = getWebHostAddonProtocolVersion(sock)
            const webHost = version >= minVersion ? await readWebHostAddonsSnapshot(version) : undefined
            if (selectedStateKey() !== selection) return recipients
            if (!getMusicRecipients(sock).length || !sock.connected) continue
            const webHostWithTheme = themeData && version >= WEB_HOST_THEME_PROTOCOL_VERSION && webHost && (!useDefault || !webHost.handlesTheme)
            if (themeData) {
                if (!useDefault && webHost?.handlesTheme) {
                    if (defaultTheme) sock.emit('THEME', { theme: defaultTheme })
                } else if (theme === 'selection') {
                    sock.emit('THEME', { theme: themeData, allowedUrls })
                } else if (withJs) {
                    sock.emit('THEME', { theme: themeData })
                } else {
                    sock.emit('UPDATE_CSS', { theme: { css: themeData.css, name: themeData.name } })
                }
                if (webHostWithTheme) sendWebHost(sock, webHost.snapshot)
                sock.emit('ALLOWED_URLS', { allowedUrls })
            }
            if (found) {
                sock.emit(MainEvents.REFRESH_EXTENSIONS, { addons: found })
                if (webHost && !webHostWithTheme) sendWebHost(sock, webHost.snapshot)
                if (!themeData) sock.emit('ALLOWED_URLS', { allowedUrls })
                if (forceSettings && !webHost) {
                    settings ??= readAllAddonSettings(true)
                    sock.emit('ADDON_SETTINGS_SNAPSHOT', { settings })
                }
            }
        }

        return recipients
    }

    const sendExtensions = () => sendAddonAssets({ extensions: true })

    const reloadDevelopmentAddon = async (directoryName: string): Promise<{ enabled: true; recipients: number }> => {
        if (!directoryName || directoryName === '.' || directoryName === '..' || path.basename(directoryName) !== directoryName) {
            throw new Error('Development addon directory is invalid')
        }

        const addonDirectory = resolveAddonDirectory(directoryName)
        if (!addonDirectory || addonDirectory !== directoryName) throw new Error('Development addon directory was not found')

        const metadataPath = path.join(getAddonsRoot(), addonDirectory, 'metadata.json')
        if (!fs.existsSync(metadataPath)) throw new Error('Development addon metadata was not found')

        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as {
            id?: unknown
            installSource?: unknown
            script?: unknown
            type?: unknown
            allowedUrls?: unknown
        }
        if (metadata.type !== 'web-addon') throw new Error('Development reload only supports web-addon packages')
        if (metadata.installSource === 'store') throw new Error('Development reload refuses store-managed addons')
        const scriptPath = typeof metadata.script === 'string' ? resolveExistingFileInsideBase(path.dirname(metadataPath), metadata.script) : null
        if (!scriptPath) {
            throw new Error('Development addon script is missing or invalid')
        }
        const addonId = typeof metadata.id === 'string' && metadata.id.trim() ? metadata.id.trim() : addonDirectory
        const validation = await validateWebHostAddonRuntime(await fs.promises.readFile(scriptPath, 'utf8'))
        if (!validation.ok) {
            throw new Error(`Blocked isolated addon ${addonId}: ${validation.category}: ${validation.reason}`)
        }

        const storedScripts = readStoredAddonScripts()
        const root = path.dirname(metadataPath)
        const local = readLocalModules(root, metadata.allowedUrls)
        const approvals = localApprovals().filter(approval => approval.root !== root)
        if (local) approvals.unshift({ root, fingerprint: localFingerprint(addonId, validation.code, local) })
        state.set('localAddonModuleApprovals', approvals.slice(0, 256))
        const alreadyEnabled = storedScripts.some(script => resolveAddonDirectory(script) === addonDirectory)
        if (!alreadyEnabled) {
            state.set('addons.scripts', [...storedScripts, addonDirectory])
        }

        return { enabled: true, recipients: await enqueueSync(sendExtensions) }
    }

    const sendAddonSettings = ({ addonName, targetSocket, force = false }: { addonName: string; targetSocket?: Socket; force?: boolean }): void => {
        if (!addonName) return
        const identity = resolveAddonIdentity(addonName)
        if (!identity) return
        const addonDirectory = identity.directoryName
        if (!getEnabledAddonNames().includes(addonDirectory)) {
            return
        }

        const settings = readAddonSettings(addonDirectory)
        const serialized = JSON.stringify(settings)
        const { name: addonDisplayName, id: addonId } = identity
        const addonKeys = Array.from(new Set([addonDisplayName, addonId]))
        if (!force && addonKeys.every(addonKey => lastAddonSettings.get(addonKey) === serialized)) {
            return
        }

        addonKeys.forEach(addonKey => lastAddonSettings.set(addonKey, serialized))

        for (const sock of getMusicRecipients(targetSocket)) {
            addonKeys.forEach(addonKey => {
                sock.emit('ADDON_SETTINGS_UPDATE', {
                    addon: addonKey,
                    settings,
                })
            })
        }
    }

    const readAllAddonSettings = (force = false) => {
        const snapshot = getEnabledAddonNames().reduce(
            (acc, addonName) => {
                const identity = resolveAddonIdentity(addonName)
                if (!identity) return acc
                const addonDirectory = identity.directoryName
                const { name: addonDisplayName, id: addonId } = identity
                const settings = readAddonSettings(addonDirectory)
                acc[addonDisplayName] = settings
                acc[addonId] = settings
                return acc
            },
            {} as Record<string, ReturnType<typeof readAddonSettings>>,
        )
        if (force) {
            lastAddonSettings.clear()
        }
        Object.entries(snapshot).forEach(([addonName, settings]) => {
            lastAddonSettings.set(addonName, JSON.stringify(settings))
        })

        return snapshot
    }

    const sendAllAddonSettings = ({ targetSocket, force = false }: { targetSocket?: Socket; force?: boolean } = {}): void => {
        const settings = readAllAddonSettings(force)
        for (const sock of getMusicRecipients(targetSocket)) sock.emit('ADDON_SETTINGS_SNAPSHOT', { settings })
    }

    const sendDataToMusic = async ({
        targetSocket,
        currentAddonStateHashVersion,
        currentAddonStateHash,
        webHostAddonProtocolVersion,
    }: DataToMusicOptions = {}) => {
        const io = getIo()
        if (!io) return
        const selection = selectedStateKey()
        const recipients = getMusicRecipients(targetSocket)
        if (!recipients.length) return

        const syncKey = targetSocket?.id || '__all__'
        const snapshot = await readAddonStateSnapshot()
        const defaultTheme = await readThemePayload(true)
        const desiredAddonStateHash = hashAddonState(snapshot)
        const stateMatches =
            currentAddonStateHashVersion === 1 &&
            typeof currentAddonStateHash === 'string' &&
            currentAddonStateHash.length > 0 &&
            currentAddonStateHash === desiredAddonStateHash

        const allowedUrls = getAllAllowedUrls()
        const readWebHostAddonsSnapshot = createWebHostSnapshotReader(allowedUrls)
        for (const socket of recipients) {
            const protocolVersion = getWebHostAddonProtocolVersion(socket, webHostAddonProtocolVersion)
            const webHost = await readWebHostAddonsSnapshot(protocolVersion)
            if (selectedStateKey() !== selection) return
            if (!getMusicRecipients(socket).length || !socket.connected) continue
            if (!stateMatches) emitAddonStateSnapshot(socket, snapshot, allowedUrls, defaultTheme, !webHost.handlesTheme)
            else socket.emit('ALLOWED_URLS', { allowedUrls })
            if (supportsWebHostAddons(socket, protocolVersion)) emitWebHostAddonsSnapshot(socket, webHost.snapshot)
        }
        logger.http.log(
            stateMatches
                ? `Addon state unchanged for ${recipients.length} music client(s)`
                : `Current addon state sent to ${recipients.length} music client(s)`,
        )

        const existingTimer = pendingDataSyncTimers.get(syncKey)
        if (existingTimer) {
            clearTimeout(existingTimer)
        }

        const timer = setTimeout(() => {
            pendingDataSyncTimers.delete(syncKey)
            sendAllAddonSettings({ targetSocket, force: true })
        }, 1000)
        pendingDataSyncTimers.set(syncKey, timer)
    }

    const getCurrentTrack = () => {
        const io = getIo()
        if (!io) return 0

        let recipients = 0
        io.sockets.sockets.forEach(sock => {
            const socket = sock as any
            if (socket.clientType === 'yaMusic' && getAuthorized() && socket.hasPong) {
                sock.emit(MainEvents.GET_TRACK_INFO)
                recipients += 1
            }
        })
        return recipients
    }

    const sendPremiumUserToClients = (args: any) => {
        const io = getIo()
        if (!io) return

        io.sockets.sockets.forEach(client => {
            const socket = client as any
            if (socket.clientType === 'yaMusic' && getAuthorized() && socket.hasPong && socket.userValidationProtocolVersion !== 1) {
                logger.http.log('Emitting PREMIUM_CHECK_TOKEN')
                client.emit(RendererEvents.PREMIUM_CHECK_TOKEN, {
                    ok: true,
                    token: args.token,
                    expiresAt: args.expiresAt,
                })
            }
        })
    }

    return {
        readModuleAddon: async (id: string) => {
            const matches = await readWebHostAddonPayloads(id)
            const addon = matches.length === 1 ? matches[0] : undefined
            return addon?.securityManifest && addon.catalogAddonId
                ? {
                      id: addon.id,
                      code: addon.code,
                      catalogAddonId: addon.catalogAddonId,
                      securityManifest: addon.securityManifest,
                      localModules: addon.localModules,
                  }
                : undefined
        },
        readLocalModuleBytes: async (id: string, alias: string, expectedHash: string) => {
            const matches = await readWebHostAddonPayloads(id)
            const addon = matches.length === 1 ? matches[0] : undefined
            if (!addon?.localModules?.[alias] || addon.localModules[alias].sha256 !== expectedHash) return throwModuleError('aborted')
            const local = readLocalModules(path.join(getAddonsRoot(), addon.directoryName), addon.securityManifest?.allowedUrls)
            const file = local?.files[alias]
            if (!file || local.localModules[alias].sha256 !== expectedHash) return throwModuleError('aborted')
            const bytes = fs.readFileSync(file)
            if (sha256(bytes) !== expectedHash) return throwModuleError('aborted')
            return bytes.toString('base64')
        },
        setAddon: async (_theme: string) => {
            await enqueueSync(() => sendAddonAssets({ theme: 'selection' }))
        },
        sendAddon: async (withJs: boolean, themeDef?: boolean) => {
            await enqueueSync(() => sendAddonAssets({ theme: 'files', withJs, useDefault: themeDef }))
        },
        refreshAddons: (theme: 'files' | 'selection') => enqueueSync(() => sendAddonAssets({ theme, extensions: true })),
        sendExtensions: () => enqueueSync(sendExtensions),
        reloadDevelopmentAddon,
        setAddonSetting: (addonId: string, key: unknown, value: unknown) => {
            const identity = getSelectedAddonIdentity(addonId)
            if (!identity || !writeAddonSetting(identity.directoryName, key, value)) return false
            sendAddonSettings({ addonName: identity.directoryName })
            return true
        },
        getAddonSettingsSecret: async (addonId: unknown, key: unknown): Promise<string | null> => {
            if (typeof addonId !== 'string') throw new TypeError('Invalid addon')
            const identity = getSelectedAddonIdentity(addonId)
            if (!identity || !isDeclaredAddonSecret(identity.directoryName, key)) throw new Error('Unknown addon secret')

            const value = await readAddonSecret(identity.directoryName, addonId, key)
            if (getSelectedAddonIdentity(addonId)?.directoryName !== identity.directoryName) throw new Error('Addon secret access ended')

            return value
        },
        setAddonSettingsSecret: async (addonId: unknown, key: unknown, value: unknown): Promise<boolean> => {
            if (typeof addonId !== 'string' || (value !== null && (typeof value !== 'string' || !value || value.length > 8192))) {
                return false
            }
            const matches = listAddonMetadata().filter(addon => (addon.id || addon.directoryName) === addonId)
            if (matches.length !== 1 || !isDeclaredAddonSecret(matches[0].directoryName, key)) return false

            try {
                await writeAddonSecret(matches[0].directoryName, addonId, key, value)
                return true
            } catch {
                return false
            }
        },
        runAddonSettingsAction: async (addonId: unknown, actionId: unknown): Promise<boolean> => {
            if (typeof addonId !== 'string' || !isAddonSettingsActionId(actionId)) return false
            const identity = getSelectedAddonIdentity(addonId)
            if (!identity) return false

            const schema = readWebHostAddonSettingsSchema(identity.directoryName)
            const declaredActions = schema?.sections?.flatMap(section => readAddonSettingsActions(section?.actions)) ?? []
            if (declaredActions.filter(action => action.id === actionId).length !== 1) return false

            const socket = getMusicRecipients().find(
                recipient => recipient.connected && recipient.data.modIntegrityVerified === true && recipient.data.addonSettingsActionsVersion === 1,
            )
            if (!socket) return false
            try {
                const result = await socket.timeout(20_000).emitWithAck('ADDON_SETTINGS_ACTION', { addonId, actionId })
                return result === true
            } catch {
                return false
            }
        },
        sendAddonSettings,
        sendAllAddonSettings,
        sendDataToMusic: (options?: DataToMusicOptions) => enqueueSync(() => sendDataToMusic(options)),
        getCurrentTrack,
        sendPremiumUserToClients,
    }
}
