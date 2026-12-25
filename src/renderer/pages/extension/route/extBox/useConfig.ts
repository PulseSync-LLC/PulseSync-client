import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import path from 'path'
import { useTranslation } from 'react-i18next'

import {
    applyAddonSettingsValuesToConfig,
    collectAddonSettingsValuesFromConfig,
    HANDLE_EVENTS_FILENAME,
    HANDLE_EVENTS_SETTINGS_FILENAME,
    normalizeAddonSettingsValues,
} from '@common/addons/handleEvents'
import { normalizeAddonConfig } from '@features/configurationSettings/types'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type { AddonSettingsValues } from '@common/addons/handleEvents'
import type Addon from '@entities/addon/model/addon.interface'
import type { AddonConfig } from '@features/configurationSettings/types'

type ConfigData =
    | { status: 'missing' | 'invalid' | 'error' }
    | { status: 'ready'; schema: AddonConfig; values: AddonSettingsValues; config: AddonConfig }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

const isValidSection = (section: unknown) => {
    if (!isRecord(section) || (section.title != null && typeof section.title !== 'string')) return false
    if (section.items === undefined) return true
    if (!Array.isArray(section.items)) return false
    return section.items.every(item => {
        if (!isRecord(item) || (item.name != null && typeof item.name !== 'string')) return false
        if (item.type === 'selector') {
            return (
                !!item.options &&
                typeof item.options === 'object' &&
                Object.values(item.options).every(option => isRecord(option) && typeof option.name === 'string')
            )
        }
        if (item.type === 'text' && item.buttons !== undefined) return Array.isArray(item.buttons) && item.buttons.every(isRecord)
        return true
    })
}

async function readConfig(metadata: Addon['settings'] | null, schemaPath: string, valuesPath: string): Promise<ConfigData> {
    let source = metadata
    if (!source) {
        const result = await desktopApi.addons.files.readConfigText(schemaPath)
        if (result.status !== 'ok') return { status: result.status }
        source = JSON.parse(result.text)
    }

    if (!Array.isArray(source?.sections) || !source.sections.every(isValidSection)) return { status: 'invalid' }
    const schema = normalizeAddonConfig(source as AddonConfig)
    const result = await desktopApi.addons.files.readConfigText(valuesPath)
    if (result.status === 'error') return { status: 'error' }
    const raw = result.status === 'ok' ? JSON.parse(result.text) : {}
    if (!isRecord(raw)) return { status: 'invalid' }
    const values = normalizeAddonSettingsValues(raw)
    return { status: 'ready', schema, values, config: applyAddonSettingsValuesToConfig(schema, values) }
}

export function useConfig(addon: Addon) {
    const { t } = useTranslation()
    const owner = JSON.stringify([addon.id, addon.path])
    const schemaPath = path.join(addon.path, HANDLE_EVENTS_FILENAME)
    const valuesPath = path.join(addon.path, HANDLE_EVENTS_SETTINGS_FILENAME)
    const metadata = addon.type === 'web-addon' && Array.isArray(addon.settings?.sections) ? addon.settings : null
    const generation = useRef(0)
    const [snapshot, setSnapshot] = useState<{ owner: string; request: number; data: ConfigData } | null>(null)
    const current = snapshot?.owner === owner ? snapshot : null
    const data = current?.data

    const reload = useCallback(async () => {
        const request = ++generation.current
        let result: ConfigData
        try {
            result = await readConfig(metadata, schemaPath, valuesPath)
        } catch (error) {
            result = { status: error instanceof SyntaxError ? 'invalid' : 'error' }
        }
        if (request === generation.current) setSnapshot({ owner, request, data: result })
    }, [metadata, owner, schemaPath, valuesPath])

    useLayoutEffect(() => {
        setSnapshot(previous => (previous?.owner === owner ? previous : null))
        void reload()
        const unsubscribe = desktopApi.settings.onAddonSettingsChanged(addonId => {
            if (addonId === addon.id) void reload()
        })
        return () => {
            unsubscribe()
            generation.current++
        }
    }, [addon.id, owner, reload])

    const save = async (cfg: AddonConfig, target: 'schema' | 'values' | 'create') => {
        if (!current || current.request !== generation.current || (target !== 'values' && (metadata || addon.type === 'web-addon'))) return false
        const { data } = current
        if (target === 'create' ? data.status !== 'missing' : data.status !== 'ready') return false
        try {
            const normalized = normalizeAddonConfig(cfg)
            const newValues = target === 'values' ? collectAddonSettingsValuesFromConfig(normalized) : null
            const previousValues = data.status === 'ready' && newValues ? collectAddonSettingsValuesFromConfig(data.config) : null
            const patch =
                newValues && previousValues
                    ? Object.fromEntries(Object.entries(newValues).filter(([key, value]) => !Object.is(previousValues[key], value)))
                    : null
            const text = JSON.stringify(patch ?? normalized, null, 4)
            const files = desktopApi.addons.files
            const result =
                target === 'create'
                    ? await files.createSchema(schemaPath, text)
                    : await files.writeText(target === 'values' ? valuesPath : schemaPath, text, target === 'values')
            if (current.request !== generation.current) return false
            if (target === 'create' && result.error === 'EEXIST') {
                await reload()
                return false
            }
            if (!result.success) throw new Error(result.error)
            if (data.status === 'ready' && target === 'schema') {
                const { values } = data
                setSnapshot({
                    ...current,
                    data: { status: 'ready', schema: normalized, values, config: applyAddonSettingsValuesToConfig(normalized, values) },
                })
            } else {
                await reload()
            }
            return true
        } catch {
            if (current.request === generation.current) toast.custom('error', t('common.errorTitle'), t('extensions.configWriteError'))
            return false
        }
    }

    return {
        configStatus: data?.status ?? ('loading' as const),
        config: data?.status === 'ready' ? data.config : null,
        editConfig: data?.status === 'ready' && !metadata ? data.schema : null,
        configApi: {
            reload,
            create: (cfg: AddonConfig) => save(cfg, 'create'),
            save: (cfg: AddonConfig) => save(cfg, 'values'),
            saveSchema: (cfg: AddonConfig) => save(cfg, 'schema'),
        },
    }
}
