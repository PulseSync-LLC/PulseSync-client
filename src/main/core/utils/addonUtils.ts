import * as fs from 'original-fs'
import path from 'path'

import { resolveInstalledAddonVersion } from '@common/addons/addonVersion'
import { HANDLE_EVENTS_SETTINGS_FILENAME } from '@common/addons/handleEvents'

import logger from '../../shared/logger'
import { getState } from '../state'
import {
    resolveAddonCanonicalId,
    resolveAddonDirectoryKey,
    resolveAddonInstallSource,
    resolveAddonPublicationFingerprint,
    resolveAddonStableId,
} from './addonIdentity'
import { getAddonsRoot, resolveExistingFileInsideBase } from './addonPaths'
import { classifyAddonRuntime } from './addonRuntime'
import { formatSizeUnits, getFolderSize } from './appUtils'
import {
    backgroundAddonWatchRevision,
    listBackgroundAddonEntries,
    readAddonFolderDisplayStamp,
    readAddonFolderSize,
    readBackgroundAddonDocument,
} from './backgroundAddonFiles'
import { recoverStoreAddonIdentities, recoverWebHostStoreAddonIdentity } from './storeAddonIdentity'

import type Addon from '@entities/addon/model/addon.interface'

const State = getState()
const defaultAddon: Partial<Addon> = {
    id: 'default',
    name: 'Default',
    installSource: 'local',
    image: 'url',
    author: 'Your Name',
    description: 'Default theme.',
    version: '1.0.0',
    type: 'theme',
    css: 'style.css',
    dependencies: [],
    conflictsWith: [],
    allowedUrls: [],
    supportedVersions: [],
}

const defaultCssContent = `{}`
type AddonInventory = { addons: Addon[]; resolveStoredAddonKey(value: unknown): string }
type AddonSelection = { theme: string; scripts: string[] }
type AddonDocument = NonNullable<ReturnType<typeof readBackgroundAddonDocument>>
type AddonDirectory = { addon: Addon; document: AddonDocument; aliases: string[] }
type AddonDisplayDetails = { stamp: string; values: Pick<Addon, 'runtime' | 'rootFiles' | 'size'> }
type MigratedDirectory = { name: string; fileId: string }
const migratedDirectories = new Map<string, MigratedDirectory>()
const displayDetails = new WeakMap<AddonDocument, AddonDisplayDetails>()
let detailsInFlight: Promise<void> | undefined

const normalizeRelationValues = (value: unknown): string[] => {
    if (!Array.isArray(value)) return []

    return value.map(entry => String(entry || '').trim()).filter(Boolean)
}

const getDirectoryFileId = (directory: string): string | undefined => {
    const stat = fs.statSync(directory, { bigint: true, throwIfNoEntry: false })
    if (stat) return `${stat.dev}:${stat.ino}`
}

const readStoredScripts = (scripts: unknown): string[] => normalizeRelationValues(typeof scripts === 'string' ? scripts.split(',') : scripts)

function updateMigratedSelection(directory: string, destination: string): void {
    const replace = (value: string): string => (value.trim().toLowerCase() === directory.toLowerCase() ? destination : value)
    const theme = State.get('addons.theme')
    if (typeof theme === 'string' && replace(theme) !== theme) State.set('addons.theme', destination)

    const keys = readStoredScripts(State.get('addons.scripts'))
    const migrated = keys.map(replace)
    if (migrated.some((key, index) => key !== keys[index])) State.set('addons.scripts', migrated)
}

