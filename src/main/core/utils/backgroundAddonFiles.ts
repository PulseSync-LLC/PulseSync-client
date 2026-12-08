import * as fs from 'original-fs'
import path from 'path'

import { getAddonsRoot } from './addonPaths'

let directory: { root: string; stamp: string; entries: string[] } | undefined
const jsonFiles = new Map<string, { stamp: string; value: unknown }>()
let watchedRoot: string | undefined
let changeRevision = 0

export const setBackgroundAddonWatchRoot = (root?: string): void => {
    watchedRoot = root
    changeRevision++
}

export const markBackgroundAddonsChanged = (): void => {
    changeRevision++
}

export const backgroundAddonWatchRevision = (): number | undefined => (watchedRoot === path.resolve(getAddonsRoot()) ? changeRevision : undefined)

const statStamp = (filePath: string): string | undefined => {
    const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false })
    if (stat) return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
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
    const entries = fs.readdirSync(root)
    directory = { root, stamp, entries }
    const installed = new Set(entries)
    for (const filePath of jsonFiles.keys()) {
        if (!installed.has(path.basename(path.dirname(filePath)))) jsonFiles.delete(filePath)
    }
    return entries
}

export const readAddonJson = (filePath: string): unknown => JSON.parse(fs.readFileSync(filePath, 'utf8'))

export const readBackgroundAddonJson = (filePath: string): unknown => {
    const stamp = statStamp(filePath)
    const cached = jsonFiles.get(filePath)
    if (cached && cached.stamp === stamp) return cached.value

    jsonFiles.delete(filePath)
    if (stamp === undefined) return undefined

    const contents = fs.readFileSync(filePath, 'utf8')
    let value: unknown
    try {
        value = JSON.parse(contents)
    } catch {
        // An invalid file is retried when it changes.
    }
    jsonFiles.set(filePath, { stamp, value })
    return value
}
