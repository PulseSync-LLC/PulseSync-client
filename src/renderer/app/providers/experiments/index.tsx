import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

import { isEnabledExperimentGroup } from '@app/providers/experiments/constants'
import { fetchExperiments } from '@entities/experiment/api/experiments'

import type { ClientExperimentKey } from '@app/providers/experiments/constants'
import type { DesktopExperiment, ExperimentOverrideMap, ExperimentsContextValue, ExperimentsProviderProps } from '@app/providers/experiments/types'

const STORAGE_KEY = 'pulsesync.desktop.experimentOverrides.v2'

const defaultExperimentsContextValue: ExperimentsContextValue = {
    experiments: [],
    loading: true,
    getExperiment: () => undefined,
    checkExperiment: (_key, _group, fallback = false) => fallback,
    isExperimentEnabled: (_key, fallback = false) => fallback,
    getEnabledFlags: () => [],
    localOverrides: {},
    setLocalOverride: () => void 0,
    clearLocalOverride: () => void 0,
}

const ExperimentsContext = createContext<ExperimentsContextValue>(defaultExperimentsContextValue)
const EMPTY_EXPERIMENTS: DesktopExperiment[] = []
const EMPTY_OVERRIDES: ExperimentOverrideMap = {}

function readOverrides(): ExperimentOverrideMap {
    if (typeof window === 'undefined') {
        return {}
    }

    try {
        const rawValue = window.localStorage.getItem(STORAGE_KEY)
        if (!rawValue) {
            return {}
        }

        const parsed = JSON.parse(rawValue)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {}
        }

        return Object.fromEntries(
            Object.entries(parsed).flatMap(([key, value]) => {
                if (!value || typeof value !== 'object' || Array.isArray(value)) {
                    return []
                }

                const rawOverride = value as Record<string, unknown>
                if (typeof rawOverride.group !== 'string' || !rawOverride.group.trim()) {
                    return []
                }

                const meta = rawOverride.meta
                return [
                    [
                        key,
                        {
                            key: key as ClientExperimentKey,
                            group: rawOverride.group.trim(),
                            meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? { ...(meta as Record<string, unknown>) } : {},
                        },
                    ],
                ]
            }),
        )
    } catch {
        return {}
    }
}

function persistOverrides(nextValue: ExperimentOverrideMap) {
    if (typeof window === 'undefined') {
        return
    }

    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextValue))
    } catch {}
}

export function ExperimentsProvider({ children, userId, userPerm, enabled = true }: ExperimentsProviderProps) {
    const [experiments, setExperiments] = useState<DesktopExperiment[]>([])
    const [loading, setLoading] = useState(true)
    const [localOverrides, setLocalOverrides] = useState<ExperimentOverrideMap>({})
    const identity = `${userId ?? ''}:${userPerm ?? ''}`
    const [resolvedIdentity, setResolvedIdentity] = useState(identity)
    const activeExperiments = enabled && resolvedIdentity === identity ? experiments : EMPTY_EXPERIMENTS
    const canOverride = enabled && Boolean(userId) && userPerm === 'developer'
    const activeOverrides = canOverride ? localOverrides : EMPTY_OVERRIDES

    useEffect(() => {
        setLocalOverrides(readOverrides())
    }, [])

    useEffect(() => {
        setLoading(true)
        setExperiments([])
        if (!enabled) return

        let active = true

        void fetchExperiments()
            .then(nextExperiments => {
                if (!active) {
                    return
                }

                setExperiments(nextExperiments)
            })
            .catch(() => {
                if (!active) {
                    return
                }

                setExperiments([])
            })
            .finally(() => {
                if (active) {
                    setResolvedIdentity(identity)
                    setLoading(false)
                }
            })

        return () => {
            active = false
        }
    }, [enabled, identity])

    const experimentsMap = useMemo(() => new Map(activeExperiments.map(experiment => [experiment.key, experiment])), [activeExperiments])

    const getExperiment = useCallback(
        (key: ClientExperimentKey) => {
            const overriddenExperiment = activeOverrides[key]
            if (overriddenExperiment) {
                return overriddenExperiment
            }

            const experiment = experimentsMap.get(key)
            if (!experiment) {
                return undefined
            }

            return experiment
        },
        [experimentsMap, activeOverrides],
    )

    const checkExperiment = useCallback(
        (key: ClientExperimentKey, group: string, fallback: boolean = false) => {
            const experiment = getExperiment(key)
            if (!experiment) {
                return fallback
            }

            return experiment.group === group
        },
        [getExperiment],
    )

    const isExperimentEnabled = useCallback(
        (key: ClientExperimentKey, fallback: boolean = false) => {
            const experiment = getExperiment(key)
            if (!experiment) {
                return fallback
            }

            return isEnabledExperimentGroup(experiment.group)
        },
        [getExperiment],
    )

    const getEnabledFlags = useCallback(() => {
        const keys = new Set([...activeExperiments.map(experiment => experiment.key), ...Object.keys(activeOverrides)])
        return Array.from(keys)
            .filter((key): key is ClientExperimentKey => isExperimentEnabled(key as ClientExperimentKey))
            .sort((a, b) => a.localeCompare(b))
    }, [activeExperiments, isExperimentEnabled, activeOverrides])

    const setLocalOverride = useCallback(
        (experiment: DesktopExperiment) => {
            if (!canOverride) return
            setLocalOverrides(prev => {
                const nextValue = {
                    ...prev,
                    [experiment.key]: experiment,
                }

                persistOverrides(nextValue)
                return nextValue
            })
        },
        [canOverride],
    )

    const clearLocalOverride = useCallback((key: ClientExperimentKey) => {
        setLocalOverrides(prev => {
            const nextValue = { ...prev }
            delete nextValue[key]
            persistOverrides(nextValue)
            return nextValue
        })
    }, [])

    const value = useMemo(
        () => ({
            experiments: activeExperiments,
            loading: !enabled || loading || resolvedIdentity !== identity,
            getExperiment,
            checkExperiment,
            isExperimentEnabled,
            getEnabledFlags,
            localOverrides: activeOverrides,
            setLocalOverride,
            clearLocalOverride,
        }),
        [
            checkExperiment,
            clearLocalOverride,
            activeExperiments,
            getEnabledFlags,
            getExperiment,
            isExperimentEnabled,
            loading,
            enabled,
            identity,
            resolvedIdentity,
            activeOverrides,
            setLocalOverride,
        ],
    )

    return <ExperimentsContext.Provider value={value}>{children}</ExperimentsContext.Provider>
}

export function useExperiments() {
    return useContext(ExperimentsContext)
}

export type { ClientExperimentKey, KnownClientExperimentKey } from '@app/providers/experiments/constants'
export { CLIENT_EXPERIMENTS, isKnownClientExperimentKey, KNOWN_CLIENT_EXPERIMENT_KEYS } from '@app/providers/experiments/constants'