export function createDefaultAddonIfNotExists(themesFolderPath: string) {
    const defaultAddonPath = path.join(themesFolderPath, defaultAddon.name!)
    const metadataPath = path.join(defaultAddonPath, 'metadata.json')

    try {
        if (fs.existsSync(defaultAddonPath)) {
            if (fs.existsSync(metadataPath)) {
                let metadata
                try {
                    metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'))
                } catch (err) {
                    logger.main.error(`Addons: error parsing metadata.json in ${defaultAddonPath}:`, err)
                    return
                }
                if (!metadata.hasOwnProperty('type')) {
                    metadata.type = defaultAddon.type
                    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 4), 'utf-8')
                    logger.main.info(`Addons: metadata.json updated in ${defaultAddonPath}.`)
                }
                if (!metadata.id) {
                    metadata.id = defaultAddon.id
                    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 4), 'utf-8')
                }
                if (typeof metadata.script === 'string') {
                    const scriptPath = resolveExistingFileInsideBase(defaultAddonPath, metadata.script)
                    const script =
                        scriptPath && fs.existsSync(scriptPath) && fs.statSync(scriptPath).isFile() ? fs.readFileSync(scriptPath, 'utf-8') : ''
                    if (!script.trim()) {
                        delete metadata.script
                        fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 4), 'utf-8')
                    }
                }
            }
            return
        }

        fs.mkdirSync(defaultAddonPath, { recursive: true })
        fs.mkdirSync(path.join(defaultAddonPath, 'Assets'), { recursive: true })

        const cssPath = path.join(defaultAddonPath, defaultAddon.css!)
        fs.writeFileSync(metadataPath, JSON.stringify(defaultAddon, null, 4), 'utf-8')
        fs.writeFileSync(cssPath, defaultCssContent, 'utf-8')

        logger.main.info(`Addons: default theme created at ${defaultAddonPath}.`)
    } catch (err) {
        logger.main.error(`Addons: error creating default theme at ${defaultAddonPath}:`, err)
    }
}

function readAddonDirectories() {
    const root = getAddonsRoot()
    const entries = listBackgroundAddonEntries()
    const directories: AddonDirectory[] = []
    const unavailable = new Set<string>()
    for (const directoryName of [...entries].sort((left, right) => left.localeCompare(right))) {
        const addonPath = path.join(root, directoryName)
        try {
            const document = readBackgroundAddonDocument(path.join(addonPath, 'metadata.json'))
            const addon = document?.value as Addon | undefined
            if (!document || !addon || typeof addon !== 'object' || Array.isArray(addon)) {
                unavailable.add(directoryName.toLowerCase())
                continue
            }
            const aliases = [directoryName, addon.name, addon.id, addon.storeAddonId].filter(
                (alias): alias is string => typeof alias === 'string' && !!alias.trim(),
            )
            directories.push({ addon: { ...addon, path: addonPath, directoryName }, document, aliases })
        } catch (error) {
            unavailable.add(directoryName.toLowerCase())
            const code = (error as NodeJS.ErrnoException).code
            if (code === 'ENOENT' || code === 'ENOTDIR') continue
            logger.main.error(`Addons: error reading metadata.json in ${directoryName}:`, error)
        }
    }
    // Install and delete can replace a directory while its metadata is being read.
    return { directories, unavailable, complete: entries === listBackgroundAddonEntries() }
}

