import { randomUUID } from 'node:crypto'

import { ipcMain } from 'electron'

import * as fsp from 'fs/promises'
import fs from 'original-fs'
import path from 'path'

import MainEvents from '@common/types/mainEvents'

import logger from '../../shared/logger'
import { refreshAddons } from '../httpServer'
import { setSelectedAddon } from '../startup/runtimeState'
import { getState } from '../state'
import { getAddonsRoot, isAddonInventoryEntry, prepareAddonWorkRoot, resolveExistingDirectoryInsideBase } from '../utils/addonPaths'
import { loadAddons, setInstalledAddonEnabled } from '../utils/addonUtils'
import { markBackgroundAddonsChanged } from '../utils/backgroundAddonFiles'

const State = getState()

const readStoredAddonScripts = (): string[] => {
    const scripts = State.get('addons.scripts')

    if (typeof scripts === 'string') {
        return scripts
            .split(',')
            .map(script => script.trim())
            .filter(Boolean)
    }

    return Array.isArray(scripts) ? scripts.map(script => String(script || '').trim()).filter(Boolean) : []
}

const syncAddonClients = async (): Promise<void> => {
    setSelectedAddon(State.get('addons.theme') || 'Default')
    await refreshAddons('selection')
}

export function registerAddonEvents(): void {
    ipcMain.handle(MainEvents.DELETE_ADDON_DIRECTORY, async (_event, themeDirectoryPath: string) => {
        try {
            const addonsRoot = getAddonsRoot()
            const addonDirectoryPath = resolveExistingDirectoryInsideBase(addonsRoot, String(themeDirectoryPath || ''))
            if (
                !addonDirectoryPath ||
                path.dirname(addonDirectoryPath) !== path.resolve(addonsRoot) ||
                !isAddonInventoryEntry(path.basename(addonDirectoryPath))
            ) {
                return { success: false, reason: 'INVALID_ADDON_PATH' }
            }

            const addonDirectoryName = path.basename(addonDirectoryPath)
            if (addonDirectoryName.toLowerCase() === 'default') {
                return { success: false, reason: 'DEFAULT_ADDON_DELETE_BLOCKED' }
            }

            const removedDirectory = path.join(prepareAddonWorkRoot(), `delete-${randomUUID()}`)
            fs.renameSync(addonDirectoryPath, removedDirectory)
            markBackgroundAddonsChanged(addonDirectoryPath)
            void fsp.rm(removedDirectory, { recursive: true, force: true }).catch(error => {
                logger.main.warn(`Could not clean up removed addon at ${removedDirectory}:`, error)
            })

            if (State.get('addons.theme') === addonDirectoryName) {
                State.set('addons.theme', 'Default')
            }

            const nextScripts = readStoredAddonScripts().filter(script => script !== addonDirectoryName)
            State.set('addons.scripts', nextScripts)

            const addons = await loadAddons().catch(error => {
                logger.main.warn('Could not reload addons after removal:', error)
                return undefined
            })
            await syncAddonClients().catch(error => logger.main.warn('Could not sync addons after removal:', error))

            return {
                success: true,
                addons,
                scripts: State.get('addons.scripts') || [],
                theme: State.get('addons.theme') || 'Default',
            }
        } catch (error) {
            logger.main.error('Ошибка при удалении директории темы:', error)
            return { success: false, reason: error instanceof Error ? error.message : 'DELETE_FAILED' }
        }
    })

    ipcMain.handle(MainEvents.SET_ADDON_ENABLED, async (_event, payload: { directoryName?: string; enabled?: boolean }) => {
        try {
            const directoryName = String(payload?.directoryName || '').trim()
            if (!directoryName) {
                return { success: false, reason: 'ADDON_DIRECTORY_REQUIRED' }
            }

            const selection = await setInstalledAddonEnabled(directoryName, Boolean(payload?.enabled))
            if (!selection) {
                return { success: false, reason: 'ADDON_NOT_FOUND' }
            }

            await syncAddonClients()

            return { success: true, ...selection }
        } catch (error) {
            logger.main.error('Ошибка при изменении состояния аддона:', error)
            return { success: false, reason: error instanceof Error ? error.message : 'SET_ADDON_ENABLED_FAILED' }
        }
    })
}
