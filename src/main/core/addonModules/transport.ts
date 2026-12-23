import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { app } from 'electron'

import { assertModuleOperation, bindInstalledAddon, requestModuleRuntime } from './api'
import { sha256, throwModuleError } from './protocol'

import type { ModuleOperation } from './api'
import type { Descriptor, ModuleAddon, Resolution } from './protocol'
import type { Socket } from 'socket.io'

type ModuleActivation = {
    addon: ModuleAddon
    fingerprint: string
    sessionId: string
    resolution: Resolution
}

let transportCapability: string | undefined
function getTransportCapability(): string {
    if (!transportCapability) {
        const token = randomBytes(32).toString('hex')
        mkdirSync(app.getPath('userData'), { recursive: true })
        writeFileSync(path.join(app.getPath('userData'), 'addon-module-transport.key'), token, { mode: 0o600 })
        transportCapability = token
    }
    return transportCapability
}

export function registerAddonModuleTransport(
    socket: Socket,
    getAuthToken: () => Promise<string>,
    isCurrentAuthToken: (token: string) => boolean,
    getSessionId: () => string,
    readAddon: (id: string) => Promise<ModuleAddon | undefined>,
    readLocalModuleBytes: (id: string, alias: string, hash: string) => Promise<string>,
) {
    const capability = getTransportCapability()
    const activations = new Map<string, ModuleActivation>()
    const resolving = new Map<string, ModuleOperation>()
    const pending = new Map<string, Set<AbortController>>()
    let inFlight = 0
    const getAddonFingerprint = (addon: ModuleAddon) =>
        sha256(JSON.stringify([addon.id, addon.catalogAddonId, sha256(addon.code), addon.securityManifest]))
    const assertAddonCurrent = async (authToken: string, addon: ModuleAddon, fingerprint: string, operation: ModuleOperation) => {
        const current = await readAddon(addon.id)
        assertModuleOperation(operation)
        if (!socket.connected || !isCurrentAuthToken(authToken) || !current || getAddonFingerprint(current) !== fingerprint)
            throwModuleError('aborted')
    }
    const cancelActivation = (activationId: string) => {
        for (const controller of pending.get(activationId) ?? []) controller.abort()
        activations.delete(activationId)
    }
    let checkingStatus = false
    const statusTimer = setInterval(async () => {
        if (checkingStatus || !socket.connected || !activations.size) return
        const authToken = await getAuthToken()
        if (!authToken) return
        const activationIds = [...activations.keys()]
        checkingStatus = true
        try {
            const status = await requestModuleRuntime<{ invalidatedActivationIds: string[] }>('status', { activationIds }, authToken)
            if (!socket.connected || !isCurrentAuthToken(authToken)) return
            for (const activationId of status.invalidatedActivationIds) {
                if (!activationIds.includes(activationId) || !activations.has(activationId)) continue
                cancelActivation(activationId)
                socket.emit('ADDON_MODULE_REVOKED', { activationId })
                void requestModuleRuntime('dispose', { activationId }, authToken).catch(() => {})
            }
        } catch {
            // Offline status checks do not claim that a running module has been revoked.
        } finally {
            checkingStatus = false
        }
    }, 30000)
    statusTimer.unref()

    socket.on('ADDON_MODULE_REQUEST', async (request: unknown, ack?: (response: unknown) => void) => {
        if (typeof ack !== 'function') return
        const packet = request as {
            operation?: unknown
            addonId?: unknown
            activationId?: unknown
            alias?: unknown
            transportToken?: unknown
            sha256?: unknown
            versionId?: unknown
            modManaged?: unknown
            modManagedSessionKey?: unknown
            deadline?: unknown
        }
        if (
            typeof packet?.transportToken !== 'string' ||
            !/^[a-f0-9]{64}$/.test(packet.transportToken) ||
            !timingSafeEqual(Buffer.from(packet.transportToken, 'hex'), Buffer.from(capability, 'hex')) ||
            socket.handshake.headers.origin !== undefined ||
            (socket as Socket & { clientType?: string }).clientType !== 'yaMusic' ||
            (inFlight >= 8 && packet.operation !== 'dispose') ||
            !packet ||
            typeof packet.activationId !== 'string' ||
            !/^[a-f0-9-]{36}$/i.test(packet.activationId)
        ) {
            ack({ ok: false, error: 'access-denied' })
            return
        }
        inFlight++
        const authToken = await getAuthToken()
        if (!authToken || !socket.connected) {
            inFlight--
            ack({ ok: false, error: 'access-denied' })
            return
        }
        const sessionId = getSessionId()
        const sessionKey = sessionId ? sha256(sessionId) : undefined
        let resolvingAddon: string | undefined
        let operation: ModuleOperation | undefined
        let controller: AbortController | undefined
        let timer: ReturnType<typeof setTimeout> | undefined
        const activationId = packet.activationId
        const modManagedLoad = packet.operation === 'load' && packet.modManaged === true
        const cleanup = () => {
            cancelActivation(activationId)
            if (!modManagedLoad) void requestModuleRuntime('dispose', { activationId }, authToken).catch(() => {})
        }
        try {
            if (
                packet.deadline !== undefined &&
                (typeof packet.deadline !== 'number' || !Number.isSafeInteger(packet.deadline) || packet.deadline <= 0)
            )
                throwModuleError('access-denied')
            const deadline = Math.min((packet.deadline as number | undefined) ?? Date.now() + 20000, Date.now() + 20000)
            if (deadline <= Date.now()) throwModuleError('aborted')
            if (!['resolve', 'load', 'load-local', 'dispose'].includes(String(packet.operation))) throwModuleError('access-denied')
            if (packet.operation === 'dispose') {
                cleanup()
                ack({ ok: true, value: null })
                return
            }
            controller = new AbortController()
            operation = { deadline, signal: controller.signal }
            const requests = pending.get(activationId) ?? new Set<AbortController>()
            requests.add(controller)
            pending.set(activationId, requests)
            timer = setTimeout(cleanup, Math.max(1, deadline - Date.now()))
            if (packet.operation === 'load-local') {
                if (typeof packet.addonId !== 'string' || typeof packet.alias !== 'string' || typeof packet.sha256 !== 'string') throwModuleError()
                const bytes = await readLocalModuleBytes(packet.addonId, packet.alias, packet.sha256)
                assertModuleOperation(operation)
                if (!socket.connected || !isCurrentAuthToken(authToken)) throwModuleError('aborted')
                ack({ ok: true, value: { bytes } })
                return
            }
            if (packet.operation === 'resolve') {
                if (typeof packet.addonId !== 'string') throwModuleError()
                const previous = resolving.get(packet.addonId)
                if (previous && !previous.signal.aborted) throwModuleError('unavailable')
                if (activations.has(activationId) || requests.size > 1) throwModuleError('access-denied')
                resolvingAddon = packet.addonId
                resolving.set(resolvingAddon, operation)
                const addon = await readAddon(packet.addonId)
                assertModuleOperation(operation)
                if (!addon) throwModuleError()
                const fingerprint = getAddonFingerprint(addon)
                const { releaseBinding } = await bindInstalledAddon(addon, authToken, operation)
                assertModuleOperation(operation)
                await assertAddonCurrent(authToken, addon, fingerprint, operation)
                for (const [id, entry] of activations) {
                    if (entry.addon.id === addon.id) {
                        cancelActivation(id)
                        void requestModuleRuntime('dispose', { activationId: id }, authToken).catch(() => {})
                    }
                }
                if (activations.size >= 32) throwModuleError('reload-required')
                const resolution = await requestModuleRuntime<Resolution>('resolve', { releaseBinding, activationId }, authToken, operation)
                assertModuleOperation(operation)
                await assertAddonCurrent(authToken, addon, fingerprint, operation)
                const modManagedSessionKey = packet.modManaged === true && resolution.supportsModLifecycle === true ? sessionKey : undefined
                if (!modManagedSessionKey) activations.set(activationId, { addon, fingerprint, sessionId, resolution })
                ack({ ok: true, value: { ...resolution, modManagedSessionKey } })
                return
            }
            if (packet.operation !== 'load') throwModuleError('access-denied')
            const active = activations.get(activationId)
            if (active ? active.sessionId !== sessionId : !modManagedLoad || !sessionKey || sessionKey !== packet.modManagedSessionKey)
                throwModuleError('aborted')
            if (typeof packet.alias !== 'string') throwModuleError('undeclared-module')
            const alias = packet.alias
            const descriptor = active?.resolution.descriptors[alias]
            if (active && !Object.hasOwn(active.resolution.descriptors, alias)) throwModuleError('undeclared-module')
            const versionId = descriptor?.versionId ?? packet.versionId
            if (typeof versionId !== 'string') throwModuleError()
            const addon = active?.addon ?? (typeof packet.addonId === 'string' ? await readAddon(packet.addonId) : undefined)
            if (!addon || !Object.hasOwn(addon.securityManifest.modules, alias)) throwModuleError('undeclared-module')
            const fingerprint = active?.fingerprint ?? getAddonFingerprint(addon)
            await assertAddonCurrent(authToken, addon, fingerprint, operation)
            const { releaseBinding } = await bindInstalledAddon(addon, authToken, operation)
            assertModuleOperation(operation)
            await assertAddonCurrent(authToken, addon, fingerprint, operation)
            const permission = await requestModuleRuntime<{ approval: string; descriptor: Descriptor }>(
                'approval',
                {
                    releaseBinding,
                    activationId: packet.activationId,
                    alias,
                    versionId,
                },
                authToken,
                operation,
            )
            assertModuleOperation(operation)
            await assertAddonCurrent(authToken, addon, fingerprint, operation)
            if (permission.descriptor.sha256 !== (descriptor?.sha256 ?? packet.sha256) || permission.descriptor.versionId !== versionId)
                throwModuleError('integrity-mismatch')
            if (active && activations.get(activationId) !== active) throwModuleError('aborted')
            ack({ ok: true, value: { approval: permission.approval } })
        } catch (error) {
            if (resolvingAddon || operation?.signal.aborted || (operation && Date.now() >= operation.deadline)) cleanup()
            const message = error instanceof Error ? error.message : ''
            ack({ ok: false, error: message.startsWith('PulseSync modules: ') ? message.slice(19) : 'unavailable' })
        } finally {
            if (timer) clearTimeout(timer)
            if (controller) {
                const requests = pending.get(activationId)
                requests?.delete(controller)
                if (!requests?.size) pending.delete(activationId)
            }
            if (resolvingAddon && resolving.get(resolvingAddon) === operation) resolving.delete(resolvingAddon)
            inFlight--
        }
    })
    socket.once('disconnect', async () => {
        clearInterval(statusTimer)
        const activationIds = [...activations.keys()]
        for (const requests of pending.values()) {
            for (const controller of requests) controller.abort()
        }
        activations.clear()
        const authToken = await getAuthToken()
        if (authToken) {
            for (const activationId of activationIds) void requestModuleRuntime('dispose', { activationId }, authToken).catch(() => {})
        }
    })
}