async function migrateAddonDirectories(directories: AddonDirectory[]): Promise<void> {
    for (const { addon, document } of directories) {
        const directory = addon.directoryName!
        const source = resolveAddonInstallSource(addon, directory)
        const id = resolveAddonStableId(addon, addon.id)
        const version = resolveInstalledAddonVersion(addon.version, source)
        const desiredDirectory = addon.name === 'Default' ? 'Default' : resolveAddonDirectoryKey(addon, id, { preferStoreId: source === 'store' })
        const scriptPath =
            addon.type === 'theme' && typeof addon.script === 'string' && addon.script.trim()
                ? resolveExistingFileInsideBase(addon.path, addon.script)
                : null
        const metadataPath = path.join(addon.path, 'metadata.json')
        try {
            const emptyScript = scriptPath && !(await fs.promises.readFile(scriptPath, 'utf8')).trim()
            // Keep unknown store versions on disk so an automatic update never treats a fallback as the installed version.
            const writeVersion = version !== '' && version !== addon.version
            const metadataChanged = addon.id !== id || addon.installSource !== source || writeVersion || emptyScript
            if (!metadataChanged && desiredDirectory === directory) continue
            if (readBackgroundAddonDocument(metadataPath) !== document) continue

            if (desiredDirectory !== directory) {
                const destination = path.join(path.dirname(addon.path), desiredDirectory)
                if (fs.existsSync(destination)) {
                    logger.main.warn(`Addons: skipped directory migration from ${directory} to ${desiredDirectory} because target already exists.`)
                } else {
                    const fileId = getDirectoryFileId(addon.path)
                    fs.renameSync(addon.path, destination)
                    if (fileId) {
                        const migrated = { name: desiredDirectory, fileId }
                        for (const [alias, target] of migratedDirectories) {
                            if (target.fileId === fileId) migratedDirectories.set(alias, migrated)
                        }
                        migratedDirectories.set(directory.toLowerCase(), migrated)
                    }
                    addon.path = destination
                    addon.directoryName = desiredDirectory
                    updateMigratedSelection(directory, desiredDirectory)
                }
            }

            if (metadataChanged) {
                const metadata = { ...(document.value as Addon) }
                metadata.id = id
                metadata.installSource = source
                if (writeVersion) metadata.version = version
                if (emptyScript) delete metadata.script
                fs.writeFileSync(path.join(addon.path, 'metadata.json'), JSON.stringify(metadata, null, 4), 'utf8')
                if (emptyScript) delete addon.script
            }
        } catch (error) {
            logger.main.warn(`Addons: could not migrate ${directory}:`, error)
        }
    }
}

function normalizeAddonMetadata(directories: AddonDirectory[]): void {
    for (const { addon } of directories) {
        addon.installSource = resolveAddonInstallSource(addon, addon.directoryName!)
        addon.id = resolveAddonStableId(addon, addon.id)
        addon.version = resolveInstalledAddonVersion(addon.version, addon.installSource)
        addon.dependencies = normalizeRelationValues(addon.dependencies)
        addon.conflictsWith = normalizeRelationValues(addon.conflictsWith)
        addon.allowedUrls = normalizeRelationValues(addon.allowedUrls)
        addon.supportedVersions = normalizeRelationValues(addon.supportedVersions)
    }
}

async function readAddonRuntimeDetails(addon: Addon): Promise<void> {
    addon.runtime = await classifyAddonRuntime(addon.path, addon)
    try {
        const rootEntries = await fs.promises.readdir(addon.path, { withFileTypes: true })
        addon.rootFiles = rootEntries.filter(entry => entry.isFile() && entry.name !== HANDLE_EVENTS_SETTINGS_FILENAME).map(entry => entry.name)
    } catch (error) {
        logger.main.warn(`Addons: error reading root files for ${addon.directoryName}:`, error)
        addon.rootFiles = []
    }
}

function saveAddonDisplayDetails(addon: Addon, document: AddonDocument, stamp: string | undefined, size: string): void {
    if (!stamp || stamp !== readAddonFolderDisplayStamp(addon.path)) return
    displayDetails.set(document, { stamp, values: { runtime: addon.runtime, rootFiles: addon.rootFiles, size } })
}

