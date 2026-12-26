import { randomUUID } from 'node:crypto'

import * as fs from 'original-fs'
import * as path from 'path'

import {
    type AddonSettingsValues,
    extractHandleConfigItemDefaultValue,
    extractHandleConfigItemValue,
    HANDLE_EVENTS_FILENAME,
    HANDLE_EVENTS_SETTINGS_FILENAME,
    type HandleConfig,
    type HandleConfigItem,
    normalizeAddonSettingsValues,
} from '@common/addons/handleEvents'

import { getAddonsRoot, resolveExistingDirectoryInsideBase, resolveExistingPathInsideBase } from '../utils/addonPaths'
import { resolveAddonDirectory } from '../utils/addonRegistry'
import { readAddonJson } from '../utils/backgroundAddonFiles'

export type AddonSettingsPayload = Record<string, any>

const readStoredValue = (storedValues: AddonSettingsValues | undefined, keys: string[]): unknown => {
    if (!storedValues) {
        return undefined
    }

    for (const key of keys) {
        if (key && Object.prototype.hasOwnProperty.call(storedValues, key)) {
            return storedValues[key]
        }
    }

    return undefined
}

const readSettingsJson = (filePath: string): unknown => (fs.existsSync(filePath) ? readAddonJson(filePath) : undefined)

export const readAddonSettingsValuesFile = (directory: string, readJson = readSettingsJson): AddonSettingsValues => {
    const valuesPath = path.join(getAddonsRoot(), directory, HANDLE_EVENTS_SETTINGS_FILENAME)
    try {
        return normalizeAddonSettingsValues(readJson(valuesPath))
    } catch {
        return {}
    }
}

export const readWebHostAddonSettingsSchema = (directory: string, readJson = readSettingsJson): HandleConfig | null => {
    const metadataPath = path.join(getAddonsRoot(), directory, 'metadata.json')

    try {
        const metadata = readJson(metadataPath) as { type?: unknown; settings?: unknown } | null | undefined
        if (
            metadata?.type === 'web-addon' &&
            metadata.settings &&
            typeof metadata.settings === 'object' &&
            Array.isArray((metadata.settings as HandleConfig).sections)
        ) {
            return metadata.settings as HandleConfig
        }
    } catch {}
    return null
}

export const readAddonSettingsSchema = (directory: string, readJson = readSettingsJson): HandleConfig | null => {
    const schema = readWebHostAddonSettingsSchema(directory, readJson)
    if (schema) return schema

    const handlePath = path.join(getAddonsRoot(), directory, HANDLE_EVENTS_FILENAME)
    try {
        return (readJson(handlePath) as HandleConfig | undefined) ?? null
    } catch {
        return null
    }
}

export function isDeclaredAddonSecret(directory: string, key: unknown): key is string {
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) {
        return false
    }
    const schema = readWebHostAddonSettingsSchema(directory)
    const items = schema?.sections?.flatMap(section => (Array.isArray(section?.items) ? section.items : [])) ?? []
    const fields = items.filter(item => item?.id === key)
    return fields.length === 1 && fields[0].type === 'text' && fields[0].secret === true && !fields[0].buttons
}

export const transformAddonHandleConfig = (input: HandleConfig | null | undefined, storedValues?: AddonSettingsValues): AddonSettingsPayload => {
    const result: AddonSettingsPayload = {}
    if (!Array.isArray(input?.sections)) {
        return result
    }

    for (const section of input.sections) {
        if (!Array.isArray(section?.items)) continue

        for (const item of section.items) {
            if (!item?.id || typeof item.id !== 'string' || item.secret === true) continue

            if (item.type === 'text' && Array.isArray(item.buttons)) {
                if (item.buttons.length === 1 && (!item.buttons[0]?.id || typeof item.buttons[0].id !== 'string')) {
                    const button = item.buttons[0]
                    const storedValue = readStoredValue(storedValues, [item.id, `${item.id}_1`])
                    result[item.id] = {
                        value: typeof storedValue !== 'undefined' ? storedValue : (button?.value ?? button?.text),
                        default: button?.defaultValue ?? button?.defaultParameter,
                    }
                    continue
                }

                result[item.id] = item.buttons.reduce(
                    (acc, button) => {
                        if (!button?.id || typeof button.id !== 'string') return acc
                        acc[button.id] = {
                            value:
                                storedValues && Object.prototype.hasOwnProperty.call(storedValues, button.id)
                                    ? storedValues[button.id]
                                    : (button.value ?? button.text),
                            default: button.defaultValue ?? button.defaultParameter,
                        }
                        return acc
                    },
                    {} as Record<string, { value: unknown; default: unknown }>,
                )
                continue
            }

            result[item.id] = {
                value: extractHandleConfigItemValue(item, storedValues),
                default: extractHandleConfigItemDefaultValue(item),
            }
        }
    }

    return result
}

