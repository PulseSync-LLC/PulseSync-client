import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import AdmZip from 'adm-zip'

import { HANDLE_EVENTS_SETTINGS_FILENAME } from '@common/addons/handleEvents'

import { type AddonArchiveTarget, MAX_ADDON_ARCHIVE_BYTES, type PackagedAddon } from './workerProtocol'

class InvalidAddonArchiveError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'InvalidAddonArchiveError'
    }
}

const normalizeArchiveEntryName = (entryName: string): string | null => {
    const rawName = String(entryName || '').replace(/\\/g, '/')
    if (!rawName || rawName.includes('\0') || rawName.startsWith('/') || rawName.startsWith('//') || /^[a-zA-Z]:/.test(rawName)) return null
    const normalizedName = path.posix.normalize(rawName)
    if (
        !normalizedName ||
        normalizedName === '.' ||
        normalizedName === '..' ||
        normalizedName.startsWith('../') ||
        path.posix.isAbsolute(normalizedName)
    )
        return null
    return normalizedName
}

export function extractAddonArchive(archivePath: string, stagingDir: string): string {
    // The parent owns this private directory and commits it only after all validation succeeds.
    if (!path.isAbsolute(archivePath) || !path.isAbsolute(stagingDir)) throw new Error('Addon archive paths must be absolute')
    if (!lstatSync(stagingDir).isDirectory() || lstatSync(stagingDir).isSymbolicLink()) throw new Error('Invalid addon staging directory')
    if (lstatSync(archivePath).size > MAX_ADDON_ARCHIVE_BYTES) throw new InvalidAddonArchiveError('Addon archive is too large')
    const archive = readFileSync(archivePath)
    if (archive.byteLength > MAX_ADDON_ARCHIVE_BYTES) throw new InvalidAddonArchiveError('Addon archive is too large')
    const zip = new AdmZip(archive)
    let hasRootMetadata = false
    let totalUncompressedSize = 0
    for (const entry of zip.getEntries()) {
        const name = normalizeArchiveEntryName(entry.entryName)
        if (!name) throw new InvalidAddonArchiveError(`Unsafe addon archive entry: ${entry.entryName}`)
        if (!entry.isDirectory && name === 'metadata.json') hasRootMetadata = true
        totalUncompressedSize += Number((entry.header as { size?: number }).size) || 0
        if (totalUncompressedSize > MAX_ADDON_ARCHIVE_BYTES) throw new InvalidAddonArchiveError('Unpacked addon archive is too large')
    }
    if (!hasRootMetadata) throw new InvalidAddonArchiveError('Missing metadata.json in addon archive')
    zip.extractAllTo(stagingDir, true)
    return createHash('sha256').update(archive).digest('hex')
}

const EXCLUDED_ADDON_ARCHIVE_DIRECTORIES = new Set(['node_modules', 'bower_components', '__MACOSX'])
const EXCLUDED_ADDON_ARCHIVE_FILES = new Set([
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lock',
    'bun.lockb',
    'Thumbs.db',
    'desktop.ini',
    HANDLE_EVENTS_SETTINGS_FILENAME,
])

const shouldIncludeAddonArchiveEntry = (relativePath: string): boolean => {
    if (!relativePath) return true

    const parts = relativePath.split(/[\\/]/)
    if (parts.some(part => part.startsWith('.') || EXCLUDED_ADDON_ARCHIVE_DIRECTORIES.has(part))) {
        return false
    }

    const fileName = parts[parts.length - 1]
    return !EXCLUDED_ADDON_ARCHIVE_FILES.has(fileName) && !fileName.endsWith('.tsbuildinfo')
}

export function packageAddonArchive(addonPath: string, target: AddonArchiveTarget): PackagedAddon {
    let size = 0
    const zip = new AdmZip()
    const directories = ['']

    while (directories.length) {
        const directory = directories.pop()!
        const entries = readdirSync(path.join(addonPath, directory), { withFileTypes: true })
        for (const entry of entries) {
            const relativePath = path.join(directory, entry.name)
            if (!shouldIncludeAddonArchiveEntry(relativePath) || entry.isSymbolicLink()) continue

            const archivePath = relativePath.split(path.sep).join('/')
            if (entry.isDirectory()) {
                zip.addFile(`${archivePath}/`, Buffer.alloc(0))
                directories.push(relativePath)
            } else if (entry.isFile()) {
                const file = path.join(addonPath, relativePath)
                const stat = lstatSync(file)
                if (!stat.isFile()) continue
                size += stat.size
                if (target.format !== 'file' && size > MAX_ADDON_ARCHIVE_BYTES) throw new Error('ARCHIVE_FILE_TOO_LARGE')
                zip.addFile(archivePath, readFileSync(file), '', stat)
            }
        }
    }

    const buffer = zip.toBuffer()
    if (target.format !== 'file' && buffer.byteLength > MAX_ADDON_ARCHIVE_BYTES) throw new Error('ARCHIVE_FILE_TOO_LARGE')
    if (target.format === 'file') {
        writeFileSync(target.outputPath, buffer)
        return {}
    }
    // Older renderers request the original response shape without specifying a format.
    if (target.format === 'base64') return { base64: buffer.toString('base64') }
    const bytes = buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength ? buffer.buffer : Uint8Array.from(buffer).buffer
    return { bytes: bytes as ArrayBuffer }
}