function buildAddonInventory(discoveredAddons: AddonDirectory[], unavailable?: ReadonlySet<string>): AddonInventory {
    const aliasMap = new Map<string, string>()
    const installedDirectories = new Set(discoveredAddons.map(({ addon }) => addon.directoryName.toLowerCase()))
    const setAlias = (alias: string | undefined, target: string) => {
        const normalizedAlias = String(alias || '').trim()
        const normalizedTarget = String(target || '').trim()
        if (!normalizedAlias || !normalizedTarget) return

        aliasMap.set(normalizedAlias, normalizedTarget)
        aliasMap.set(normalizedAlias.toLowerCase(), normalizedTarget)
    }

    const resolveStoredAddonKey = (value: unknown): string => {
        const raw = String(value || '').trim()
        if (!raw) return ''
        const key = raw.toLowerCase()
        const migrated = migratedDirectories.get(key)
        if (migrated && !installedDirectories.has(key) && !unavailable?.has(key) && installedDirectories.has(migrated.name.toLowerCase())) {
            try {
                if (getDirectoryFileId(path.join(getAddonsRoot(), migrated.name)) === migrated.fileId) {
                    return aliasMap.get(migrated.name.toLowerCase()) || migrated.name
                }
                migratedDirectories.delete(key)
            } catch {
                // A concurrent replacement can make the old alias temporarily unavailable.
            }
        }
        return aliasMap.get(raw) || aliasMap.get(key) || raw
    }

    const choosePreferredAddon = (left: Addon, right: Addon): Addon => {
        const leftPriority = left.installSource === 'store' ? 2 : 1
        const rightPriority = right.installSource === 'store' ? 2 : 1

        if (leftPriority !== rightPriority) {
            return leftPriority > rightPriority ? left : right
        }

        return left.directoryName.localeCompare(right.directoryName) <= 0 ? left : right
    }

    const duplicates = new Map<Addon, Addon[]>()
    const recordDuplicate = (shadowed: Addon, preferred: Addon) => {
        const group = duplicates.get(preferred) ?? []
        for (const item of [shadowed, ...(duplicates.get(shadowed) ?? [])]) {
            if (item.directoryName === preferred.directoryName) continue
            group.push(item)
            setAlias(item.directoryName, preferred.directoryName)
            setAlias(item.id, preferred.directoryName)
            setAlias(item.storeAddonId, preferred.directoryName)
            setAlias(item.name, preferred.directoryName)
        }
        duplicates.set(preferred, group)
        duplicates.delete(shadowed)
    }

    const availableAddons = discoveredAddons.map(({ addon, aliases }) => {
        for (const alias of [...aliases, addon.directoryName, addon.id]) setAlias(alias, addon.directoryName!)
        return addon
    })
    for (const addon of availableAddons) setAlias(addon.directoryName, addon.directoryName)

    const dedupedByCanonicalId = new Map<string, Addon>()
    for (const addon of availableAddons) {
        const canonicalId = resolveAddonCanonicalId(addon, addon.id)
        const existingAddon = dedupedByCanonicalId.get(canonicalId)
        if (!existingAddon) {
            dedupedByCanonicalId.set(canonicalId, addon)
            continue
        }

        const preferredAddon = choosePreferredAddon(existingAddon, addon)
        const shadowedAddon = preferredAddon === existingAddon ? addon : existingAddon

        recordDuplicate(shadowedAddon, preferredAddon)
        logger.main.info(
            `Addons: duplicate addon identity "${canonicalId}" detected for ${existingAddon.directoryName} and ${addon.directoryName}. Keeping ${preferredAddon.directoryName}.`,
        )

        dedupedByCanonicalId.set(canonicalId, preferredAddon)
    }

    const resolvedAddons = Array.from(dedupedByCanonicalId.values())
    const dedupedByPublicationFingerprint = new Map<string, Addon>()
    const finalAddons: Addon[] = []

    for (const addon of resolvedAddons) {
        const fingerprint = resolveAddonPublicationFingerprint(addon)
        if (!fingerprint) {
            finalAddons.push(addon)
            continue
        }

        const existingAddon = dedupedByPublicationFingerprint.get(fingerprint)
        if (!existingAddon) {
            dedupedByPublicationFingerprint.set(fingerprint, addon)
            finalAddons.push(addon)
            continue
        }

        const preferredAddon = choosePreferredAddon(existingAddon, addon)
        const shadowedAddon = preferredAddon === existingAddon ? addon : existingAddon

        recordDuplicate(shadowedAddon, preferredAddon)
        logger.main.info(
            `Addons: duplicate publication fingerprint detected for ${existingAddon.directoryName} and ${addon.directoryName}. Keeping ${preferredAddon.directoryName}.`,
        )

        dedupedByPublicationFingerprint.set(fingerprint, preferredAddon)

        if (preferredAddon !== existingAddon) {
            const existingIndex = finalAddons.findIndex(item => item.directoryName === existingAddon.directoryName)
            if (existingIndex >= 0) {
                finalAddons[existingIndex] = preferredAddon
            }
        }
    }

    for (const addon of finalAddons) {
        addon.duplicateDirectories = duplicates.get(addon)?.map(item => item.directoryName)
    }
    return { addons: finalAddons, resolveStoredAddonKey }
}

