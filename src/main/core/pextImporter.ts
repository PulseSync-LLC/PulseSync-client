import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import * as fsp from 'fs/promises'
import fs from 'original-fs'
import path from 'path'

import { compareAddonVersions, parseAddonVersion, resolveInstalledAddonVersion } from '@common/addons/addonVersion'

import { HandleErrorsElectron } from '../shared/handlers/handleErrorsElectron'
import logger from '../shared/logger'
import { AddonWorkerError, extractAddonArchiveInWorker } from './addons/addonWorkerClient'
import { readPreservedAddonSettings, restorePreservedAddonSettings } from './addonSettingsPreservation'
import { getState } from './state'
import { resolveAddonDirectoryKey, resolveAddonInstallSource, resolveAddonPublicationFingerprint, resolveAddonStableId } from './utils/addonIdentity'
import { getAddonsRoot, prepareAddonWorkRoot, resolveExistingFileInsideBase } from './utils/addonPaths'
import { findStoreInstallTarget, listAddonMetadata, resolveAddonDirectory } from './utils/addonRegistry'
import { classifyAddonRuntime } from './utils/addonRuntime'
import { markBackgroundAddonsChanged } from './utils/backgroundAddonFiles'
import { AddonUpdatePolicyError } from './utils/legacyAddonUpdatePolicy'
import { validateWebHostAddonRuntime } from './utils/webHostAddonRuntime'

const State = getState()
const SUPPORTED_ADDON_ARCHIVE_EXTENSIONS = new Set(['.pext', '.zip'])

export class LocalAddonConflictError extends Error {
    constructor() {
        super('LOCAL_ADDON_CONFLICT')
    }
}

type ImportAddonArchiveOptions = {
    releaseChannel?: 'stable' | 'dev'
    installSource?: 'store' | 'local'
    storeAddonId?: string | null
    storeReleaseVersion?: string
    updateOnly?: boolean
    preserveLocalAddons?: boolean
    validateLegacyStoreUpdate?: () => Promise<void>
}

