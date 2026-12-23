import * as fs from 'original-fs'
import path from 'path'

import { getAddonsRoot, isAddonInventoryEntry } from './addonPaths'

type AddonJsonDocument = { stamp: string; value: unknown; mtimeMs: number }

let directory: { root: string; stamp: string; entries: string[] } | undefined
const jsonFiles = new Map<string, AddonJsonDocument>()
const folderSizes = new Map<string, { stamp: string; expiresAt: number; bytes: Promise<number> }>()
const folderRevisions = new Map<string, number>()
const SIZE_CACHE_TTL_MS = 60_000
let watchedRoot: string | undefined
let changeRevision = 0
let allFoldersRevision = 0

export const setBackgroundAddonWatchRoot = (root?: string): void => {
    watchedRoot = root
    markBackgroundAddonsChanged()
}

const folderKey = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)

export const markBackgroundAddonsChanged = (changedPath?: string): void => {
    changeRevision++
    const folder = changedPath && watchedRoot ? path.relative(watchedRoot, changedPath).split(path.sep)[0] : ''
    if (folder && folder !== '..') {
        const key = folderKey(folder)
        folderSizes.delete(key)
        if (folderRevisions.has(key)) folderRevisions.set(key, changeRevision)
    } else {
        folderSizes.clear()
        folderRevisions.clear()
        allFoldersRevision = changeRevision
    }
}

export const backgroundAddonWatchRevision = (): number | undefined => (watchedRoot === path.resolve(getAddonsRoot()) ? changeRevision : undefined)

const fileStamp = (stat: fs.BigIntStats): string => `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`

const statStamp = (filePath: string): string | undefined => {
    const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false })
    return stat && fileStamp(stat)
}

export const readAddonFolderDisplayStamp = (folder: string): string | undefined => {
    try {
        const stamp = statStamp(folder)
        if (!stamp) return undefined
        const key = folderKey(path.basename(folder))
        const revision = folderRevisions.get(key) ?? allFoldersRevision
        folderRevisions.set(key, revision)
        return `${stamp}:${revision}`
    } catch {
        // A disappearing or inaccessible directory cannot supply current display details.
        return undefined
    }
}

export const readAddonFolderSize = async (folder: string, measure: (folder: string) => Promise<number>): Promise<number> => {
    // A recursive watcher invalidates nested edits. Bound the lifetime in case an event is lost.
    if (!watchedRoot || path.dirname(folder) !== watchedRoot) return measure(folder)
    const key = folderKey(path.basename(folder))
    const stamp = statStamp(folder)
    if (!stamp) return measure(folder)
    const cached = folderSizes.get(key)
    if (cached?.stamp === stamp && cached.expiresAt > Date.now()) return cached.bytes

    const bytes = measure(folder)
    folderSizes.set(key, { stamp, expiresAt: Date.now() + SIZE_CACHE_TTL_MS, bytes })
    try {
        return await bytes
    } catch (error) {
        if (folderSizes.get(key)?.bytes === bytes) folderSizes.delete(key)
        throw error
    }
}

export const clearBackgroundAddonFiles = (): void => {
    markBackgroundAddonsChanged()
    directory = undefined
    jsonFiles.clear()
}

export const listBackgroundAddonEntries = (): string[] => {
    const root = getAddonsRoot()
    // Stat checks catch changes without relying on delivery of filesystem watcher events.
    if (directory?.root !== root) clearBackgroundAddonFiles()
    const stamp = statStamp(root)
    if (stamp === undefined) {
        clearBackgroundAddonFiles()
        return []
    }
    if (directory?.stamp === stamp) return directory.entries

    directory = undefined
    const entries = fs.readdirSync(root).filter(isAddonInventoryEntry)
    directory = { root, stamp, entries }
    const installed = new Set(entries)
    const installedKeys = new Set(entries.map(folderKey))
    for (const key of folderRevisions.keys()) {
        if (!installedKeys.has(key)) folderRevisions.delete(key)
    }
    for (const filePath of jsonFiles.keys()) {
        if (!installed.has(path.basename(path.dirname(filePath)))) jsonFiles.delete(filePath)
    }
    return entries
}

export const readAddonJson = (filePath: string): unknown => JSON.parse(fs.readFileSync(filePath, 'utf8'))

export const readBackgroundAddonDocument = (filePath: string): AddonJsonDocument | undefined => {
    const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false })
    const stamp = stat && fileStamp(stat)
    const cached = jsonFiles.get(filePath)
    if (cached && cached.stamp === stamp) return cached

    jsonFiles.delete(filePath)
    if (!stat || !stamp || !stat.isFile()) return undefined

    const contents = fs.readFileSync(filePath, 'utf8')
    let value: unknown
    try {
        value = JSON.parse(contents)
    } catch {
        // An invalid file is retried when it changes.
    }
    const document = { stamp, value, mtimeMs: Number(stat.mtimeNs) / 1e6 }
    jsonFiles.set(filePath, document)
    return document
}

export const readBackgroundAddonJson = (filePath: string): unknown => readBackgroundAddonDocument(filePath)?.value