function formatAddonModifiedTime(mtimeMs: number): string {
    const seconds = Math.floor(Math.abs(Date.now() - mtimeMs) / 1000)
    if (seconds < 60) return `${seconds} sec ago`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes} min ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours} hours ago`
    return `${Math.floor(hours / 24)} days ago`
}

function normalizeAddonSelection({ addons, resolveStoredAddonKey }: AddonInventory, theme: unknown, scripts: unknown): AddonSelection {
    let selectedTheme = resolveStoredAddonKey(theme) || 'Default'
    if (!addons.some(addon => addon.type === 'theme' && addon.directoryName === selectedTheme)) selectedTheme = 'Default'

    const scriptKeys = readStoredScripts(scripts)
    const resolvedScriptKeys = new Set(scriptKeys.map(resolveStoredAddonKey).filter(Boolean))
    const selectedScripts = addons
        .filter(addon => addon.type !== 'theme' && resolvedScriptKeys.has(addon.directoryName))
        .map(addon => addon.directoryName)

    const addonByDirectory = new Map(addons.map(addon => [addon.directoryName, addon]))
    const enabledScriptsSet = new Set<string>(selectedScripts)

    const getRelationDirectory = (value: unknown): string => {
        const resolvedValue = resolveStoredAddonKey(value)
        return addonByDirectory.has(resolvedValue) ? resolvedValue : ''
    }

    const getActiveAddons = (): Addon[] => {
        const active: Addon[] = []

        if (selectedTheme !== 'Default') {
            const activeTheme = addonByDirectory.get(selectedTheme)
            if (activeTheme) {
                active.push(activeTheme)
            }
        }

        enabledScriptsSet.forEach(directoryName => {
            const addon = addonByDirectory.get(directoryName)
            if (addon) {
                active.push(addon)
            }
        })

        return active
    }

    const deactivateAddon = (addon: Addon) => {
        if (addon.type === 'theme') {
            if (selectedTheme === addon.directoryName) {
                selectedTheme = 'Default'
            }
            return
        }

        enabledScriptsSet.delete(addon.directoryName!)
    }

    const addonConflictsWith = (source: Addon, target: Addon): boolean =>
        normalizeRelationValues(source.conflictsWith).some(conflictKey => getRelationDirectory(conflictKey) === target.directoryName)

    const addonsConflict = (left: Addon, right: Addon): boolean => addonConflictsWith(left, right) || addonConflictsWith(right, left)

    const hasActiveDependency = (dependencyDirectory: string): boolean => {
        const dependencyAddon = addonByDirectory.get(dependencyDirectory)
        if (!dependencyAddon) {
            return false
        }

        return dependencyAddon.type === 'theme' ? selectedTheme === dependencyDirectory : enabledScriptsSet.has(dependencyDirectory)
    }

    const activateAddon = (addon: Addon, trail = new Set<string>()): boolean => {
        const addonDirectory = addon.directoryName
        if (!addonDirectory) return false
        if (trail.has(addonDirectory)) return true

        const nextTrail = new Set(trail)
        nextTrail.add(addonDirectory)

        const dependencyDirectories = normalizeRelationValues(addon.dependencies).map(getRelationDirectory)
        if (dependencyDirectories.some(directory => !directory)) {
            return false
        }

        for (const dependencyDirectory of dependencyDirectories) {
            const dependencyAddon = addonByDirectory.get(dependencyDirectory)
            if (!dependencyAddon) {
                return false
            }

            if (addon.type === 'theme' && dependencyAddon.type === 'theme' && dependencyAddon.directoryName !== addonDirectory) {
                return false
            }

            if (!activateAddon(dependencyAddon, nextTrail)) {
                return false
            }
        }

        for (const activeAddon of getActiveAddons()) {
            if (activeAddon.directoryName === addonDirectory) continue
            if (addonsConflict(addon, activeAddon)) {
                deactivateAddon(activeAddon)
            }
        }

        if (addon.type === 'theme') {
            selectedTheme = addonDirectory
        } else {
            enabledScriptsSet.add(addonDirectory)
        }

        return true
    }

    const requestedTheme = selectedTheme !== 'Default' ? (addonByDirectory.get(selectedTheme) ?? null) : null
    if (requestedTheme && !activateAddon(requestedTheme)) {
        selectedTheme = 'Default'
    }

    for (const scriptDirectory of selectedScripts) {
        const scriptAddon = addonByDirectory.get(scriptDirectory)
        if (!scriptAddon) continue

        activateAddon(scriptAddon)
    }

    let selectionChanged = true
    while (selectionChanged) {
        selectionChanged = false
        const activeAddons = getActiveAddons()

        for (const addon of activeAddons) {
            const hasMissingDependency = normalizeRelationValues(addon.dependencies)
                .map(getRelationDirectory)
                .some(dependencyDirectory => !dependencyDirectory || !hasActiveDependency(dependencyDirectory))

            const hasConflict = activeAddons.some(otherAddon => otherAddon.directoryName !== addon.directoryName && addonsConflict(addon, otherAddon))

            if (hasMissingDependency || hasConflict) {
                deactivateAddon(addon)
                selectionChanged = true
            }
        }
    }

    return { theme: selectedTheme, scripts: [...enabledScriptsSet] }
}

function loadAddonDisplayDetails(): Promise<void> {
    if (detailsInFlight) return detailsInFlight
    detailsInFlight = (async () => {
        createDefaultAddonIfNotExists(getAddonsRoot())
        await migrateAddonDirectories(readAddonDirectories().directories)
        const { directories } = readAddonDirectories()
        normalizeAddonMetadata(directories)
        const stamps = new Map<Addon, string | undefined>()
        for (const { addon } of directories) {
            stamps.set(addon, readAddonFolderDisplayStamp(addon.path))
            await readAddonRuntimeDetails(addon)
        }
        const addons = directories.map(({ addon }) => addon)
        await Promise.all([
            recoverStoreAddonIdentities(addons),
            ...addons
                .filter(addon => addon.runtime === 'isolated')
                .map(async addon => {
                    addon.id = await recoverWebHostStoreAddonIdentity(addon.path, addon)
                }),
        ])

        const displayed = new Set(buildAddonInventory(directories).addons)
        for (const { addon } of directories) {
            if (!displayed.has(addon)) continue
            try {
                const document = readBackgroundAddonDocument(path.join(addon.path, 'metadata.json'))
                const metadata = document?.value as Addon | undefined
                // Identity recovery can rewrite metadata while leaving the runtime inputs unchanged.
                if (!document || !metadata || metadata.type !== addon.type || metadata.css !== addon.css || metadata.script !== addon.script) continue
                const stamp = stamps.get(addon)
                if (displayDetails.get(document)?.stamp !== stamp) saveAddonDisplayDetails(addon, document, stamp, '')
                const size = formatSizeUnits(await readAddonFolderSize(addon.path, getFolderSize))
                saveAddonDisplayDetails(addon, document, stamp, size)
            } catch (error) {
                logger.main.warn(`Addons: could not read display details for ${addon.directoryName}:`, error)
            }
        }
    })().finally(() => {
        detailsInFlight = undefined
    })
    return detailsInFlight
}

function readCurrentAddonInventory() {
    const { directories, complete, unavailable } = readAddonDirectories()
    normalizeAddonMetadata(directories)
    for (const { addon, document } of directories) {
        addon.lastModifiedAt = document.mtimeMs
        addon.lastModified = formatAddonModifiedTime(document.mtimeMs)
        const details = displayDetails.get(document)
        if (details && details.stamp === readAddonFolderDisplayStamp(addon.path)) Object.assign(addon, details.values)
        else Object.assign(addon, { runtime: undefined, rootFiles: undefined, size: '' })
    }
    return { inventory: buildAddonInventory(directories, unavailable), directories, complete, unavailable }
}

function refreshChangedAddonDetails({ directories, inventory }: ReturnType<typeof readCurrentAddonInventory>): Promise<void[]> | undefined {
    const displayed = new Set(inventory.addons)
    const watchActive = backgroundAddonWatchRevision() !== undefined
    const pending: Promise<void>[] = []
    for (const { addon, document } of directories) {
        if (!displayed.has(addon)) continue
        const stamp = readAddonFolderDisplayStamp(addon.path)
        if (!stamp || (watchActive && displayDetails.get(document)?.stamp === stamp)) continue
        pending.push(
            readAddonRuntimeDetails(addon)
                .then(() => {
                    // Size is measured on the full catalog load, off the selection path.
                    const current = displayDetails.get(document)
                    if (!watchActive || current?.stamp !== stamp) {
                        saveAddonDisplayDetails(addon, document, stamp, current?.stamp === stamp ? current.values.size : '')
                    }
                })
                .catch(error => logger.main.warn(`Addons: could not refresh display details for ${addon.directoryName}:`, error)),
        )
    }
    if (pending.length) return Promise.all(pending)
}

const readAddonSelection = (inventory: AddonInventory): AddonSelection =>
    normalizeAddonSelection(inventory, State.get('addons.theme'), State.get('addons.scripts'))

function saveAddonSelection(selection: AddonSelection, unavailable: ReadonlySet<string>, changeTheme = false): AddonSelection {
    const storedTheme = State.get('addons.theme')
    const storedScripts = State.get('addons.scripts')
    const preserve = (key: string) => unavailable.has(key.trim().toLowerCase())
    const theme = !changeTheme && typeof storedTheme === 'string' && preserve(storedTheme) ? storedTheme : selection.theme
    const scripts = [...new Set([...selection.scripts, ...readStoredScripts(storedScripts).filter(preserve)])]
    if (theme !== storedTheme) State.set('addons.theme', theme)
    if (!Array.isArray(storedScripts) || scripts.length !== storedScripts.length || scripts.some((script, index) => script !== storedScripts[index]))
        State.set('addons.scripts', scripts)
    return { theme, scripts }
}

function listAddonsWithSelection({ addons }: AddonInventory, { theme, scripts }: AddonSelection): Addon[] {
    const enabledScripts = new Set(scripts)
    return addons.map(addon => ({
        ...addon,
        enabled: addon.type === 'theme' ? addon.directoryName === theme : enabledScripts.has(addon.directoryName),
    }))
}

export async function loadAddons(): Promise<Addon[]> {
    await loadAddonDisplayDetails()
    const { inventory, complete, unavailable } = readCurrentAddonInventory()
    const selection = readAddonSelection(inventory)
    if (complete) saveAddonSelection(selection, unavailable)
    return listAddonsWithSelection(inventory, selection)
}

export async function setInstalledAddonEnabled(directoryName: string, enabled: boolean) {
    let snapshot = readCurrentAddonInventory()
    const refresh = refreshChangedAddonDetails(snapshot)
    if (refresh) {
        await refresh
        snapshot = readCurrentAddonInventory()
    }
    const { inventory, complete, unavailable } = snapshot
    const current = readAddonSelection(inventory)
    const resolvedDirectory = inventory.resolveStoredAddonKey(directoryName)
    const addon = inventory.addons.find(item => item.directoryName === resolvedDirectory)
    if (!addon || !complete) return

    if (addon.type === 'theme') current.theme = enabled ? resolvedDirectory : 'Default'
    else if (enabled) current.scripts.push(resolvedDirectory)
    else current.scripts = current.scripts.filter(script => script !== resolvedDirectory)

    const selection = normalizeAddonSelection(inventory, current.theme, current.scripts)
    const saved = saveAddonSelection(selection, unavailable, addon.type === 'theme')
    return { addons: listAddonsWithSelection(inventory, selection), ...saved, resolvedDirectory }
}
