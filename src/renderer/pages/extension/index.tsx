import React, { useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'
import { useLocation, useParams } from 'react-router'
import semver from 'semver'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useModalContext } from '@app/providers/modal'
import {
    type AddonTypeFilter,
    buildAddonImagePath,
    checkAddonVersionSupported,
    createWhitelistedAddonNames,
    defaultOrder,
    filterAndSortAddons,
    getUniqueAddonCreators,
    getUniqueAddonTags,
    isAddonWhitelisted,
    readEnabledAddonsFirst,
    saveEnabledAddonsFirst,
    type SortKey,
    useDebouncedValue,
} from '@pages/extension/model/addonCatalog'
import {
    assignAddonCategory,
    createAddonCategory,
    deleteAddonCategory,
    EMPTY_ADDON_ORGANIZATION,
    normalizeAddonOrganization,
    setAddonFavorite,
} from '@pages/extension/model/addonOrganization'
import { resetMetadataPreference } from '@pages/extension/model/addonProjectPreferences'
import { getStoreUpdates, updateStoreAddons, useAddonUpdateProgress } from '@pages/extension/model/storeUpdates'
import { clearAddonFilesCache } from '@pages/extension/route/extBox/hooks'
import ExtensionView from '@pages/extension/route/extensionview'
import AddonProjectEditor from '@pages/extension/ui/AddonProjectEditor'
import EnableAddonModal from '@pages/extension/ui/EnableAddonModal'
import ExtensionSidebar from '@pages/extension/ui/ExtensionSidebar'
import ThemeNotFound from '@pages/extension/ui/ThemeNotFound'
import PageLayout from '@widgets/layout/PageLayout'
import GetAddonWhitelistQuery from '@entities/addon/api/getAddonWhitelist.query'
import GetStoreAddonsQuery from '@entities/addon/api/getStoreAddons.query'
import {
    AddonStoreSubmitError,
    fetchInstalledStoreAddonUpdates,
    fetchOwnStoreAddons,
    fetchStoreAddonUpdates,
    getInstalledStoreAddonUpdatesKey,
    persistAddonPreview,
    persistAddonStoreLink,
    promoteAddonRelease,
    submitAddonForStore,
} from '@entities/addon/api/storeAddons'
import { isAddonAuthor, isRestrictedLegacyAddon, openLegacyAddonMigrationNews } from '@entities/addon/lib/legacyAddonRestrictions'
import { normalizeStoreAddonChangelogMarkdown } from '@entities/addon/lib/storeAddonChangelog'
import { buildStoreAddonMetrics } from '@entities/addon/lib/storeAddonMetrics'
import { useAddonRecovery } from '@entities/addon/lib/useAddonRecovery'
import { useLegacyAddonMigrationModal } from '@entities/addon/lib/useLegacyAddonMigrationModal'
import userContext from '@entities/user/model/context'
import apolloClient from '@shared/api/apolloClient'
import OutgoingGatewayEvents from '@shared/api/socket/enums/outgoingGatewayEvents'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import Loader from '@shared/ui/PSUI/Loader'
import toast from '@shared/ui/toast'

import * as extensionStylesV2 from '@pages/extension/extension.module.scss'

import type { AddonProject } from '@common/addons/project'
import type { DesktopAddonOrganization } from '@common/desktopApi/contract'
import type Addon from '@entities/addon/model/addon.interface'
import type { AddonWhitelistItem } from '@entities/addon/model/addonWhitelist.interface'
import type { StoreAddon, StoreAddonRelease, StoreAddonsPayload, StoreAddonVisibility } from '@entities/addon/model/storeAddon.interface'

type StoreAddonsQuery = {
    getStoreAddons: StoreAddonsPayload
}

const REPUBLISH_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000
const ADDON_UPDATES_TOAST_ID = 'addon-updates'
const getUntrustedAddonWarningKey = (addon: Addon) => `untrusted-addon-warning:${encodeURIComponent(addon.directoryName)}`

function normalizeChangelogInput(value: string): string {
    return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
}

function isGithubUrl(value: string): boolean {
    const trimmed = value.trim()
    if (!trimmed) return false

    try {
        const url = new URL(trimmed)
        return (url.protocol === 'http:' || url.protocol === 'https:') && ['github.com', 'www.github.com'].includes(url.hostname.toLowerCase())
    } catch {
        return false
    }
}

function getStoreAddonReleaseTimestamp(release: StoreAddonRelease | null | undefined): number {
    if (!release) {
        return 0
    }

    const timestamp = new Date(release.updatedAt || release.createdAt).getTime()
    return Number.isFinite(timestamp) ? timestamp : 0
}

function getStoreAddonDisplayRelease(addon: StoreAddon | null | undefined): StoreAddonRelease | null {
    if (!addon) {
        return null
    }

    if (addon.currentRelease) {
        return addon.currentRelease
    }

    const releases = Array.isArray(addon.releases) ? addon.releases : []
    if (!releases.length) {
        return null
    }

    return [...releases].sort((a, b) => getStoreAddonReleaseTimestamp(b) - getStoreAddonReleaseTimestamp(a))[0] ?? null
}

function withDisplayRelease(addon: StoreAddon): StoreAddon {
    const release = getStoreAddonDisplayRelease(addon)
    if (!release || addon.currentRelease?.id === release.id) {
        return addon
    }

    return {
        ...addon,
        currentRelease: release,
    }
}

function findMatchingStoreAddon(addon: Addon | null | undefined, candidates: StoreAddon[]): StoreAddon | null {
    if (!addon) {
        return null
    }

    const linkedAddonId = addon.storeAddonId?.trim()
    if (linkedAddonId) {
        const linkedAddon = candidates.find(candidate => candidate.id === linkedAddonId)
        if (linkedAddon) {
            return withDisplayRelease(linkedAddon)
        }
    }

    const addonName = addon.name.trim().toLowerCase()
    const addonVersion = addon.version?.trim().toLowerCase()
    const matches = candidates
        .filter(candidate => candidate.type === addon.type && candidate.name.trim().toLowerCase() === addonName)
        .map(withDisplayRelease)

    return (
        matches.find(candidate => candidate.currentRelease?.version.trim().toLowerCase() === addonVersion) ||
        matches.sort((a, b) => getStoreAddonReleaseTimestamp(b.currentRelease) - getStoreAddonReleaseTimestamp(a.currentRelease))[0] ||
        null
    )
}

function readEnabledScriptsState(rawValue: unknown): string[] {
    if (typeof rawValue === 'string') {
        return rawValue
            .split(',')
            .map(entry => entry.trim())
            .filter(Boolean)
    }

    return Array.isArray(rawValue) ? rawValue.map(entry => String(entry || '').trim()).filter(Boolean) : []
}

function buildEnabledAddonKeys(theme: string, scripts: string[]): Set<string> {
    const next = new Set<string>()

    if (theme && theme !== 'Default') {
        next.add(theme)
    }

    scripts.forEach(script => {
        if (script) {
            next.add(script)
        }
    })

    return next
}

