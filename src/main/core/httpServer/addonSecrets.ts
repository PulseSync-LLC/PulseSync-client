import { safeStorage } from 'electron'

import { getState } from '../state'
import { clearLegacyAddonSecret, readLegacyAddonSecret } from './addonSettings'

const STORE_KEY = 'addonSettingsSecretsV1'

const recordKey = (directory: string, addonId: string, key: string) => JSON.stringify([directory, addonId, key])

const readSecrets = (): Record<string, string> => {
    const value: unknown = getState().get(STORE_KEY)
    return value && typeof value === 'object' && !Array.isArray(value) ? ({ ...value } as Record<string, string>) : {}
}

async function requireSafeStorage() {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage is unavailable')
    if (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())) {
        throw new Error('Secure storage is unavailable')
    }
}

let secretOperations: Promise<unknown> = Promise.resolve()

const runSecretOperation = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = secretOperations.then(operation)
    secretOperations = next.catch(() => {})
    return next
}

const storeSecret = (id: string, encrypted?: string) => {
    const secrets = readSecrets()
    if (encrypted === undefined) delete secrets[id]
    else secrets[id] = encrypted
    getState().set(STORE_KEY, secrets)
}

export function readAddonSecret(directory: string, addonId: string, key: string): Promise<string | null> {
    return runSecretOperation(async () => {
        const id = recordKey(directory, addonId, key)
        const encrypted = readSecrets()[id]
        if (typeof encrypted === 'string') {
            await requireSafeStorage()
            const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))
            if (shouldReEncrypt) storeSecret(id, (await safeStorage.encryptStringAsync(result)).toString('base64'))
            clearLegacyAddonSecret(directory, key, result)
            return result
        }

        const legacy = readLegacyAddonSecret(directory, key)
        if (legacy === null) return null

        await requireSafeStorage()
        storeSecret(id, (await safeStorage.encryptStringAsync(legacy)).toString('base64'))
        clearLegacyAddonSecret(directory, key, legacy)
        return legacy
    })
}

export function writeAddonSecret(directory: string, addonId: string, key: string, value: string | null): Promise<void> {
    return runSecretOperation(async () => {
        const id = recordKey(directory, addonId, key)
        if (value === null) {
            clearLegacyAddonSecret(directory, key)
            storeSecret(id)
            return
        }

        await requireSafeStorage()
        storeSecret(id, (await safeStorage.encryptStringAsync(value)).toString('base64'))
        clearLegacyAddonSecret(directory, key)
    })
}