export const normalizePextPath = (rawPath: string): string => {
    if (!rawPath) return ''
    const trimmed = rawPath.trim().replace(/^["']|["']$/g, '')
    if (trimmed.toLowerCase().startsWith('file://')) {
        try {
            return path.normalize(fileURLToPath(trimmed))
        } catch {
            return trimmed
        }
    }
    return trimmed
}

export const isPextFilePath = (rawPath: string): boolean => {
    const normalized = normalizePextPath(rawPath)
    return !!normalized && path.extname(normalized).toLowerCase() === '.pext'
}

export const isAddonArchivePath = (rawPath: string): boolean => {
    const normalized = normalizePextPath(rawPath)
    return !!normalized && SUPPORTED_ADDON_ARCHIVE_EXTENSIONS.has(path.extname(normalized).toLowerCase())
}

const removeSourcePextIfNeeded = async (filePath: string): Promise<void> => {
    if (!State.get('settings.deletePextAfterImport')) return
    try {
        await fsp.rm(filePath, { force: true })
    } catch (err: any) {
        logger.main.error(`Error deleting .pext file after import: ${err?.message || err}`)
        HandleErrorsElectron.handleError('pextImporter', 'removeSourcePextIfNeeded', 'removeSourcePextIfNeeded', err)
    }
}

function replaceAddonDirectory(stagingDir: string, outputDir: string, backupDir: string): void {
    const hasBackup = fs.existsSync(outputDir)
    if (hasBackup) fs.renameSync(outputDir, backupDir)
    try {
        fs.renameSync(stagingDir, outputDir)
    } catch (error) {
        if (hasBackup) {
            try {
                fs.renameSync(backupDir, outputDir)
            } catch (rollbackError) {
                markBackgroundAddonsChanged(outputDir)
                throw new AggregateError([error, rollbackError], `Addon rollback failed; backup retained at ${backupDir}`)
            }
        }
        throw error
    }

    markBackgroundAddonsChanged(outputDir)
    if (hasBackup) {
        void fsp.rm(backupDir, { recursive: true, force: true }).catch(error => {
            logger.main.warn(`Could not clean up addon backup at ${backupDir}:`, error)
        })
    }
}

const activeImportTargets = new Set<string>()

export const importAddonArchive = async (rawPath: string, options: ImportAddonArchiveOptions = {}): Promise<string | null> => {
    const filePath = normalizePextPath(rawPath)
    if (!isAddonArchivePath(filePath)) return null
    if (!fs.existsSync(filePath)) {
        logger.main.warn(`Addon archive not found: ${filePath}`)
        return null
    }

    let tempDir = ''
    let activeTarget: string | undefined
    const ext = path.extname(filePath).toLowerCase()

    try {
        tempDir = await fsp.mkdtemp(path.join(prepareAddonWorkRoot(), 'import-'))
        const stagingDir = path.join(tempDir, 'staging')
        await fsp.mkdir(stagingDir)
        const packageHash = await extractAddonArchiveInWorker(path.resolve(filePath), stagingDir)

        const metadataPath = path.join(stagingDir, 'metadata.json')
        if (!fs.existsSync(metadataPath)) {
            logger.main.error('Missing metadata.json in .pext archive')
            return null
        }

        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'))
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
        const isStoreInstall = options.installSource === 'store'
        const archiveVersion = parseAddonVersion(metadata.version)
        if (isStoreInstall) {
            const releaseVersion = parseAddonVersion(options.storeReleaseVersion)
            const versionMissing = metadata.version == null || (typeof metadata.version === 'string' && !metadata.version.trim())
            if (
                (!archiveVersion && !versionMissing) ||
                (archiveVersion && releaseVersion && compareAddonVersions(archiveVersion, releaseVersion) !== 0)
            ) {
                logger.main.warn('Rejected store addon archive with an invalid or mismatched metadata version')
                return null
            }
            metadata.version = releaseVersion ?? archiveVersion ?? ''
            if (options.updateOnly && !metadata.version) return null
        } else {
            metadata.version = resolveInstalledAddonVersion(metadata.version, 'local')
        }
        metadata.fromPext = true
        metadata.installSource = isStoreInstall ? 'store' : 'local'
        if (metadata.installSource === 'store') {
            metadata.storeReleaseChannel = options.releaseChannel === 'dev' ? 'dev' : 'stable'
        } else {
            delete metadata.storeReleaseChannel
        }
        if (options.storeAddonId) {
            metadata.storeAddonId = options.storeAddonId
        } else {
            delete metadata.storeAddonId
        }
        const addonName = typeof metadata.name === 'string' ? metadata.name.trim() : ''
        if (!addonName) {
            logger.main.error('Theme name missing in metadata.json')
            return null
        }

        if (metadata.type === 'web-addon') {
            const scriptPath = typeof metadata.script === 'string' ? resolveExistingFileInsideBase(stagingDir, metadata.script) : null
            const scriptContent = scriptPath ? await fsp.readFile(scriptPath, 'utf8') : ''
            const validation = await validateWebHostAddonRuntime(scriptContent)
            if (!validation.ok) {
                logger.main.error(
                    `[PulseSync Addons] Blocked isolated addon ${String(metadata.id || addonName)}: ${validation.category}: ${validation.reason}`,
                )
                return null
            }
        }
        if (metadata.type === 'theme' && typeof metadata.script === 'string' && metadata.script.trim()) {
            const scriptPath = resolveExistingFileInsideBase(stagingDir, metadata.script)
            const scriptContent = scriptPath && fs.existsSync(scriptPath) ? await fsp.readFile(scriptPath, 'utf8') : ''
            if (scriptContent.trim()) {
                logger.main.warn(
                    `[PulseSync Addons] Theme ${String(metadata.id || addonName)} contains JavaScript and will use legacy compatibility mode. Use type web-addon for JS + CSS packages.`,
                )
            }
        }

        metadata.id = resolveAddonStableId(metadata)
        metadata.packageHash = packageHash

        const installed =
            metadata.installSource === 'store'
                ? findStoreInstallTarget(
                      metadata.storeAddonId,
                      resolveAddonPublicationFingerprint(metadata),
                      options.updateOnly ? metadata.storeReleaseChannel : undefined,
                  )
                : undefined
        if (options.updateOnly) {
            // The target may have changed while a batch or background update was downloading.
            if (installed?.installSource !== 'store' || installed.storeReleaseChannel !== metadata.storeReleaseChannel) return null
            if (!installed.version) return null
            const comparison = compareAddonVersions(metadata.version, installed.version)
            if (comparison < 0) return null
            if (comparison === 0) return installed.directoryName
        }
        if (installed?.installSource === 'local') {
            if (options.preserveLocalAddons) throw new LocalAddonConflictError()
            logger.main.info(
                `Replacing local addon ${installed.directoryName} with store publication ${String(metadata.storeAddonId || metadata.name)}`,
            )
        }

        const addonDirectory =
            installed?.directoryName ||
            resolveAddonDirectoryKey(metadata, metadata.id, {
                preferStoreId: metadata.installSource === 'store',
            })
        const outputDir = path.join(getAddonsRoot(), addonDirectory)
        const target = process.platform === 'win32' ? outputDir.toLowerCase() : outputDir
        if (activeImportTargets.has(target)) {
            logger.main.warn(`Addon import already in progress for ${addonDirectory}`)
            return null
        }
        activeImportTargets.add(target)
        activeTarget = target
        if (metadata.installSource === 'store' && options.validateLegacyStoreUpdate && fs.existsSync(outputDir)) {
            const targetRuntime = await classifyAddonRuntime(stagingDir, metadata)
            if (targetRuntime === 'legacy') {
                const existingMetadata = JSON.parse(await fsp.readFile(path.join(outputDir, 'metadata.json'), 'utf8'))
                if ((await classifyAddonRuntime(outputDir, existingMetadata)) === 'legacy') {
                    await options.validateLegacyStoreUpdate()
                }
            }
        }
        const preservedSettings = await readPreservedAddonSettings(outputDir)

        await restorePreservedAddonSettings(stagingDir, preservedSettings)
        await fsp.writeFile(path.join(stagingDir, 'metadata.json'), JSON.stringify(metadata, null, 4), 'utf8')
        if (options.updateOnly) {
            const current = findStoreInstallTarget(metadata.storeAddonId, '', metadata.storeReleaseChannel)
            if (current?.directoryName !== addonDirectory || current.storeReleaseChannel !== metadata.storeReleaseChannel || !current.version)
                return null
            const comparison = compareAddonVersions(metadata.version, current.version)
            if (comparison < 0) return null
            if (comparison === 0) return addonDirectory
        }

        if ((options.preserveLocalAddons || installed?.installSource === 'store') && fs.existsSync(outputDir)) {
            const existingMetadata = JSON.parse(fs.readFileSync(path.join(outputDir, 'metadata.json'), 'utf8'))
            if (
                !existingMetadata ||
                resolveAddonInstallSource(existingMetadata, addonDirectory) !== 'store' ||
                String(existingMetadata.storeAddonId ?? '')
                    .trim()
                    .toLowerCase() !== metadata.storeAddonId
            ) {
                throw new LocalAddonConflictError()
            }
        }

        const currentTheme = State.get('addons.theme')
        const replacingSelectedTheme =
            metadata.type === 'web-addon' &&
            resolveAddonDirectory(currentTheme) === addonDirectory &&
            listAddonMetadata().some(addon => addon.directoryName === addonDirectory && addon.type === 'theme')

        const backupDir = path.join(path.dirname(tempDir), `backup-${randomUUID()}`)
        replaceAddonDirectory(stagingDir, outputDir, backupDir)
        if (replacingSelectedTheme) {
            const addons = State.get('addons') ?? {}
            const storedScripts: unknown = addons.scripts
            const scripts: unknown[] = Array.isArray(storedScripts)
                ? [...storedScripts]
                : typeof storedScripts === 'string'
                  ? storedScripts.split(',')
                  : []
            if (!scripts.some(script => resolveAddonDirectory(script) === addonDirectory)) scripts.push(addonDirectory)
            State.set('addons', { ...addons, theme: 'Default', scripts })
        }
        logger.main.info(`Extension imported successfully from ${ext} archive to ${outputDir}`)

        if (ext === '.pext') {
            await removeSourcePextIfNeeded(filePath)
        }

        return installed?.installSource === 'local' ? addonName : addonDirectory
    } catch (err: any) {
        if (err instanceof AddonWorkerError && err.invalidArchive) {
            logger.main.warn(`Rejected addon archive: ${err.message}`)
            return null
        }
        if (err instanceof AddonUpdatePolicyError || err instanceof LocalAddonConflictError) throw err
        logger.main.error(`Error in importAddonArchive: ${err?.message || err}`)
        HandleErrorsElectron.handleError('pextImporter', 'importAddonArchive', 'importAddonArchive', err)
        return null
    } finally {
        if (activeTarget) activeImportTargets.delete(activeTarget)
        if (tempDir) {
            try {
                await fsp.rm(tempDir, { recursive: true, force: true })
            } catch (cleanupError) {
                logger.main.warn(`Unable to remove temporary .pext directory: ${String(cleanupError)}`)
            }
        }
    }
}

export const importPextFile = async (rawPath: string): Promise<string | null> => {
    const filePath = normalizePextPath(rawPath)
    if (!isPextFilePath(filePath)) return null
    return importAddonArchive(filePath, { installSource: 'local' })
}