export default function ExtensionPage() {
    const addonRecovery = useAddonRecovery()
    const { i18n, t } = useTranslation()
    const { addons, setAddons, musicVersion, user, emitGateway } = useContext(userContext)
    const { getExperiment, isExperimentEnabled, loading: experimentsLoading, localOverrides } = useExperiments()
    const { Modals, openModal, isModalOpen, setModalState } = useModalContext()
    const { contactId } = useParams()
    const location = useLocation()
    const [currentTheme, setCurrentTheme] = useState<string>('Default')
    const [enabledScripts, setEnabledScripts] = useState<string[]>([])
    const [addonOrganization, setAddonOrganization] = useState<DesktopAddonOrganization>(EMPTY_ADDON_ORGANIZATION)
    const addonOrganizationRef = useRef(addonOrganization)
    const [searchQuery, setSearchQuery] = useState('')
    const debouncedSearchQuery = useDebouncedValue(searchQuery.toLowerCase(), 250)

    const [selectedAddonId, setSelectedAddonId] = useState<string | null>(null)
    const [project, setProject] = useState<(AddonProject & { addonDirectoryName?: string }) | null>(null)
    const [projectDirty, setProjectDirty] = useState(false)
    const [projectSaving, setProjectSaving] = useState(false)
    const [pendingProjectClose, setPendingProjectClose] = useState<{ directoryName?: string; resetLink?: boolean } | null>(null)
    const closeProject = useCallback(
        async (directoryName?: string, resetLink = false) => {
            if (project && resetLink) {
                setProjectSaving(true)
                try {
                    await desktopApi.addons.projects.resetLink(project.id)
                    if (project.addonDirectoryName) resetMetadataPreference(project.addonDirectoryName)
                } catch (error) {
                    console.error('[AddonProject] failed to reset project link', error)
                    toast.custom('error', t('common.errorTitle'), t('extensions.project.resetLinkError'))
                    setProjectSaving(false)
                    setPendingProjectClose(null)
                    return
                }
            }
            if (project) void desktopApi.addons.projects.close(project.id).catch(() => undefined)
            setProject(null)
            setProjectDirty(false)
            setProjectSaving(false)
            setPendingProjectClose(null)
            if (directoryName) setSelectedAddonId(directoryName)
        },
        [project, t],
    )
    const requestCloseProject = useCallback(
        (directoryName?: string, resetLink = false) => {
            if (projectSaving) return
            if (projectDirty) setPendingProjectClose({ directoryName, resetLink })
            else void closeProject(directoryName, resetLink)
        },
        [closeProject, projectDirty, projectSaving],
    )
    const openingProject = useRef(false)
    const handleOpenProject = async (addon?: Addon, linkedOnly = false): Promise<boolean> => {
        if (openingProject.current) return false
        if (project) return true
        openingProject.current = true
        try {
            const opened = await desktopApi.addons.projects.open(addon ? { directoryName: addon.directoryName, linkedOnly } : undefined)
            if (opened) {
                const manifest = JSON.parse(await desktopApi.addons.projects.readText(opened.id, 'manifest'))
                const matchingAddon = addon ?? addons.find(candidate => candidate.id === manifest.id)
                setProject({ ...opened, addonDirectoryName: matchingAddon?.directoryName })
                if (matchingAddon) setSelectedAddonId(matchingAddon.directoryName)
                return true
            }
            return false
        } catch (error) {
            console.error('[AddonProject] failed to open project', error)
            toast.custom(
                'error',
                t('common.errorTitle'),
                t(
                    String(error).includes('ADDON_PROJECT_ID_MISMATCH')
                        ? 'extensions.project.wrongAddon'
                        : String(error).includes('UNSUPPORTED_ADDON_PROJECT_CONFIG')
                          ? 'extensions.project.unsupportedConfig'
                          : 'extensions.project.openError',
                ),
            )
            return false
        } finally {
            openingProject.current = false
        }
    }
    const [isLoaded, setIsLoaded] = useState(false)
    const [modalOpen, setModalOpen] = useState(false)
    const [modalAddon, setModalAddon] = useState<Addon | null>(null)
    const [addonWhitelist, setAddonWhitelist] = useState<AddonWhitelistItem[]>([])
    const [storePublications, setStorePublications] = useState<StoreAddon[]>([])
    const ownPublicationsRequestRef = useRef(0)
    const [installedStoreUpdates, setInstalledStoreUpdates] = useState<StoreAddon[]>([])
    const [storeRefreshVersion, setStoreRefreshVersion] = useState(0)
    const installedStoreRefreshRef = useRef(0)
    const storeChannelsRefreshRef = useRef(0)
    const [storeChannelReleases, setStoreChannelReleases] = useState<Partial<Record<'stable' | 'dev', StoreAddon>>>({})
    const [storeChannelLoading, setStoreChannelLoading] = useState(false)
    const [storeCatalog, setStoreCatalog] = useState<StoreAddon[]>([])
    const [relationStoreAddons, setRelationStoreAddons] = useState<StoreAddon[]>([])
    const [relationsLoading, setRelationsLoading] = useState(false)
    const [relationsLoadFailed, setRelationsLoadFailed] = useState(false)
    const [relationsRefreshVersion, setRelationsRefreshVersion] = useState(0)
    const [dependencyInstallBusy, setDependencyInstallBusy] = useState(false)
    const dependencyInstallBusyRef = useRef(false)
    const addonRelationsEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.ClientAddonRelations, false)
    const [storeCatalogLoaded, setStoreCatalogLoaded] = useState(false)
    const [publicationBusy, setPublicationBusy] = useState(false)
    const [publicationChangelogText, setPublicationChangelogText] = useState('')
    const [publicationGithubUrlText, setPublicationGithubUrlText] = useState('')
    const [storeUpdateBusy, setStoreUpdateBusy] = useState(false)
    const updateProgress = useAddonUpdateProgress()
    const updatesDisabled = storeUpdateBusy || dependencyInstallBusy || projectSaving || projectDirty
    const publicationSubmitBusyRef = useRef(false)

    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc')
    const [enabledAddonsFirst, setEnabledAddonsFirst] = useState(readEnabledAddonsFirst)

    const [sort, setSort] = useState<SortKey>('type')
    const [type, setType] = useState<AddonTypeFilter>('all')
    const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set())
    const [selectedCreators, setSelectedCreators] = useState<Set<string>>(new Set())
    const fallbackAddonImage = staticAsset('assets/images/no_themeImage.png')
    const loadedRef = useRef(false)

    useEffect(() => {
        const next = normalizeAddonOrganization(addonOrganization, addons)
        if (JSON.stringify(next) === JSON.stringify(addonOrganization)) return
        addonOrganizationRef.current = next
        setAddonOrganization(next)
    }, [addonOrganization, addons])

    const commitAddonOrganization = useCallback(
        (update: (current: DesktopAddonOrganization) => DesktopAddonOrganization) => {
            const previous = addonOrganizationRef.current
            const next = update(previous)
            if (next === previous) return false

            addonOrganizationRef.current = next
            setAddonOrganization(next)
            void desktopApi.addons.saveOrganization(next).catch(error => {
                console.error('[Addons] failed to save sidebar organization', error)
                if (addonOrganizationRef.current === next) {
                    addonOrganizationRef.current = previous
                    setAddonOrganization(previous)
                }
                toast.custom('error', t('common.oopsTitle'), t('extensions.organization.saveFailed'))
            })
            return true
        },
        [t],
    )
    const requestedAddonId = useMemo(() => {
        const stateAddon = (location.state as { theme?: Addon } | null)?.theme
        const raw = stateAddon?.directoryName ?? stateAddon?.name ?? contactId
        if (!raw) return null
        try {
            return decodeURIComponent(raw)
        } catch {
            return raw
        }
    }, [contactId, location.state])

    useEffect(() => {
        const init = async () => {
            try {
                await loadAddons()
                loadedRef.current = true
                setIsLoaded(true)
            } catch (e) {
                console.error(t('extensions.initError'), e)
                toast.custom('error', t('common.oopsTitle'), t('extensions.loadFailed'))
                setIsLoaded(true)
            }
        }
        if (!loadedRef.current) {
            init()
        }
    }, [])

    useEffect(() => {
        const fetchAddonWhitelist = async () => {
            try {
                const res = await apolloClient.query<{ getAddonWhitelist: AddonWhitelistItem[] }>({
                    query: GetAddonWhitelistQuery,
                    fetchPolicy: 'no-cache',
                })
                if (Array.isArray(res.data?.getAddonWhitelist)) {
                    setAddonWhitelist(res.data.getAddonWhitelist)
                }
            } catch (error) {
                console.error(t('extensions.whitelistLoadError'), error)
            }
        }

        fetchAddonWhitelist()
    }, [])

    const installedStoreRequestKey = useMemo(() => getInstalledStoreAddonUpdatesKey(addons), [addons])
    const requestInstalledStoreUpdates = useEffectEvent((force: boolean) => fetchInstalledStoreAddonUpdates(addons, { force }))

    useEffect(() => {
        setInstalledStoreUpdates([])
    }, [user?.id])

    useEffect(() => {
        let active = true
        if (!user?.id || user.id === '-1') return

        const force = installedStoreRefreshRef.current !== storeRefreshVersion
        installedStoreRefreshRef.current = storeRefreshVersion
        void requestInstalledStoreUpdates(force)
            .then(updates => {
                if (active) setInstalledStoreUpdates(updates)
            })
            .catch(error => console.error('[ExtensionPage] failed to load channel updates', error))
        return () => {
            active = false
        }
    }, [installedStoreRequestKey, storeRefreshVersion, user?.id])

    const refreshOwnPublications = useCallback(
        async (force = false) => {
            const requestId = ++ownPublicationsRequestRef.current
            if (!user?.id || user.id === '-1') {
                setStorePublications([])
                return
            }

            try {
                const ownAddons = await fetchOwnStoreAddons({ force })
                if (requestId === ownPublicationsRequestRef.current) setStorePublications(ownAddons)
            } catch (error) {
                console.error('[ExtensionPage] failed to load own store addons', error)
                if (requestId === ownPublicationsRequestRef.current) setStorePublications([])
            }
        },
        [user?.id],
    )

    useEffect(() => {
        void refreshOwnPublications()
        return () => {
            ownPublicationsRequestRef.current += 1
        }
    }, [refreshOwnPublications])

    useEffect(() => {
        let active = true

        const loadStoreCatalog = async () => {
            try {
                const response = await apolloClient.query<StoreAddonsQuery>({
                    query: GetStoreAddonsQuery,
                    variables: {
                        page: 1,
                        pageSize: 100,
                    },
                    fetchPolicy: 'no-cache',
                })

                if (!active) return
                setStoreCatalog(Array.isArray(response.data?.getStoreAddons?.addons) ? response.data.getStoreAddons.addons : [])
            } catch (error) {
                console.error('[ExtensionPage] failed to load store catalog', error)
                if (active) {
                    setStoreCatalog([])
                }
            } finally {
                if (active) {
                    setStoreCatalogLoaded(true)
                }
            }
        }

        void loadStoreCatalog()

        return () => {
            active = false
        }
    }, [])

    const loadAddons = useCallback(
        async (_force = false): Promise<Addon[]> => {
            try {
                const [result, snapshot] = await Promise.all([desktopApi.addons.list(), desktopApi.settings.getSnapshot()])
                const fetchedAddons: Addon[] = Array.isArray(result) ? result : []
                const filtered = fetchedAddons.filter(a => a.name !== 'Default')
                setAddons(filtered)
                setCurrentTheme(String(snapshot.addons.theme || 'Default'))
                setEnabledScripts(readEnabledScriptsState(snapshot.addons.scripts))
                const nextOrganization = normalizeAddonOrganization(snapshot.addons.organization, filtered)
                addonOrganizationRef.current = nextOrganization
                setAddonOrganization(nextOrganization)
                return filtered
            } catch (error) {
                console.error(t('extensions.loadError'), error)
                throw error
            }
        },
        [setAddons, t],
    )

    const sendStoreAddonMetrics = useCallback(
        (nextTheme: string, nextEnabledScripts: string[]) => {
            const metrics = buildStoreAddonMetrics(addons, nextTheme, nextEnabledScripts)
            console.log('[AddonMetrics] send on addon toggle', metrics)
            emitGateway(OutgoingGatewayEvents.SEND_METRICS, {
                addons: metrics,
            })
        },
        [addons, emitGateway],
    )

    const relationLabels = useMemo(() => {
        const labels: Record<string, string> = {}

        addons.forEach(addon => {
            const ids = [addon.id, addon.storeAddonId].map(value => String(value || '').trim()).filter(Boolean)
            ids.forEach(id => {
                labels[id] = addon.name
            })
        })

        relationStoreAddons.concat(storeCatalog).forEach(addon => {
            const ids = [addon.id, addon.currentRelease?.metadataId].map(id => String(id || '').trim()).filter(Boolean)
            ids.forEach(id => {
                if (!labels[id]) labels[id] = addon.name
            })
        })

        return labels
    }, [addons, relationStoreAddons, storeCatalog])

    const installedRelationAddons = useMemo(() => {
        const entries = new Map<string, Addon>()

        addons.forEach(addon => {
            const ids = [addon.id, addon.storeAddonId].map(value => String(value || '').trim()).filter(Boolean)
            ids.forEach(id => entries.set(id, addon))
        })

        return entries
    }, [addons])

    const getMissingDependencyLabels = useCallback(
        (addon: Addon): string[] => {
            const dependencyIds = Array.isArray(addon.dependencies) ? addon.dependencies.map(value => String(value || '').trim()).filter(Boolean) : []

            return dependencyIds
                .filter(dependencyId => {
                    const dependencyAddon = installedRelationAddons.get(dependencyId)
                    if (!dependencyAddon) {
                        return true
                    }

                    return addon.type === 'theme' && dependencyAddon.type === 'theme' && dependencyAddon.directoryName !== addon.directoryName
                })
                .map(dependencyId => relationLabels[dependencyId] || dependencyId)
        },
        [installedRelationAddons, relationLabels],
    )

    const getActiveConflictLabels = useCallback(
        (addon: Addon, availableAddons: Addon[] = addons): string[] => {
            const addonConflictIds = new Set(
                Array.isArray(addon.conflictsWith) ? addon.conflictsWith.map(value => String(value || '').trim()).filter(Boolean) : [],
            )
            const addonIdentifiers = new Set([addon.id, addon.storeAddonId].map(value => String(value || '').trim()).filter(Boolean))

            return availableAddons
                .filter(candidate => {
                    if (!candidate.enabled || candidate.directoryName === addon.directoryName) {
                        return false
                    }

                    const candidateIdentifiers = [candidate.id, candidate.storeAddonId].map(value => String(value || '').trim()).filter(Boolean)
                    const candidateConflictIds = Array.isArray(candidate.conflictsWith)
                        ? candidate.conflictsWith.map(value => String(value || '').trim()).filter(Boolean)
                        : []

                    return (
                        candidateIdentifiers.some(identifier => addonConflictIds.has(identifier)) ||
                        candidateConflictIds.some(conflictId => addonIdentifiers.has(conflictId))
                    )
                })
                .map(candidate => candidate.name)
        },
        [addons],
    )

    const getDependentAddonLabels = useCallback(
        (addon: Addon, availableAddons: Addon[] = addons): string[] => {
            const addonIdentifiers = new Set(
                [addon.directoryName, addon.name, addon.id, addon.storeAddonId]
                    .map(value => String(value || '').trim())
                    .filter(Boolean)
                    .flatMap(value => [value, value.toLowerCase()]),
            )

            return availableAddons
                .filter(candidate => {
                    if (!candidate.enabled || candidate.directoryName === addon.directoryName) {
                        return false
                    }

                    return (candidate.dependencies || [])
                        .map(value => String(value || '').trim())
                        .filter(Boolean)
                        .some(dependencyId => addonIdentifiers.has(dependencyId) || addonIdentifiers.has(dependencyId.toLowerCase()))
                })
                .map(candidate => candidate.name)
        },
        [addons],
    )

    const handleCheckboxChange = useCallback(
        async (addon: Addon, newChecked: boolean, showToast: boolean = true) => {
            const previousTheme = currentTheme || 'Default'
            const previousScripts = [...enabledScripts]
            const previousEnabledKeys = buildEnabledAddonKeys(previousTheme, previousScripts)

            const result = (await desktopApi.addons.setEnabled({
                directoryName: addon.directoryName,
                enabled: newChecked,
            })) as {
                addons?: Addon[]
                reason?: string
                resolvedDirectory?: string
                scripts?: unknown[]
                success?: boolean
                theme?: string
            }
            if (!result?.success) {
                throw new Error(result?.reason || 'SET_ADDON_ENABLED_FAILED')
            }

            const refreshedAddons = Array.isArray(result.addons)
                ? (result.addons as Addon[]).filter(a => a.name !== 'Default')
                : await loadAddons(true)
            const resolvedDirectory = result.resolvedDirectory ?? addon.directoryName
            const resolvedAddon = refreshedAddons.find(item => item.directoryName === resolvedDirectory) ?? addon
            setAddons(refreshedAddons)

            const enabledStateSnapshot =
                typeof result.theme !== 'string' || !Array.isArray(result.scripts) ? await desktopApi.settings.getSnapshot() : null
            const nextTheme = typeof result.theme === 'string' ? result.theme : String(enabledStateSnapshot?.addons.theme || 'Default')
            const nextEnabledScripts = Array.isArray(result.scripts)
                ? readEnabledScriptsState(result.scripts)
                : readEnabledScriptsState(enabledStateSnapshot?.addons.scripts)
            setCurrentTheme(nextTheme)
            setEnabledScripts(nextEnabledScripts)
            const nextEnabledKeys = buildEnabledAddonKeys(nextTheme, nextEnabledScripts)
            const resolvedEnabled = resolvedAddon.type === 'theme' ? nextTheme === resolvedDirectory : nextEnabledScripts.includes(resolvedDirectory)

            sendStoreAddonMetrics(nextTheme, nextEnabledScripts)

            if (showToast) {
                const targetKeys = new Set([addon.directoryName, resolvedDirectory])
                const autoEnabled = Array.from(nextEnabledKeys).filter(key => !previousEnabledKeys.has(key) && !targetKeys.has(key))
                const autoDisabled = Array.from(previousEnabledKeys).filter(key => !nextEnabledKeys.has(key) && !targetKeys.has(key))
                const disabledAddonIdentifiers = new Set(
                    [...targetKeys, addon.name, addon.id, resolvedAddon.id, resolvedAddon.storeAddonId]
                        .map(value => String(value || '').trim())
                        .filter(Boolean)
                        .flatMap(value => [value, value.toLowerCase()]),
                )
                const autoDisabledAddons = addons.filter(candidate => autoDisabled.includes(candidate.directoryName))
                const dependentAutoDisabledAddons = !newChecked
                    ? autoDisabledAddons.filter(candidate =>
                          (candidate.dependencies || [])
                              .map(value => String(value || '').trim())
                              .filter(Boolean)
                              .some(
                                  dependencyId =>
                                      disabledAddonIdentifiers.has(dependencyId) || disabledAddonIdentifiers.has(dependencyId.toLowerCase()),
                              ),
                      )
                    : []
                const dependentAutoDisabledKeys = new Set(dependentAutoDisabledAddons.map(candidate => candidate.directoryName))
                const remainingAutoDisabledLabels = autoDisabled
                    .filter(key => !dependentAutoDisabledKeys.has(key))
                    .map(key => relationLabels[key] || key)
                const relationMessages = addonRelationsEnabled
                    ? [
                          autoEnabled.length
                              ? t('extensions.relations.autoEnabled', {
                                    value: autoEnabled.map(key => relationLabels[key] || key).join(', '),
                                })
                              : '',
                          dependentAutoDisabledAddons.length
                              ? t('extensions.relations.autoDisabledDependents', {
                                    dependency: addon.name,
                                    value: dependentAutoDisabledAddons.map(item => item.name).join(', '),
                                })
                              : '',
                          remainingAutoDisabledLabels.length
                              ? t('extensions.relations.autoDisabled', {
                                    value: remainingAutoDisabledLabels.join(', '),
                                })
                              : '',
                      ].filter(Boolean)
                    : []
                const toastId = `addon-toggle:${addon.directoryName}:${newChecked ? 'enable' : 'disable'}`

                if (newChecked && !resolvedEnabled) {
                    const missingDependencyLabels = addonRelationsEnabled ? getMissingDependencyLabels(resolvedAddon) : []
                    const activeConflictLabels = addonRelationsEnabled ? getActiveConflictLabels(resolvedAddon, refreshedAddons) : []
                    const blockingMessages = [
                        missingDependencyLabels.length
                            ? t('extensions.relations.blockedByDependencies', {
                                  value: missingDependencyLabels.join(', '),
                              })
                            : '',
                        activeConflictLabels.length
                            ? t('extensions.relations.blockedByConflicts', {
                                  value: activeConflictLabels.join(', '),
                              })
                            : '',
                    ].filter(Boolean)

                    toast.custom(
                        'error',
                        t('common.errorTitle'),
                        [t('extensions.relations.enableBlockedResolved', { name: addon.name }), ...blockingMessages, ...relationMessages].join('\n'),
                        { id: toastId },
                    )
                } else if (!newChecked && resolvedEnabled) {
                    const dependentAddonLabels = addonRelationsEnabled ? getDependentAddonLabels(resolvedAddon, refreshedAddons) : []
                    const blockingMessages = [
                        dependentAddonLabels.length
                            ? t('extensions.relations.disableBlockedByDependents', {
                                  value: dependentAddonLabels.join(', '),
                              })
                            : t('extensions.relations.disableBlockedResolved', { name: addon.name }),
                        ...relationMessages,
                    ].filter(Boolean)

                    toast.custom('error', t('common.errorTitle'), blockingMessages.join('\n'), { id: toastId })
                } else if (resolvedAddon.type === 'theme') {
                    toast.custom(
                        newChecked ? 'success' : 'info',
                        newChecked ? t('extensions.themeActivated') : t('extensions.themeDeactivated'),
                        [
                            newChecked ? t('extensions.themeActivatedMessage', { name: addon.name }) : t('extensions.themeDeactivatedMessage'),
                            ...relationMessages,
                        ].join('\n'),
                        { id: toastId },
                    )
                } else {
                    toast.custom(
                        newChecked ? 'success' : 'info',
                        newChecked ? t('extensions.scriptEnabled') : t('extensions.scriptDisabled'),
                        [
                            newChecked
                                ? t('extensions.scriptEnabledMessage', { name: addon.name })
                                : t('extensions.scriptDisabledMessage', { name: addon.name }),
                            ...relationMessages,
                        ].join('\n'),
                        { id: toastId },
                    )
                }
            }
        },
        [
            addonRelationsEnabled,
            currentTheme,
            enabledScripts,
            getActiveConflictLabels,
            getDependentAddonLabels,
            getMissingDependencyLabels,
            loadAddons,
            relationLabels,
            sendStoreAddonMetrics,
            setAddons,
            t,
        ],
    )

    const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        setSearchQuery(e.target.value)
    }, [])

    const handleSortChange = useCallback(
        (option: SortKey) => {
            if (option === sort) {
                setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'))
            } else {
                setSort(option)
                setSortOrder(defaultOrder[option])
            }
        },
        [sort],
    )

    const uniqueTags = useMemo(() => getUniqueAddonTags(addons), [addons])
    const uniqueCreators = useMemo(() => getUniqueAddonCreators(addons), [addons])
    const prioritizedAddonKeys = useMemo(
        () => (enabledAddonsFirst ? buildEnabledAddonKeys(currentTheme, enabledScripts) : undefined),
        [currentTheme, enabledAddonsFirst, enabledScripts],
    )

    const handleEnabledAddonsFirstChange = useCallback((enabled: boolean) => {
        setEnabledAddonsFirst(enabled)
        saveEnabledAddonsFirst(enabled)
    }, [])

    const mergedAddons = useMemo(
        () =>
            filterAndSortAddons({
                addons,
                enabledAddonKeys: prioritizedAddonKeys,
                type,
                selectedTags,
                selectedCreators,
                searchQuery: debouncedSearchQuery,
                sort,
                sortOrder,
            }),
        [addons, debouncedSearchQuery, prioritizedAddonKeys, selectedCreators, selectedTags, sort, sortOrder, type],
    )

    const requestedAddonExists = useMemo(
        () => !!requestedAddonId && mergedAddons.some(addon => addon.directoryName === requestedAddonId || addon.name === requestedAddonId),
        [mergedAddons, requestedAddonId],
    )

    useEffect(() => {
        if (!selectedAddonId) {
            const activeAddon = mergedAddons.find(addon =>
                addon.type === 'theme' ? addon.directoryName === currentTheme : enabledScripts.includes(addon.directoryName),
            )
            if (!requestedAddonExists) {
                setSelectedAddonId((activeAddon || mergedAddons[0])?.directoryName || null)
            }
        }
    }, [currentTheme, enabledScripts, mergedAddons, requestedAddonExists, selectedAddonId])

    useEffect(() => {
        if (!requestedAddonId || !mergedAddons.length) return
        const matched = mergedAddons.find(addon => addon.directoryName === requestedAddonId || addon.name === requestedAddonId)
        if (!matched) return

        setSelectedAddonId(prevSelectedAddonId => {
            if (prevSelectedAddonId === matched.directoryName) return prevSelectedAddonId
            return matched.directoryName
        })
    }, [mergedAddons, requestedAddonId])

    useEffect(() => {
        if (selectedAddonId && !mergedAddons.some(addon => addon.directoryName === selectedAddonId)) {
            if (requestedAddonExists && requestedAddonId) {
                const matched = mergedAddons.find(addon => addon.directoryName === requestedAddonId || addon.name === requestedAddonId)
                setSelectedAddonId(matched?.directoryName || mergedAddons[0]?.directoryName || null)
            } else {
                setSelectedAddonId(mergedAddons[0]?.directoryName || null)
            }
        }
    }, [mergedAddons, requestedAddonExists, requestedAddonId, selectedAddonId])

    const handleAddonClick = useCallback(
        (addon: Addon) => {
            if (project && project.addonDirectoryName !== addon.directoryName) {
                requestCloseProject(addon.directoryName)
                return
            }
            setSelectedAddonId(addon.directoryName)
        },
        [project, requestCloseProject],
    )

    const getImagePath = useCallback((addon: Addon) => buildAddonImagePath(addon, fallbackAddonImage), [fallbackAddonImage])

    const handleReloadAddons = useCallback(async () => {
        try {
            clearAddonFilesCache()
            desktopApi.addons.refreshClients()
            await loadAddons(true)
            setStoreRefreshVersion(version => version + 1)
            setSelectedAddonId(null)
            toast.custom('success', t('common.doneTitle'), t('extensions.reloadSuccess'))
        } catch (e) {
            console.error(e)
            toast.custom('error', t('common.oopsTitle'), t('extensions.reloadFailed'))
        }
    }, [loadAddons, t])

    const handleOpenAddonsDirectory = useCallback(() => {
        desktopApi.addons.openRootDirectory()
    }, [])

    const handleCreateNewAddon = useCallback(() => {
        desktopApi.addons.createNew().then(async response => {
            const res = response as { canceled?: boolean; error?: string; name?: string; success?: boolean }
            if (res?.success) {
                toast.custom('success', t('extensions.addonCreatedTitle'), t('extensions.addonCreatedMessage', { name: res.name }))
                return
            }

            if (!res?.canceled) {
                toast.custom('error', t('common.oopsTitle'), res?.error || t('extensions.addonCreateFailed'))
            }
        })
    }, [t])

    const handleCreateCategory = useCallback(
        (name: string) => {
            const created = commitAddonOrganization(current => createAddonCategory(current, name))
            if (!created) {
                toast.custom('error', t('common.oopsTitle'), t('extensions.organization.categoryInvalid'))
            }
            return created
        },
        [commitAddonOrganization, t],
    )

    const handleDeleteCategory = useCallback(
        (categoryId: string, categoryName: string) => {
            setModalState(Modals.BASIC_CONFIRMATION, {
                title: t('extensions.organization.deleteCategoryTitle'),
                description: t('extensions.organization.deleteCategoryConfirm', { name: categoryName }),
                confirmLabel: t('modals.basicConfirmation.delete'),
                confirmVariant: 'danger',
                onConfirm: () => {
                    commitAddonOrganization(current => deleteAddonCategory(current, categoryId))
                },
            })
            openModal(Modals.BASIC_CONFIRMATION)
        },
        [Modals.BASIC_CONFIRMATION, commitAddonOrganization, openModal, setModalState, t],
    )

    const handleSetAddonFavorite = useCallback(
        (addon: Addon, favorite: boolean) => {
            commitAddonOrganization(current => setAddonFavorite(current, addon.id, favorite))
        },
        [commitAddonOrganization],
    )

    const handleAssignAddonCategory = useCallback(
        (addon: Addon, categoryId: string | null) => {
            commitAddonOrganization(current => assignAddonCategory(current, addon.id, categoryId))
        },
        [commitAddonOrganization],
    )

    const handleMoveAddon = useCallback(
        (addon: Addon, categoryId: string | null, favorite: boolean) => {
            commitAddonOrganization(current => assignAddonCategory(setAddonFavorite(current, addon.id, favorite), addon.id, categoryId))
        },
        [commitAddonOrganization],
    )

    const selectedAddon = useMemo(() => mergedAddons.find(a => a.directoryName === selectedAddonId) || null, [mergedAddons, selectedAddonId])
    const selectedStoreAddonId = selectedAddon?.installSource === 'store' ? selectedAddon.storeAddonId?.trim() : undefined
    const relationIdsKey = JSON.stringify(
        addonRelationsEnabled
            ? Array.from(
                  new Set([...(selectedAddon?.dependencies || []), ...(selectedAddon?.conflictsWith || [])].map(id => id.trim()).filter(Boolean)),
              ).sort()
            : [],
    )
    const relationReleaseChannel = selectedAddon?.storeReleaseChannel ?? 'stable'

    useEffect(() => {
        const ids = JSON.parse(relationIdsKey) as string[]
        setRelationStoreAddons([])
        setRelationsLoadFailed(false)
        if (!ids.length || !user?.id || user.id === '-1') {
            setRelationsLoading(false)
            return
        }

        let active = true
        setRelationsLoading(true)
        void fetchStoreAddonUpdates(ids, relationReleaseChannel, false, { force: relationsRefreshVersion > 0, resolveMetadataIds: true })
            .then(result => {
                if (active) setRelationStoreAddons(result)
            })
            .catch(error => {
                console.error('[ExtensionPage] failed to load addon relations', error)
                if (active) setRelationsLoadFailed(true)
            })
            .finally(() => {
                if (active) setRelationsLoading(false)
            })

        return () => {
            active = false
        }
    }, [relationIdsKey, relationReleaseChannel, relationsRefreshVersion, user?.id])

    const installableDependencies = Array.from(new Set((selectedAddon?.dependencies || []).map(id => id.trim()).filter(Boolean)))
        .filter(id => !installedRelationAddons.has(id))
        .map(id => relationStoreAddons.find(item => item.id === id) || relationStoreAddons.find(item => item.currentRelease?.metadataId === id))
        .filter((item): item is StoreAddon => item?.currentRelease?.status === 'accepted' && Boolean(item.currentRelease.downloadUrl))

    const handleInstallDependencies = async (dependencyId?: string) => {
        if (dependencyInstallBusyRef.current || updateProgress || relationsLoading) return
        const targets = Array.from(
            new Map(
                installableDependencies
                    .filter(item => !dependencyId || item.id === dependencyId || item.currentRelease?.metadataId === dependencyId)
                    .map(item => [item.id, item]),
            ).values(),
        )
        if (!targets.length) return

        dependencyInstallBusyRef.current = true
        setDependencyInstallBusy(true)
        const toastId = toast.custom('loading', t('extensions.relations.installDependencies'), t('common.pleaseWait'))
        let installingName = ''
        try {
            for (const target of targets) {
                installingName = target.name
                const result = (await desktopApi.addons.installStore({
                    id: target.id,
                    title: target.name,
                    openAfterInstall: false,
                    releaseChannel: relationReleaseChannel,
                    legacyAddonRestrictionsOverrideGroup: localOverrides[CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions]?.group,
                })) as { success?: boolean; reason?: string }
                if (!result?.success) throw new Error(result?.reason || 'INSTALL_FAILED')
                await loadAddons(true)
            }
            toast.custom('success', t('common.doneTitle'), t('extensions.relations.installComplete'), { id: toastId })
        } catch (error) {
            console.error('[ExtensionPage] failed to install dependency', error)
            toast.custom('error', t('common.errorTitle'), t('store.installFailed', { title: installingName }), { id: toastId })
        } finally {
            dependencyInstallBusyRef.current = false
            setDependencyInstallBusy(false)
        }
    }

    useEffect(() => {
        setStoreChannelReleases({})
        if (!selectedStoreAddonId || !user?.id || user.id === '-1') {
            setStoreChannelLoading(false)
            return
        }

        let active = true
        const force = storeChannelsRefreshRef.current !== storeRefreshVersion
        storeChannelsRefreshRef.current = storeRefreshVersion
        setStoreChannelLoading(true)
        void Promise.all([
            fetchStoreAddonUpdates([selectedStoreAddonId], 'stable', false, { force }),
            fetchStoreAddonUpdates([selectedStoreAddonId], 'dev', false, { force }),
        ])
            .then(([stableAddons, devAddons]) => {
                if (!active) return
                setStoreChannelReleases({
                    stable: stableAddons.find(
                        addon => addon.id === selectedStoreAddonId && addon.currentRelease?.releaseChannels?.includes('stable'),
                    ),
                    dev: devAddons.find(addon => addon.id === selectedStoreAddonId && addon.currentRelease?.releaseChannels?.includes('dev')),
                })
            })
            .catch(error => console.error('[ExtensionPage] failed to load addon channels', error))
            .finally(() => {
                if (active) setStoreChannelLoading(false)
            })

        return () => {
            active = false
        }
    }, [selectedStoreAddonId, storeRefreshVersion, user?.id])

    const selectedAddonMissingDependencies = useMemo(
        () => (selectedAddon && addonRelationsEnabled ? getMissingDependencyLabels(selectedAddon) : []),
        [addonRelationsEnabled, getMissingDependencyLabels, selectedAddon],
    )

    const selectedAddonEnableBlockedReason = useMemo(
        () =>
            selectedAddonMissingDependencies.length
                ? t('extensions.relations.enableBlockedHintMissing', {
                      value: selectedAddonMissingDependencies.join(', '),
                  })
                : null,
        [selectedAddonMissingDependencies, t],
    )

    const selectedAddonAuthors = useMemo(() => {
        if (!selectedAddon) return []
        if (typeof selectedAddon.author === 'string') {
            return selectedAddon.author
                .split(',')
                .map(name => name.trim())
                .filter(Boolean)
        }
        return selectedAddon.author.map(name => String(name).trim()).filter(Boolean)
    }, [selectedAddon])

    const storePublishingEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.ClientExtensionStorePublishing, false)
    const legacyAddonRestrictionsEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions, false)
    const legacyAddonRestrictionsExperiment = getExperiment(CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions)
    const selectedAddonIsRestrictedLegacy = isRestrictedLegacyAddon(selectedAddon, legacyAddonRestrictionsEnabled)
    const selectedAddonIsAuthoredByUser = isAddonAuthor(selectedAddon, user)
    const openLegacyAddonMigrationModal = useLegacyAddonMigrationModal()

    const canManagePublication = useMemo(() => {
        if (!storePublishingEnabled || !selectedAddon || !user) return false

        const me = [user.username, user.nickname]
            .map(value =>
                String(value || '')
                    .trim()
                    .toLowerCase(),
            )
            .filter(Boolean)

        if (!me.length) return false

        return selectedAddonAuthors.some(authorName => me.includes(authorName.toLowerCase()))
    }, [selectedAddon, selectedAddonAuthors, storePublishingEnabled, user])

    const selectedPublication = useMemo(() => {
        return findMatchingStoreAddon(selectedAddon, storePublications)
    }, [selectedAddon, storePublications])

    const selectedCatalogPublication = useMemo(() => {
        return findMatchingStoreAddon(selectedAddon, installedStoreUpdates) ?? findMatchingStoreAddon(selectedAddon, storeCatalog)
    }, [selectedAddon, storeCatalog, installedStoreUpdates])

    const { updates, available } = useMemo(
        () => getStoreUpdates(addons, installedStoreUpdates, legacyAddonRestrictionsEnabled),
        [addons, installedStoreUpdates, legacyAddonRestrictionsEnabled],
    )
    const selectedStoreUpdate = selectedAddon ? updates.get(selectedAddon) : null
    const visibleUpdates = useMemo(() => mergedAddons.filter(addon => available.has(addon)), [available, mergedAddons])

    const selectedPublishedAddon = useMemo(() => {
        return selectedPublication ?? selectedCatalogPublication
    }, [selectedCatalogPublication, selectedPublication])

    const visiblePublicationReleases = useMemo(() => {
        if (!selectedAddon || selectedAddon.installSource !== 'store' || !selectedAddon.storeAddonId) {
            return []
        }

        if (Array.isArray(selectedPublishedAddon?.releases) && selectedPublishedAddon.releases.length > 0) {
            return selectedPublishedAddon.releases
        }

        return selectedPublishedAddon?.currentRelease ? [selectedPublishedAddon.currentRelease] : []
    }, [selectedAddon, selectedPublishedAddon])

    const isPublicationModalOpen = isModalOpen(Modals.EXTENSION_PUBLICATION_MODAL)

    useEffect(() => {
        setPublicationChangelogText(normalizeStoreAddonChangelogMarkdown(selectedPublishedAddon?.currentRelease?.changelog))
    }, [
        selectedAddon?.directoryName,
        selectedPublishedAddon?.id,
        selectedPublishedAddon?.currentRelease?.id,
        selectedPublishedAddon?.currentRelease?.updatedAt,
    ])

    useEffect(() => {
        setPublicationGithubUrlText(selectedPublishedAddon?.currentRelease?.githubUrl || '')
    }, [
        selectedAddon?.directoryName,
        selectedPublishedAddon?.id,
        selectedPublishedAddon?.currentRelease?.id,
        selectedPublishedAddon?.currentRelease?.githubUrl,
    ])

    const publicationActionMode = useMemo<'publish' | 'update' | 'none'>(() => {
        if (!selectedAddon || selectedAddonIsRestrictedLegacy) {
            return 'none'
        }

        if (!selectedPublication) {
            return selectedCatalogPublication ? 'none' : 'publish'
        }

        const localVersion = selectedAddon.version?.trim().toLowerCase()
        const publishedVersion = selectedPublication.currentRelease?.version?.trim().toLowerCase()

        if (selectedPublication.currentRelease?.status === 'rejected') {
            const rejectedAt = new Date(selectedPublication.currentRelease.updatedAt).getTime()
            if (Number.isFinite(rejectedAt) && Date.now() < rejectedAt + REPUBLISH_COOLDOWN_MS) {
                return 'none'
            }

            return localVersion && publishedVersion && localVersion !== publishedVersion ? 'update' : 'publish'
        }

        if (localVersion && publishedVersion && localVersion !== publishedVersion) {
            return 'update'
        }

        return 'none'
    }, [selectedAddon, selectedAddonIsRestrictedLegacy, selectedCatalogPublication, selectedPublication])

    const handleSubmitAddon = useCallback(
        async (
            mode: 'create' | 'update',
            changelogTextOverride?: string,
            githubUrlOverride?: string,
            usedAiDuringDevelopmentOverride?: boolean,
            previewPathOverride?: string,
            visibility?: StoreAddonVisibility,
            releaseChannel?: 'stable' | 'dev',
        ) => {
            if (!selectedAddon || !storePublishingEnabled) return
            if (publicationSubmitBusyRef.current) return
            if (selectedAddonIsRestrictedLegacy) {
                if (selectedAddonIsAuthoredByUser) {
                    openLegacyAddonMigrationModal()
                } else {
                    toast.custom('error', t('common.errorTitle'), t('extensions.legacyAddon.publicationBlocked'))
                }
                return
            }

            const addonVersion = selectedAddon.version?.trim() || ''
            if (semver.valid(addonVersion) !== addonVersion.split('+', 1)[0]) {
                toast.custom('error', t('common.errorTitle'), t('extensions.publication.errors.ADDON_VERSION_INVALID'))
                return
            }

            const changelog = normalizeChangelogInput(changelogTextOverride ?? publicationChangelogText)
            if (!changelog) {
                toast.custom('error', t('common.errorTitle'), t('extensions.publication.changelogRequired'))
                return
            }

            const githubUrl = (githubUrlOverride ?? publicationGithubUrlText).trim()
            const currentGithubUrl = selectedPublication?.currentRelease?.githubUrl?.trim() || ''
            const effectiveGithubUrl = githubUrl || currentGithubUrl
            const usedAiDuringDevelopment = usedAiDuringDevelopmentOverride ?? Boolean(selectedPublication?.currentRelease?.usedAiDuringDevelopment)

            if (mode === 'create' && !effectiveGithubUrl) {
                toast.custom('error', t('common.errorTitle'), t('extensions.publication.githubUrlRequired'))
                return
            }

            if (githubUrl && !isGithubUrl(githubUrl)) {
                toast.custom('error', t('common.errorTitle'), t('extensions.publication.githubUrlInvalid'))
                return
            }

            publicationSubmitBusyRef.current = true
            setPublicationBusy(true)
            try {
                await persistAddonPreview(selectedAddon, previewPathOverride ?? selectedAddon.preview ?? '')
                let linkedStoreAddonId = await submitAddonForStore(
                    selectedAddon,
                    changelog,
                    effectiveGithubUrl,
                    usedAiDuringDevelopment,
                    mode === 'update' ? selectedPublication?.id : undefined,
                    visibility ?? selectedPublication?.currentRelease?.visibility ?? 'public',
                    releaseChannel ?? 'stable',
                )
                const requestId = ++ownPublicationsRequestRef.current
                const ownAddons = await fetchOwnStoreAddons({ force: true })
                if (requestId === ownPublicationsRequestRef.current) setStorePublications(ownAddons)

                if (!linkedStoreAddonId) {
                    const normalizedAddonName = selectedAddon.name.trim().toLowerCase()
                    linkedStoreAddonId =
                        ownAddons.find(
                            item =>
                                item.type === selectedAddon.type &&
                                item.name.trim().toLowerCase() === normalizedAddonName &&
                                item.currentRelease?.version === selectedAddon.version,
                        )?.id ||
                        ownAddons.find(item => item.type === selectedAddon.type && item.name.trim().toLowerCase() === normalizedAddonName)?.id ||
                        null
                }

                if (linkedStoreAddonId) {
                    await persistAddonStoreLink(selectedAddon, linkedStoreAddonId)
                    await loadAddons(true)
                }

                toast.custom(
                    'success',
                    t('extensions.publication.successTitle'),
                    mode === 'update' ? t('extensions.publication.updateSuccess') : t('extensions.publication.publishSuccess'),
                )
            } catch (error) {
                console.error('[ExtensionPage] failed to submit addon', error)
                const defaultMessage = mode === 'update' ? t('extensions.publication.updateError') : t('extensions.publication.publishError')
                let message = defaultMessage

                if (error instanceof AddonStoreSubmitError) {
                    if (error.code === 'ADDON_REPUBLISH_COOLDOWN_ACTIVE' && error.availableAt) {
                        message = t('extensions.publication.cooldownMessage', {
                            date: new Date(error.availableAt).toLocaleString(i18n.language === 'ru' ? 'ru-RU' : 'en-US'),
                        })
                    } else {
                        const translationKey = `extensions.publication.errors.${error.code}`
                        message = t(translationKey, { defaultValue: defaultMessage })
                    }
                }

                toast.custom('error', t('common.errorTitle'), message)
            } finally {
                publicationSubmitBusyRef.current = false
                setPublicationBusy(false)
            }
        },
        [
            i18n.language,
            loadAddons,
            openLegacyAddonMigrationModal,
            publicationChangelogText,
            publicationGithubUrlText,
            selectedAddon,
            selectedAddonIsAuthoredByUser,
            selectedAddonIsRestrictedLegacy,
            selectedPublication?.id,
            selectedPublication?.currentRelease?.githubUrl,
            selectedPublication?.currentRelease?.usedAiDuringDevelopment,
            storePublishingEnabled,
            t,
        ],
    )

    const handlePromoteRelease = useCallback(async () => {
        const release = selectedPublication?.currentRelease
        if (!selectedPublication || !release || publicationSubmitBusyRef.current) return
        publicationSubmitBusyRef.current = true
        setPublicationBusy(true)
        try {
            await promoteAddonRelease(selectedPublication.id, release.id)
            await refreshOwnPublications(true)
            toast.custom('success', t('common.doneTitle'), t('extensions.publication.promoted'))
        } catch (error) {
            console.error('[ExtensionPage] failed to promote release', error)
            toast.custom('error', t('common.errorTitle'), t('extensions.publication.promoteFailed'))
        } finally {
            publicationSubmitBusyRef.current = false
            setPublicationBusy(false)
        }
    }, [selectedPublication, refreshOwnPublications, t])

    const handlePublishAddon = useMemo(
        () =>
            publicationActionMode === 'publish'
                ? (
                      changelogText: string,
                      githubUrl: string,
                      usedAiDuringDevelopment: boolean,
                      previewPath: string,
                      visibility?: StoreAddonVisibility,
                      releaseChannel?: 'stable' | 'dev',
                  ) => {
                      void handleSubmitAddon('create', changelogText, githubUrl, usedAiDuringDevelopment, previewPath, visibility, releaseChannel)
                  }
                : undefined,
        [handleSubmitAddon, publicationActionMode],
    )

    const handleUpdateAddon = useMemo(
        () =>
            publicationActionMode === 'update'
                ? (
                      changelogText: string,
                      githubUrl: string,
                      usedAiDuringDevelopment: boolean,
                      previewPath: string,
                      visibility?: StoreAddonVisibility,
                      releaseChannel?: 'stable' | 'dev',
                  ) => {
                      void handleSubmitAddon('update', changelogText, githubUrl, usedAiDuringDevelopment, previewPath, visibility, releaseChannel)
                  }
                : undefined,
        [handleSubmitAddon, publicationActionMode],
    )

    useEffect(() => {
        if (!isPublicationModalOpen) {
            return
        }

        setModalState(Modals.EXTENSION_PUBLICATION_MODAL, {
            publication: selectedPublishedAddon ?? null,
            publicationBusy,
            githubUrlText: publicationGithubUrlText,
            onPromote: selectedPublication?.submittedById === user.id ? handlePromoteRelease : null,
            onPublish: handlePublishAddon ?? null,
            onUpdate: handleUpdateAddon ?? null,
        })
    }, [
        Modals.EXTENSION_PUBLICATION_MODAL,
        handlePublishAddon,
        handlePromoteRelease,
        selectedPublication?.submittedById,
        user.id,
        handleUpdateAddon,
        isPublicationModalOpen,
        publicationBusy,
        publicationGithubUrlText,
        selectedPublishedAddon,
        setModalState,
    ])

    const handleUpdateAll = async () => {
        if (updatesDisabled || updateProgress) return
        toast.dismiss(ADDON_UPDATES_TOAST_ID)
        const toastOptions = { id: ADDON_UPDATES_TOAST_ID }
        try {
            const result = await updateStoreAddons(visibleUpdates, localOverrides[CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions]?.group, () => {
                clearAddonFilesCache()
                return loadAddons(true)
            })
            if (!result) return
            const { done, total, failed } = result
            const summary = t('extensions.updates.progress', { done, total })
            if (failed.length) {
                const message = failed.length === 1 ? t('extensions.storeUpdateFailed', { name: failed[0] }) : t('extensions.updates.retry')
                toast.custom(done ? 'warning' : 'error', summary, message, toastOptions)
            } else {
                const message = total === 1 ? t('extensions.storeUpdateComplete', { name: visibleUpdates[0].name }) : summary
                toast.custom('success', t('common.doneTitle'), message, toastOptions)
            }
        } catch (error) {
            console.error('[ExtensionPage] failed to reload updated addons', error)
            toast.custom('error', t('common.errorTitle'), t('extensions.reloadFailed'), toastOptions)
        }
    }

    const handleStoreAddonUpdate = useCallback(
        async (channel?: 'stable' | 'dev') => {
            if (!selectedAddon || storeUpdateBusy || updateProgress || (channel && channel === (selectedAddon.storeReleaseChannel ?? 'stable')))
                return
            const targetAddon = channel ? storeChannelReleases[channel] : selectedStoreUpdate
            if (!targetAddon?.currentRelease) {
                if (channel) toast.custom('error', t('common.errorTitle'), t('extensions.publication.channelUnavailable'))
                return
            }

            setStoreUpdateBusy(true)
            const toastId = toast.custom(
                'loading',
                t(channel ? 'extensions.publication.switchChannel' : 'layout.updateAction'),
                t('common.pleaseWait'),
            )

            try {
                const result = (await desktopApi.addons.installStore({
                    id: targetAddon.id,
                    downloadUrl: targetAddon.currentRelease.downloadUrl || undefined,
                    title: targetAddon.name,
                    releaseChannel: channel ?? selectedAddon.storeReleaseChannel ?? 'stable',
                    legacyAddonRestrictionsOverrideGroup: localOverrides[CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions]?.group,
                })) as {
                    reason?: string
                    success?: boolean
                }

                if (result?.reason === 'LEGACY_ADDON_UPDATE_DISABLED') {
                    toast.custom(
                        'error',
                        t('common.errorTitle'),
                        t(selectedAddonIsAuthoredByUser ? 'extensions.legacyAddon.storeUpdateBlocked' : 'extensions.storeUpdateUnavailable'),
                        { id: toastId },
                    )
                    if (selectedAddonIsAuthoredByUser) void openLegacyAddonMigrationNews(legacyAddonRestrictionsExperiment?.meta)
                    return
                }
                if (!result?.success) {
                    throw new Error(result?.reason || 'STORE_ADDON_UPDATE_FAILED')
                }

                const nextInstalledAddons = await desktopApi.addons.list()
                setAddons(Array.isArray(nextInstalledAddons) ? nextInstalledAddons : [])
                toast.custom('success', t('common.doneTitle'), t('extensions.storeUpdateComplete', { name: targetAddon.name }), { id: toastId })
            } catch (error) {
                console.error('[ExtensionPage] failed to update store addon', error)
                toast.custom('error', t('common.errorTitle'), t('extensions.storeUpdateFailed', { name: selectedAddon.name }), { id: toastId })
            } finally {
                setStoreUpdateBusy(false)
            }
        },
        [
            legacyAddonRestrictionsExperiment?.meta,
            selectedAddon,
            selectedAddonIsAuthoredByUser,
            localOverrides,
            selectedStoreUpdate,
            setAddons,
            storeChannelReleases,
            storeUpdateBusy,
            updateProgress,
            t,
        ],
    )

    const hasAnyInstalled = useMemo(() => addons.some(ad => ad.name !== 'Default'), [addons])

    const whitelistedAddonNames = useMemo(() => createWhitelistedAddonNames(addonWhitelist), [addonWhitelist])

    const isAddonVersionSupported = useCallback(
        (addon: Addon, version: string | undefined | null) => {
            return checkAddonVersionSupported(addon, version, whitelistedAddonNames)
        },
        [whitelistedAddonNames],
    )

    const getAddonModalText = useCallback(
        (addon: Addon, musicVersion: string | null | undefined) => {
            const supported = addon.supportedVersions ? addon.supportedVersions.join(', ') : t('extensions.supportedVersionsUnknown')

            const isSupported = isAddonVersionSupported(addon, musicVersion)
            const minSupported = addon.supportedVersions?.[0]
            if (musicVersion && minSupported && !isSupported) {
                return t('extensions.supportedVersionsWarning', { supported, musicVersion })
            }
            return t('extensions.supportedVersionsInfo', { supported })
        },
        [isAddonVersionSupported, t],
    )

    const isAddonInStoreCatalog = useCallback(
        (addon: Addon) => {
            const normalizedName = addon.name.trim().toLowerCase()
            return storeCatalog.some(item => item.type === addon.type && item.name.trim().toLowerCase() === normalizedName)
        },
        [storeCatalog],
    )

    const continueEnableAddon = useCallback(
        (addon: Addon) => {
            const missingDependencyLabels = addonRelationsEnabled ? getMissingDependencyLabels(addon) : []
            if (missingDependencyLabels.length) {
                toast.custom(
                    'error',
                    t('common.errorTitle'),
                    t('extensions.relations.enableBlockedMissing', {
                        value: missingDependencyLabels.join(', '),
                    }),
                    { id: `addon-enable-blocked:${addon.directoryName}` },
                )
                return
            }

            const isSupported = isAddonVersionSupported(addon, musicVersion)
            if (musicVersion && addon.supportedVersions?.length && !isSupported) {
                setModalAddon(addon)
                setModalOpen(true)
                return
            }
            handleCheckboxChange(
                addon,
                !(addon.type === 'theme' ? addon.directoryName === currentTheme : enabledScripts.includes(addon.directoryName)),
                true,
            )
        },
        [
            addonRelationsEnabled,
            currentTheme,
            enabledScripts,
            getMissingDependencyLabels,
            handleCheckboxChange,
            isAddonVersionSupported,
            musicVersion,
            t,
        ],
    )

    const shouldShowUntrustedAddonWarning = useCallback(
        (addon: Addon) => {
            if (addon.installSource === 'store') return false
            if (!storeCatalogLoaded) return false
            if (isAddonWhitelisted(addon, whitelistedAddonNames)) return false
            if (isAddonInStoreCatalog(addon)) return false
            return window.localStorage.getItem(getUntrustedAddonWarningKey(addon)) !== '1'
        },
        [isAddonInStoreCatalog, storeCatalogLoaded, whitelistedAddonNames],
    )

    const handleEnableAddon = useCallback(
        (addon: Addon) => {
            if (addonRelationsEnabled && getMissingDependencyLabels(addon).length) {
                continueEnableAddon(addon)
                return
            }

            if (shouldShowUntrustedAddonWarning(addon)) {
                openModal(Modals.UNTRUSTED_LOCAL_ADDON_MODAL, {
                    addonName: addon.name,
                    onConfirm: () => {
                        window.localStorage.setItem(getUntrustedAddonWarningKey(addon), '1')
                        continueEnableAddon(addon)
                    },
                })
                return
            }

            continueEnableAddon(addon)
        },
        [
            Modals.UNTRUSTED_LOCAL_ADDON_MODAL,
            addonRelationsEnabled,
            continueEnableAddon,
            getMissingDependencyLabels,
            openModal,
            shouldShowUntrustedAddonWarning,
        ],
    )

    return (
        <PageLayout
            title={t('extensions.pageTitle')}
            titleDetail={selectedAddon ? { label: selectedAddon.name, icon: getImagePath(selectedAddon) } : undefined}
        >
            <CustomModalPS
                isOpen={pendingProjectClose !== null}
                onClose={() => setPendingProjectClose(null)}
                title={t('changes.unsavedWarning')}
                buttons={[
                    { text: t('common.cancel'), onClick: () => setPendingProjectClose(null), variant: 'secondary' },
                    {
                        text: t('extensions.project.discard'),
                        onClick: () => void closeProject(pendingProjectClose?.directoryName, pendingProjectClose?.resetLink),
                        variant: 'danger',
                    },
                ]}
            />
            <EnableAddonModal
                addon={modalAddon}
                isOpen={modalOpen}
                musicVersion={musicVersion}
                onClose={() => {
                    setModalOpen(false)
                    setModalAddon(null)
                }}
                onConfirm={addon => {
                    handleCheckboxChange(
                        addon,
                        !(addon.type === 'theme' ? addon.directoryName === currentTheme : enabledScripts.includes(addon.directoryName)),
                        true,
                    )
                }}
                getAddonModalText={getAddonModalText}
            />
            <div className={extensionStylesV2.container}>
                <ExtensionSidebar
                    addonRecovery={addonRecovery}
                    addons={mergedAddons}
                    updates={{
                        addons: visibleUpdates,
                        filtered: visibleUpdates.length < available.size,
                        progress: updateProgress,
                        disabled: updatesDisabled,
                        onUpdateAll: handleUpdateAll,
                    }}
                    addonOrganization={addonOrganization}
                    addonImagesReady={isLoaded}
                    currentTheme={currentTheme}
                    enabledAddonsFirst={enabledAddonsFirst}
                    enabledScripts={enabledScripts}
                    fallbackAddonImage={fallbackAddonImage}
                    getImagePath={getImagePath}
                    onAddonClick={handleAddonClick}
                    onCreateNewAddon={handleCreateNewAddon}
                    onOpenProject={() => void handleOpenProject()}
                    onCreateCategory={handleCreateCategory}
                    onDeleteCategory={handleDeleteCategory}
                    onDisableAddon={addon => handleCheckboxChange(addon, false, true)}
                    onEnableAddon={handleEnableAddon}
                    onEnabledAddonsFirstChange={handleEnabledAddonsFirstChange}
                    onAssignAddonCategory={handleAssignAddonCategory}
                    onSetAddonFavorite={handleSetAddonFavorite}
                    onOpenAddonsDirectory={handleOpenAddonsDirectory}
                    onReloadAddons={handleReloadAddons}
                    onSearchChange={handleSearchChange}
                    onMoveAddon={handleMoveAddon}
                    onSortChange={handleSortChange}
                    searchQuery={searchQuery}
                    selectedAddon={selectedAddon}
                    selectedCreators={selectedCreators}
                    selectedTags={selectedTags}
                    setSelectedCreators={setSelectedCreators}
                    setSelectedTags={setSelectedTags}
                    setType={setType}
                    sort={sort}
                    sortOrder={sortOrder}
                    t={t}
                    type={type}
                    uniqueCreators={uniqueCreators}
                    uniqueTags={uniqueTags}
                />
                <div className={extensionStylesV2.rightSide}>
                    {project && !project.addonDirectoryName ? (
                        <AddonProjectEditor
                            key={project.id}
                            project={project}
                            onResetLink={() => requestCloseProject(undefined, true)}
                            onDirtyChange={setProjectDirty}
                            onSavingChange={setProjectSaving}
                        />
                    ) : !isLoaded ? (
                        <Loader variant="extension" />
                    ) : selectedAddon ? (
                        (() => {
                            const isSelectedAddonEnabled =
                                selectedAddon.type === 'theme'
                                    ? selectedAddon.directoryName === currentTheme
                                    : enabledScripts.includes(selectedAddon.directoryName)

                            return (
                                <ExtensionView
                                    recoveryEntries={addonRecovery.entries.filter(entry => entry.directoryName === selectedAddon.directoryName)}
                                    recoveryConnection={addonRecovery.connection}
                                    addon={selectedAddon}
                                    onEditProject={linkedOnly => handleOpenProject(selectedAddon, linkedOnly)}
                                    project={project?.addonDirectoryName === selectedAddon.directoryName ? project : null}
                                    onResetProjectLink={() => requestCloseProject(undefined, true)}
                                    onProjectDirtyChange={setProjectDirty}
                                    onProjectSavingChange={setProjectSaving}
                                    isEnabled={isSelectedAddonEnabled}
                                    addonRelationsEnabled={addonRelationsEnabled}
                                    enableBlockedReason={!isSelectedAddonEnabled ? selectedAddonEnableBlockedReason : null}
                                    relationLabels={relationLabels}
                                    relationStoreAddons={relationStoreAddons}
                                    relationsLoading={relationsLoading}
                                    relationsLoadFailed={relationsLoadFailed}
                                    dependencyInstallBusy={dependencyInstallBusy || !!updateProgress}
                                    onInstallDependency={id => void handleInstallDependencies(id)}
                                    onInstallDependencies={installableDependencies.length ? () => void handleInstallDependencies() : undefined}
                                    onRetryRelations={() => setRelationsRefreshVersion(value => value + 1)}
                                    hasStoreUpdate={!!selectedStoreUpdate}
                                    storeUpdateBusy={storeUpdateBusy || !!updateProgress}
                                    storeChannelLoading={storeChannelLoading}
                                    availableStoreChannels={(['stable', 'dev'] as const).filter(channel => Boolean(storeChannelReleases[channel]))}
                                    onStoreChannelChange={channel => void handleStoreAddonUpdate(channel)}
                                    onStoreUpdate={() => {
                                        void handleStoreAddonUpdate()
                                    }}
                                    publication={selectedPublishedAddon}
                                    publicationReleases={visiblePublicationReleases}
                                    publicationChangelogText={publicationChangelogText}
                                    publicationGithubUrlText={publicationGithubUrlText}
                                    canManagePublication={canManagePublication}
                                    publicationBusy={publicationBusy}
                                    onPublicationChangelogChange={setPublicationChangelogText}
                                    onPublicationGithubUrlChange={setPublicationGithubUrlText}
                                    onPublishAddon={handlePublishAddon}
                                    onUpdateAddon={handleUpdateAddon}
                                    onToggleEnabled={enabled => {
                                        if (enabled) {
                                            handleEnableAddon(selectedAddon)
                                        } else {
                                            handleCheckboxChange(selectedAddon, false, true)
                                        }
                                    }}
                                    setSelectedTags={setSelectedTags}
                                />
                            )
                        })()
                    ) : (
                        <ThemeNotFound hasAnyAddons={hasAnyInstalled} />
                    )}
                </div>
            </div>
        </PageLayout>
    )
}