export const readAddonSettings = (addonName: string): AddonSettingsPayload => {
    if (!addonName || typeof addonName !== 'string') return {}

    const directory = resolveAddonDirectory(addonName)
    if (!directory) return {}

    const schema = readAddonSettingsSchema(directory)
    return schema ? transformAddonHandleConfig(schema, readAddonSettingsValuesFile(directory)) : {}
}

function acceptsAddonSetting(item: HandleConfigItem, value: unknown): boolean {
    if (item.secret === true) return false

    switch (item.type) {
        case 'button':
            return typeof value === 'boolean'
        case 'slider': {
            const { min, max, step = 1 } = item
            if (
                typeof value !== 'number' ||
                !Number.isFinite(value) ||
                !Number.isFinite(min) ||
                !Number.isFinite(max) ||
                !Number.isFinite(step) ||
                step <= 0 ||
                value < min ||
                value > max
            )
                return false
            const steps = (value - min) / step
            return Math.abs(steps - Math.round(steps)) <= 1e-9 * Math.max(1, Math.abs(steps))
        }
        case 'selector':
            return (
                (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) &&
                Object.values(item.options ?? {}).some(
                    option => !!option && typeof option === 'object' && 'value' in option && Object.is(option.value, value),
                )
            )
        case 'text':
            return !item.buttons?.length && typeof value === 'string'
        case 'color':
            return typeof value === 'string'
        default:
            return false
    }
}

export function writeAddonSetting(directory: string, key: unknown, value: unknown): boolean {
    if (
        typeof key !== 'string' ||
        !key ||
        key.length > 128 ||
        key.trim() !== key ||
        ['__proto__', 'constructor', 'prototype'].includes(key) ||
        (typeof value === 'string' && value.length > 8192)
    )
        return false

    const root = getAddonsRoot()
    const addonPath = resolveExistingDirectoryInsideBase(root, path.join(root, directory))
    if (!addonPath || fs.lstatSync(addonPath).isSymbolicLink()) return false

    const metadataPath = resolveExistingPathInsideBase(addonPath, path.join(addonPath, 'metadata.json'))
    if (!metadataPath) return false
    const metadata = readAddonJson(metadataPath) as { type?: string; settings?: HandleConfig } | undefined
    if (metadata?.type !== 'web-addon' || !Array.isArray(metadata.settings?.sections)) return false

    const items = metadata.settings.sections.flatMap(section => (Array.isArray(section?.items) ? section.items : []))
    const matches = items.filter(item => item?.id === key)
    if (matches.length !== 1 || !acceptsAddonSetting(matches[0], value)) return false

    mergeAddonSettingsValues(path.join(addonPath, HANDLE_EVENTS_SETTINGS_FILENAME), { [key]: value })
    return true
}

function readWritableAddonSettingsValues(file: string): AddonSettingsValues {
    let values: AddonSettingsValues = {}
    try {
        const stat = fs.lstatSync(file)
        if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid addon settings file')
        const current: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('Invalid addon settings')
        values = current as AddonSettingsValues
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    return values
}

const getLegacySecretValuesPath = (directory: string) => {
    const root = getAddonsRoot()
    const addonPath = resolveExistingDirectoryInsideBase(root, path.join(root, directory))
    if (!addonPath || fs.lstatSync(addonPath).isSymbolicLink()) return null
    return path.join(addonPath, HANDLE_EVENTS_SETTINGS_FILENAME)
}

export function readLegacyAddonSecret(directory: string, key: string): string | null {
    const path = getLegacySecretValuesPath(directory)
    if (!path) return null
    const values = readWritableAddonSettingsValues(path)
    const value = Object.hasOwn(values, key) ? values[key] : undefined
    return typeof value === 'string' && value.length > 0 && value.length <= 8192 ? value : null
}

export function clearLegacyAddonSecret(directory: string, key: string, expected?: string): void {
    const path = getLegacySecretValuesPath(directory)
    if (!path) return
    const values = readWritableAddonSettingsValues(path)
    if (!Object.hasOwn(values, key) || (expected !== undefined && values[key] !== expected)) return

    delete values[key]
    replaceAddonSettingsValues(path, values)
}

export function mergeAddonSettingsValues(file: string, patch: AddonSettingsValues): void {
    const values = readWritableAddonSettingsValues(file)
    if (Object.entries(patch).every(([key, value]) => Object.hasOwn(values, key) && Object.is(values[key], value))) return

    replaceAddonSettingsValues(file, { ...values, ...patch })
}

function replaceAddonSettingsValues(file: string, values: AddonSettingsValues): void {
    // Use one main-process turn for the read, merge and replace.
    const temp = path.join(path.dirname(file), `.pulsesync-${randomUUID()}.tmp`)
    const text = JSON.stringify(values, null, 4)
    if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('Addon settings are too large')

    const handle = fs.openSync(temp, 'wx')
    try {
        try {
            fs.writeFileSync(handle, text, 'utf8')
        } finally {
            fs.closeSync(handle)
        }
        fs.renameSync(temp, file)
    } finally {
        if (fs.existsSync(temp)) fs.unlinkSync(temp)
    }
}
