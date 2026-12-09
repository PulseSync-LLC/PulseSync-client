import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { Badge } from '@pulsesync/uikit/data-display'
import { SearchBox } from '@pulsesync/uikit/inputs'
import { DropdownMenu, type DropdownMenuItem, Tab, TabList, Tabs } from '@pulsesync/uikit/navigation'
import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { FaGithub } from 'react-icons/fa'
import {
    MdChevronLeft,
    MdChevronRight,
    MdDataArray,
    MdDownload,
    MdFilterAlt,
    MdInventory2,
    MdKeyboardArrowDown,
    MdLabel,
    MdLanguage,
    MdLightMode,
    MdSchedule,
    MdSort,
    MdSwapVert,
    MdViewModule,
} from 'react-icons/md'
import { useLocation, useNavigate } from 'react-router'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useModalContext } from '@app/providers/modal'
import useCarouselDrag from '@pages/store/lib/useCarouselDrag'
import useStoreReleaseChannel from '@pages/store/lib/useStoreReleaseChannel'
import StoreAddonDetailsModal from '@pages/store/ui/StoreAddonDetailsModal'
import StoreVirtualList from '@pages/store/ui/StoreVirtualList'
import PageLayout from '@widgets/layout/PageLayout'
import GetModerationAddonsQuery from '@entities/addon/api/getModerationAddons.query'
import GetNewStoreAddonsQuery from '@entities/addon/api/getNewStoreAddons.query'
import GetOwnStoreAddonsQuery from '@entities/addon/api/getOwnStoreAddons.query'
import GetStoreAddonsQuery from '@entities/addon/api/getStoreAddons.query'
import { fetchStoreAddonUpdates } from '@entities/addon/api/storeAddons'
import UserContext from '@entities/user/model/context'
import apolloClient from '@shared/api/apolloClient'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import { readTrayPageState, useCanPersistTraySearch, useTrayPageState } from '@shared/lib/trayPageState'
import AddonRatingBadge from '@shared/ui/PSUI/AddonRatingBadge'
import ExtensionCardStore from '@shared/ui/PSUI/ExtensionCardStore'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'
import StoreShimmer from '@shared/ui/PSUI/Shimmer/variants/StoreShimmer'
import toast from '@shared/ui/toast'

import * as st from '@pages/store/store.module.scss'

import type Addon from '@entities/addon/model/addon.interface'
import type { StoreAddon, StoreAddonsPayload } from '@entities/addon/model/storeAddon.interface'

type StoreAddonsQuery = {
    getStoreAddons: StoreAddonsPayload
}

type ModerationAddonsQuery = {
    getModerationAddons: StoreAddon[]
}

type OwnStoreAddonsQuery = {
    getOwnStoreAddons: StoreAddon[]
}

type CatalogTab = 'main' | 'owned' | 'moderation'
type StoreSearchSort = 'downloads' | 'latestRelease' | 'name'
type StoreSearchType = 'all' | StoreAddon['type']
type StoreCatalogSection = 'addons' | 'newAddons' | 'popularAddons'
type StoreCatalog = Partial<Record<StoreCatalogSection, StoreAddon[]>>
const emptyAddons: StoreAddon[] = []

type StoreTrayState = {
    catalogTab: CatalogTab
    searchQuery: string
    isSearchOpen: boolean
    searchSort: StoreSearchSort
    searchSortOrder: 'asc' | 'desc'
    searchType: StoreSearchType
}

function isStoreTrayState(value: unknown): value is StoreTrayState {
    if (!value || typeof value !== 'object') return false
    const state = value as Partial<StoreTrayState>
    return (
        (state.catalogTab === 'main' || state.catalogTab === 'owned' || state.catalogTab === 'moderation') &&
        typeof state.searchQuery === 'string' &&
        typeof state.isSearchOpen === 'boolean' &&
        (state.searchSort === 'downloads' || state.searchSort === 'latestRelease' || state.searchSort === 'name') &&
        (state.searchSortOrder === 'asc' || state.searchSortOrder === 'desc') &&
        (state.searchType === 'all' || state.searchType === 'theme' || state.searchType === 'script' || state.searchType === 'web-addon')
    )
}

type StoreRouteState = {
    openAddon?: StoreAddon
    openAddonId?: string
}

type AddonRatingSummary = {
    average: number
    count: number
    myRating: number | null
}

const fallbackBanner = staticAsset('assets/images/no_themeBackground.png')

function formatAge(value: string, locale: string): string {
    const timestamp = new Date(value).getTime()
    if (Number.isNaN(timestamp)) return value

    const days = Math.max(0, Math.round((Date.now() - timestamp) / 86_400_000))
    return locale === 'ru' ? `${days}д` : `${days}d`
}

export default function StorePage() {
    const INITIAL_SHIMMER_FADE_MS = 180

    const { t, i18n } = useTranslation()
    const location = useLocation()
    const navigate = useNavigate()
    const { addons: installedAddons, setAddons: setInstalledAddons, user } = useContext(UserContext)
    const { Modals, openModal, setModalState } = useModalContext()
    const { localOverrides } = useExperiments()
    const [remembered] = useState(() => readTrayPageState('store', user.id, isStoreTrayState))
    const [searchAddons, setSearchAddons] = useState<StoreAddon[]>([])
    const [catalog, setCatalog] = useState<Record<'stable' | 'dev', StoreCatalog>>({ stable: {}, dev: {} })
    const [ownAddons, setOwnAddons] = useState<StoreAddon[]>([])
    const [pendingAddons, setPendingAddons] = useState<StoreAddon[]>([])
    const [releaseChannel, setReleaseChannel] = useStoreReleaseChannel()
    const [detailChannel, setDetailChannel] = useState<'stable' | 'dev'>('stable')
    const [channelLoading, setChannelLoading] = useState(false)
    const [resolvedDetailRelease, setResolvedDetailRelease] = useState<string | null>(null)
    const detailRequestRef = useRef(0)
    const [catalogTab, setCatalogTab] = useState<CatalogTab>(
        remembered?.state.catalogTab === 'moderation' && user.perms !== 'developer' ? 'main' : (remembered?.state.catalogTab ?? 'main'),
    )
    const [featuredIndex, setFeaturedIndex] = useState(0)
    const [featuredDirection, setFeaturedDirection] = useState<-1 | 1>(1)
    const [searchQuery, setSearchQuery] = useState(remembered?.state.searchQuery ?? '')
    const canPersistTraySearch = useCanPersistTraySearch(searchQuery)
    const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(searchQuery.trim())
    const [isSearchOpen, setIsSearchOpen] = useState(remembered?.state.isSearchOpen ?? false)
    const [searchSort, setSearchSort] = useState<StoreSearchSort>(remembered?.state.searchSort ?? 'latestRelease')
    const [searchSortOrder, setSearchSortOrder] = useState<'asc' | 'desc'>(remembered?.state.searchSortOrder ?? 'desc')
    const [searchType, setSearchType] = useState<StoreSearchType>(remembered?.state.searchType ?? 'all')
    const [searchLoading, setSearchLoading] = useState(true)
    const [catalogLoading, setCatalogLoading] = useState(true)
    const [catalogSectionsLoading, setCatalogSectionsLoading] = useState(true)
    const [ownAddonsLoading, setOwnAddonsLoading] = useState(true)
    const [installingAddonId, setInstallingAddonId] = useState<string | null>(null)
    const [selectedAddon, setSelectedAddon] = useState<StoreAddon | null>(null)
    const [isInitialShimmerVisible, setIsInitialShimmerVisible] = useState(true)
    const [isInitialShimmerFading, setIsInitialShimmerFading] = useState(false)
    const modalAddonRef = useRef<StoreAddon | null>(null)
    const animationsEnabledRef = useRef(false)
    const shimmerFadeTimeoutRef = useRef<number | null>(null)
    const shimmerFadeRafRef = useRef<number | null>(null)
    const scrollContainerRef = useRef<HTMLDivElement>(null)
    const toolbarRef = useRef<HTMLDivElement>(null)
    const newAddonsRef = useRef<HTMLDivElement>(null)
    const isDeveloperUser = user?.perms === 'developer'
    const routeState = location.state as StoreRouteState | null
    const isSearchMode = Boolean(isSearchOpen || searchQuery.trim() || debouncedSearchQuery)
    const isSearchDebouncing = searchQuery.trim() !== debouncedSearchQuery
    const queryType = isSearchMode && searchType !== 'all' ? searchType : undefined
    const querySort = isSearchMode ? searchSort : 'latestRelease'
    const querySortOrder = isSearchMode ? searchSortOrder : 'desc'
    const currentCatalog = catalog[releaseChannel]
    const addons = isSearchMode ? searchAddons : (currentCatalog.addons ?? emptyAddons)
    const newAddons = currentCatalog.newAddons ?? emptyAddons
    const popularAddons = currentCatalog.popularAddons ?? emptyAddons
    const hasCatalogResults = Boolean(currentCatalog.addons)
    const hasCatalogSections = Boolean(currentCatalog.newAddons && currentCatalog.popularAddons)
    const loading = isSearchMode ? searchLoading : (!hasCatalogResults && catalogLoading) || (!hasCatalogSections && catalogSectionsLoading)
    const readCatalog = useEffectEvent(() => currentCatalog)
    const saveCatalogSection = useCallback((channel: 'stable' | 'dev', section: StoreCatalogSection, results: StoreAddon[]) => {
        setCatalog(current => ({ ...current, [channel]: { ...current[channel], [section]: results } }))
    }, [])

    useEffect(() => {
        if (selectedAddon) modalAddonRef.current = selectedAddon
    }, [selectedAddon])

    useLayoutEffect(() => {
        const container = scrollContainerRef.current
        const toolbar = toolbarRef.current
        if (!container || !toolbar) return

        const updateScrollPadding = () => container.style.setProperty('--catalog-toolbar-height', `${toolbar.offsetHeight}px`)
        updateScrollPadding()
        const observer = new ResizeObserver(updateScrollPadding)
        observer.observe(toolbar, { box: 'border-box' })
        return () => observer.disconnect()
    }, [])

    const handleRatingChange = useCallback((addonId: string, summary: AddonRatingSummary) => {
        const updateAddon = (addon: StoreAddon): StoreAddon =>
            addon.id === addonId
                ? {
                      ...addon,
                      myRating: summary.myRating,
                      ratingAverage: summary.average,
                      ratingCount: summary.count,
                  }
                : addon

        const updateCatalog = (sections: StoreCatalog) => ({
            addons: sections.addons?.map(updateAddon),
            newAddons: sections.newAddons?.map(updateAddon),
            popularAddons: sections.popularAddons?.map(updateAddon),
        })
        setSearchAddons(current => current.map(updateAddon))
        setCatalog(current => ({ stable: updateCatalog(current.stable), dev: updateCatalog(current.dev) }))
        setOwnAddons(current => current.map(updateAddon))
        setPendingAddons(current => current.map(updateAddon))
        setSelectedAddon(current => (current ? updateAddon(current) : current))
    }, [])

    useEffect(() => {
        const requestedAddonId = String(routeState?.openAddon?.id || routeState?.openAddonId || '').trim()
        if (!requestedAddonId) return

        const routeAddon = routeState?.openAddon?.currentRelease
            ? routeState.openAddon
            : [...addons, ...newAddons, ...popularAddons, ...ownAddons, ...pendingAddons].find(addon => addon.id === requestedAddonId)
        const openRouteAddon = (addon: StoreAddon) => {
            setCatalogTab('main')
            setSelectedAddon(addon)
            navigate('/store', { replace: true, state: null })
        }

        if (routeAddon?.currentRelease) {
            openRouteAddon(routeAddon)
            return
        }
        if (loading) return

        let active = true
        void fetchStoreAddonUpdates([requestedAddonId], releaseChannel, true)
            .then(([addon]) => {
                if (active && addon?.currentRelease) openRouteAddon(addon)
            })
            .catch(error => console.error('[Store] failed to open requested addon', error))

        return () => {
            active = false
        }
    }, [addons, loading, navigate, newAddons, ownAddons, pendingAddons, popularAddons, routeState, releaseChannel])

    useEffect(() => {
        const timeoutId = window.setTimeout(() => setDebouncedSearchQuery(searchQuery.trim()), 250)
        return () => window.clearTimeout(timeoutId)
    }, [searchQuery])

    useEffect(() => {
        let active = true

        if (catalogTab !== 'main' || isSearchDebouncing || (!isSearchMode && hasCatalogResults)) return
        const setLoading = isSearchMode ? setSearchLoading : setCatalogLoading

        const loadAddons = async () => {
            setLoading(true)
            try {
                const response = await apolloClient.query<StoreAddonsQuery>({
                    query: GetStoreAddonsQuery,
                    variables: {
                        page: 1,
                        releaseChannel,
                        pageSize: 50,
                        search: debouncedSearchQuery || undefined,
                        type: queryType,
                        sortBy: querySort,
                        sortOrder: querySortOrder,
                    },
                    fetchPolicy: 'no-cache',
                })
                const results = response.data?.getStoreAddons?.addons
                if (!active) return
                if (isSearchMode) setSearchAddons(Array.isArray(results) ? results : [])
                else saveCatalogSection(releaseChannel, 'addons', Array.isArray(results) ? results : [])
            } catch (error) {
                console.error('[Store] failed to load addons', error)
                if (active && isSearchMode) setSearchAddons([])
            } finally {
                if (active) setLoading(false)
            }
        }

        void loadAddons()
        return () => {
            active = false
        }
    }, [
        catalogTab,
        debouncedSearchQuery,
        hasCatalogResults,
        isSearchDebouncing,
        isSearchMode,
        querySort,
        querySortOrder,
        queryType,
        releaseChannel,
        saveCatalogSection,
    ])

    useEffect(() => {
        if (catalogTab !== 'main' || isSearchMode) return
        const cached = readCatalog()
        if (cached.newAddons && cached.popularAddons) return
        let active = true

        const loadSection = async (result: Promise<{ data?: StoreAddonsQuery }>, section: StoreCatalogSection) => {
            try {
                const response = await result
                const results = response.data?.getStoreAddons?.addons
                if (active) {
                    saveCatalogSection(
                        releaseChannel,
                        section,
                        (Array.isArray(results) ? results : []).filter(addon => addon.currentRelease?.status === 'accepted'),
                    )
                }
            } catch (error) {
                console.error('[Store] failed to load catalog section', error)
            }
        }

        setCatalogSectionsLoading(true)
        const newSection = cached.newAddons
            ? null
            : loadSection(
                  apolloClient.query<StoreAddonsQuery>({
                      query: GetNewStoreAddonsQuery,
                      variables: { releaseChannel, pageSize: 12 },
                      fetchPolicy: 'no-cache',
                  }),
                  'newAddons',
              )
        const popularSection = cached.popularAddons
            ? null
            : loadSection(
                  apolloClient.query<StoreAddonsQuery>({
                      query: GetStoreAddonsQuery,
                      variables: { page: 1, releaseChannel, pageSize: 5, sortBy: 'downloads', sortOrder: 'desc' },
                      fetchPolicy: 'no-cache',
                  }),
                  'popularAddons',
              )
        void Promise.all([newSection, popularSection]).then(() => {
            if (active) setCatalogSectionsLoading(false)
        })

        return () => {
            active = false
        }
    }, [catalogTab, isSearchMode, releaseChannel, saveCatalogSection])

    useEffect(() => {
        let active = true

        if (!user?.id || user.id === '-1') {
            setOwnAddons([])
            setOwnAddonsLoading(false)
            return () => {
                active = false
            }
        }

        const loadOwnAddons = async () => {
            setOwnAddonsLoading(true)
            try {
                const response = await apolloClient.query<OwnStoreAddonsQuery>({
                    query: GetOwnStoreAddonsQuery,
                    fetchPolicy: 'no-cache',
                })

                if (!active) return
                setOwnAddons(Array.isArray(response.data?.getOwnStoreAddons) ? response.data.getOwnStoreAddons : [])
            } catch (error) {
                console.error('[Store] failed to load own addons', error)
                if (active) setOwnAddons([])
            } finally {
                if (active) setOwnAddonsLoading(false)
            }
        }

        void loadOwnAddons()
        return () => {
            active = false
        }
    }, [user?.id])

    useEffect(() => {
        let active = true

        if (!isDeveloperUser || !user?.id || user.id === '-1') {
            setPendingAddons([])
            return () => {
                active = false
            }
        }

        const loadPendingAddons = async () => {
            try {
                const response = await apolloClient.query<ModerationAddonsQuery>({
                    query: GetModerationAddonsQuery,
                    variables: {
                        search: debouncedSearchQuery || undefined,
                        sortBy: 'latestRelease',
                        sortOrder: 'desc',
                        status: 'pending',
                    },
                    fetchPolicy: 'no-cache',
                })

                if (!active) return
                setPendingAddons(
                    (Array.isArray(response.data?.getModerationAddons) ? response.data.getModerationAddons : []).filter(
                        addon => addon.currentRelease?.status === 'pending',
                    ),
                )
            } catch (error) {
                console.error('[Store] failed to load moderation addons', error)
                if (active) setPendingAddons([])
            }
        }

        void loadPendingAddons()
        return () => {
            active = false
        }
    }, [debouncedSearchQuery, isDeveloperUser, user?.id])

    const installedStoreAddons = useMemo(
        () => new Map(installedAddons.filter(addon => addon.storeAddonId).map(addon => [addon.storeAddonId!, addon])),
        [installedAddons],
    )

    const visibleAddons = useMemo(() => {
        const source = catalogTab === 'main' ? addons : catalogTab === 'moderation' ? pendingAddons : ownAddons
        const targetStatus = catalogTab === 'moderation' ? 'pending' : 'accepted'
        let relevantAddons = source.filter(addon => addon.currentRelease?.status === targetStatus)
        const normalizedSearch = debouncedSearchQuery.toLocaleLowerCase()
        if (!normalizedSearch && !isSearchOpen) return relevantAddons

        if (normalizedSearch && catalogTab !== 'main') {
            relevantAddons = relevantAddons.filter(addon => {
                const release = addon.currentRelease
                return [addon.name, release?.description, ...(release?.authors || []), ...(release?.tags || [])]
                    .filter(Boolean)
                    .some(value => value!.toLocaleLowerCase().includes(normalizedSearch))
            })
        }

        if (searchType !== 'all') {
            relevantAddons = relevantAddons.filter(addon => addon.type === searchType)
        }

        const direction = searchSortOrder === 'asc' ? 1 : -1
        return relevantAddons.slice().sort((left, right) => {
            if (searchSort === 'name') return left.name.localeCompare(right.name, i18n.language) * direction
            if (searchSort === 'downloads') return (left.downloadCount - right.downloadCount) * direction

            const leftUpdatedAt = new Date(left.currentRelease?.approvedAt || left.currentRelease?.updatedAt || left.updatedAt).getTime() || 0
            const rightUpdatedAt = new Date(right.currentRelease?.approvedAt || right.currentRelease?.updatedAt || right.updatedAt).getTime() || 0
            return (leftUpdatedAt - rightUpdatedAt) * direction
        })
    }, [addons, catalogTab, debouncedSearchQuery, i18n.language, isSearchOpen, ownAddons, pendingAddons, searchSort, searchSortOrder, searchType])

    const featuredAddons = popularAddons.slice(0, 5)
    const featuredAddon = featuredAddons[featuredIndex] ?? featuredAddons[0] ?? null
    const featuredLeftColor = featuredAddon?.currentRelease?.bannerLeftColor?.trim() || ''
    const featuredRightColor = featuredAddon?.currentRelease?.bannerRightColor?.trim() || ''
    const shouldRenderCards = visibleAddons.length > 0
    const hasSearchOrFilter = Boolean(debouncedSearchQuery)
    const activeLoading = catalogTab === 'main' ? loading : ownAddonsLoading
    const cancelTrayRestore = useTrayPageState('store', user.id, scrollContainerRef, remembered, !activeLoading && !isSearchDebouncing, () => ({
        catalogTab,
        searchQuery,
        isSearchOpen,
        searchSort,
        searchSortOrder,
        searchType,
    }))

    const closeSearch = () => {
        cancelTrayRestore()
        scrollContainerRef.current?.scrollTo({ top: 0 })
        setIsSearchOpen(false)
        setSearchQuery('')
        setDebouncedSearchQuery('')
    }

    const handleCatalogTabChange = (value: string) => {
        if (isSearchMode || value !== catalogTab) closeSearch()
        setCatalogTab(value as CatalogTab)
    }

    const searchFilterItems: DropdownMenuItem[] = [
        {
            key: 'sort',
            label: t('store.filters.sort'),
            icon: <MdSort />,
            children: (['latestRelease', 'name', 'downloads'] as StoreSearchSort[]).map(option => ({
                key: `sort-${option}`,
                label: t(`store.filters.${option}`),
                radio: true,
                checked: searchSort === option,
                onClick: () => setSearchSort(option),
            })),
        },
        {
            key: 'type',
            label: t('store.filters.type'),
            icon: <MdViewModule />,
            children: (['all', 'theme', 'script', 'web-addon'] as StoreSearchType[]).map(option => ({
                key: `type-${option}`,
                label: t(`store.filters.types.${option}`),
                radio: true,
                checked: searchType === option,
                onClick: () => setSearchType(option),
            })),
        },
        {
            key: 'order',
            label: t('store.filters.order'),
            icon: <MdSwapVert />,
            children: (['desc', 'asc'] as const).map(order => ({
                key: `order-${order}`,
                label: t(order === 'asc' ? 'store.filters.orderAsc' : 'store.filters.orderDesc'),
                radio: true,
                checked: searchSortOrder === order,
                onClick: () => setSearchSortOrder(order),
            })),
        },
    ]

    useEffect(() => {
        const container = scrollContainerRef.current
        if (!container) return

        if (featuredLeftColor) container.style.setProperty('--catalog-edge-left', featuredLeftColor)
        else container.style.removeProperty('--catalog-edge-left')

        if (featuredRightColor) container.style.setProperty('--catalog-edge-right', featuredRightColor)
        else container.style.removeProperty('--catalog-edge-right')
    }, [featuredLeftColor, featuredRightColor])

    useEffect(() => {
        setFeaturedIndex(current => (featuredAddons.length ? Math.min(current, featuredAddons.length - 1) : 0))
    }, [featuredAddons.length])

    const handleStoreAddonAction = useCallback(
        async (
            addon: StoreAddon,
            release: StoreAddon['currentRelease'],
            installedStoreAddon?: Addon,
            channel: 'stable' | 'dev' = catalogTab === 'main'
                ? releaseChannel
                : release?.releaseChannels?.includes('stable') === false
                  ? 'dev'
                  : 'stable',
            switchChannel = false,
        ) => {
            if (!release || !addon.id || installingAddonId === addon.id) return

            if (installedStoreAddon && !switchChannel) {
                const removeInstalledAddon = async () => {
                    setInstallingAddonId(addon.id)
                    const toastId = toast.custom('loading', t('common.delete'), t('common.pleaseWait'))

                    try {
                        const result = (await desktopApi.addons.deleteDirectory(installedStoreAddon.path)) as {
                            reason?: string
                            success?: boolean
                        }
                        if (!result?.success) throw new Error(result?.reason || 'DELETE_FAILED')

                        const nextInstalledAddons = await desktopApi.addons.list()
                        setInstalledAddons(Array.isArray(nextInstalledAddons) ? nextInstalledAddons : [])
                        toast.custom('success', t('common.doneTitle'), t('store.removeComplete', { title: addon.name }), { id: toastId })
                    } catch (error: any) {
                        toast.custom('error', t('common.errorTitle'), t('store.removeFailed', { title: addon.name }), { id: toastId })
                        console.error('[Store] failed to remove addon', error)
                    } finally {
                        setInstallingAddonId(current => (current === addon.id ? null : current))
                    }
                }

                setModalState(Modals.BASIC_CONFIRMATION, {
                    description: t('store.removeConfirm', { title: addon.name }),
                    confirmLabel: t('modals.basicConfirmation.delete'),
                    confirmVariant: 'danger',
                    onConfirm: () => void removeInstalledAddon(),
                })
                openModal(Modals.BASIC_CONFIRMATION)
                return
            }

            const downloadUrl = release.downloadUrl?.trim()
            if (!downloadUrl) {
                toast.custom('error', t('common.errorTitle'), t('store.installUnavailable', { title: addon.name }))
                return
            }

            setInstallingAddonId(addon.id)
            const toastId = toast.custom('loading', t('common.importTitle'), t('common.pleaseWait'))

            try {
                const result = (await desktopApi.addons.installStore({
                    id: addon.id,
                    downloadUrl,
                    title: addon.name,
                    openAfterInstall: false,
                    releaseChannel: channel,
                    reviewReleaseId: catalogTab === 'moderation' ? release.id : undefined,
                    legacyAddonRestrictionsOverrideGroup: localOverrides[CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions]?.group,
                })) as {
                    reason?: string
                    success?: boolean
                }
                if (result?.reason === 'LEGACY_ADDON_UPDATE_DISABLED') {
                    toast.custom('error', t('common.errorTitle'), t('extensions.storeUpdateUnavailable'), { id: toastId })
                    return
                }
                if (!result?.success) throw new Error(result?.reason || 'INSTALL_FAILED')

                const nextInstalledAddons = await desktopApi.addons.list()
                setInstalledAddons(Array.isArray(nextInstalledAddons) ? nextInstalledAddons : [])
                toast.custom('success', t('common.doneTitle'), t('store.installComplete', { title: addon.name }), { id: toastId })
            } catch (error: any) {
                toast.custom('error', t('common.errorTitle'), t('store.installFailed', { title: addon.name }), { id: toastId })
                console.error('[Store] failed to install addon', error)
            } finally {
                setInstallingAddonId(current => (current === addon.id ? null : current))
            }
        },
        [Modals.BASIC_CONFIRMATION, installingAddonId, openModal, setInstalledAddons, setModalState, t, releaseChannel, catalogTab, localOverrides],
    )

    const renderStoreCard = useCallback(
        (addon: StoreAddon, variant: 'poster' | 'list', options?: { forceStatus?: 'pending' | 'rejected' | 'accepted'; installLabel?: string }) => {
            const release = addon.currentRelease
            if (!release) return null

            const installedStoreAddon = installedStoreAddons.get(addon.id)
            const isInstalled = Boolean(installedStoreAddon)
            const hasDownloadUrl = Boolean(release.downloadUrl?.trim())

            return (
                <ExtensionCardStore
                    key={`${variant}:${addon.id}`}
                    variant={variant}
                    eagerVisible={variant === 'list'}
                    title={addon.name}
                    subtitle={release.description}
                    authors={release.authors}
                    status={options?.forceStatus}
                    visibility={release.visibility}
                    downloads={formatAge(release.approvedAt || release.updatedAt, i18n.language)}
                    topRightMeta={new Intl.NumberFormat(i18n.language === 'ru' ? 'ru-RU' : 'en-US').format(addon.downloadCount)}
                    ratingAverage={addon.ratingAverage}
                    ratingCount={releaseChannel === 'stable' && release.releaseChannels?.includes('stable') !== false ? addon.ratingCount : undefined}
                    kind={addon.type}
                    tags={release.tags || []}
                    usedAiDuringDevelopment={release.usedAiDuringDevelopment}
                    usesOfficialTemplate={release.usesOfficialTemplate}
                    backgroundImage={release.bannerUrl || undefined}
                    iconImage={release.avatarUrl || undefined}
                    downloadInstalled={isInstalled}
                    downloadVariant={isInstalled ? 'remove' : 'default'}
                    downloadDisabled={installingAddonId === addon.id || (!isInstalled && !hasDownloadUrl)}
                    animationsEnabledRef={animationsEnabledRef}
                    downloadLabel={
                        isInstalled
                            ? t('store.remove')
                            : installingAddonId === addon.id
                              ? t('common.importing')
                              : hasDownloadUrl
                                ? options?.installLabel || t('store.download')
                                : t('common.notAvailable')
                    }
                    onDownloadClick={() => void handleStoreAddonAction(addon, release, installedStoreAddon)}
                    onAuthorClick={author => {
                        if (author) openModal(Modals.USER_PROFILE, { profileName: author })
                    }}
                    onClick={() => setSelectedAddon(addon)}
                />
            )
        },
        [Modals.USER_PROFILE, handleStoreAddonAction, i18n.language, installedStoreAddons, installingAddonId, openModal, releaseChannel, t],
    )

    const clearInitialShimmerTimers = useCallback(() => {
        if (shimmerFadeTimeoutRef.current !== null) window.clearTimeout(shimmerFadeTimeoutRef.current)
        if (shimmerFadeRafRef.current !== null) window.cancelAnimationFrame(shimmerFadeRafRef.current)
        shimmerFadeTimeoutRef.current = null
        shimmerFadeRafRef.current = null
    }, [])

    useEffect(() => () => clearInitialShimmerTimers(), [clearInitialShimmerTimers])

    useEffect(() => {
        if (loading) return
        if (!shouldRenderCards) {
            clearInitialShimmerTimers()
            setIsInitialShimmerVisible(false)
            setIsInitialShimmerFading(false)
            return
        }
        if (!isInitialShimmerVisible || isInitialShimmerFading) return

        shimmerFadeRafRef.current = window.requestAnimationFrame(() => {
            shimmerFadeRafRef.current = null
            setIsInitialShimmerFading(true)
            shimmerFadeTimeoutRef.current = window.setTimeout(() => {
                shimmerFadeTimeoutRef.current = null
                setIsInitialShimmerVisible(false)
                setIsInitialShimmerFading(false)
            }, INITIAL_SHIMMER_FADE_MS)
        })
    }, [INITIAL_SHIMMER_FADE_MS, clearInitialShimmerTimers, isInitialShimmerFading, isInitialShimmerVisible, loading, shouldRenderCards])

    const scrollNewAddons = (direction: -1 | 1) => {
        const container = newAddonsRef.current
        if (!container) return
        container.scrollBy({ left: direction * Math.max(320, container.clientWidth * 0.82), behavior: 'smooth' })
    }

    const scrollFeatured = (direction: -1 | 1) => {
        setFeaturedDirection(direction)
        setFeaturedIndex(current => {
            const count = featuredAddons.length
            return count ? (current + direction + count) % count : 0
        })
    }

    const featuredDragProps = useCarouselDrag<HTMLElement>({
        mode: 'swipe',
        draggingClassName: st.featuredDragging,
        onSwipe: scrollFeatured,
    })
    const newAddonsDragProps = useCarouselDrag<HTMLDivElement>({
        mode: 'scroll',
        draggingClassName: st.posterRailDragging,
    })

    const renderFeatured = () => {
        const addon = featuredAddon
        const release = addon?.currentRelease
        if (!addon || !release) return null

        const installedAddon = installedStoreAddons.get(addon.id)
        const isInstalled = Boolean(installedAddon)
        const hasDownloadUrl = Boolean(release.downloadUrl?.trim())
        const previewImage = release.previewUrl?.trim()
        const bannerImage = release.bannerUrl?.trim()
        const image = previewImage || bannerImage || fallbackBanner
        const hasImage = Boolean(previewImage || bannerImage)
        const releaseTags = release.tags || []
        const kindBadgeIcon = addon.type === 'theme' ? <MdLightMode /> : addon.type === 'script' ? <MdDataArray /> : <MdLanguage />
        const kindBadgeVariant = addon.type === 'theme' ? 'info' : addon.type === 'script' ? 'warning' : 'success'

        return (
            <section
                key={addon.id}
                className={cn(st.featured, st.featuredClickable, featuredDirection === 1 ? st.featuredEnterNext : st.featuredEnterPrevious)}
                {...featuredDragProps}
                onClick={event => {
                    if (event.target instanceof Element && event.target.closest('button, a')) return
                    setSelectedAddon(addon)
                }}
                onKeyDown={event => {
                    if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return
                    event.preventDefault()
                    setSelectedAddon(addon)
                }}
                role="button"
                tabIndex={0}
                aria-label={addon.name}
            >
                <div className={st.featuredTopline}>
                    <div className={st.featuredIdentity}>
                        {release.avatarUrl ? <img src={release.avatarUrl} alt="" className={st.featuredAvatar} /> : null}
                        <h1 className={st.featuredTitle}>{addon.name}</h1>
                        {releaseChannel === 'stable' && release.releaseChannels?.includes('stable') !== false ? (
                            <AddonRatingBadge average={addon.ratingAverage} />
                        ) : null}
                        {release.visibility && release.visibility !== 'public' ? (
                            <Badge uppercase={false} size="md" variant="info" className={cn(st.metaBadge, st.toneInfo)}>
                                {t(
                                    release.visibility === 'dev'
                                        ? 'extensions.publication.visibilityDev'
                                        : 'extensions.publication.visibilityDeveloper',
                                )}
                            </Badge>
                        ) : null}
                        <Badge uppercase={false} size="md" className={cn(st.metaBadge, st.neutralBadge)} icon={<MdInventory2 />}>
                            {`v${release.version}`}
                        </Badge>
                        <Badge uppercase={false} size="md" className={cn(st.metaBadge, st.neutralBadge)} icon={<MdSchedule />}>
                            {formatAge(release.approvedAt || release.updatedAt, i18n.language)}
                        </Badge>
                        <Badge uppercase={false} size="md" className={cn(st.metaBadge, st.neutralBadge)} icon={<MdDownload />}>
                            {new Intl.NumberFormat(i18n.language === 'ru' ? 'ru-RU' : 'en-US').format(addon.downloadCount)}
                        </Badge>
                    </div>
                    <button
                        type="button"
                        className={cn(st.installButton, isInstalled && st.removeButton)}
                        disabled={installingAddonId === addon.id || (!isInstalled && !hasDownloadUrl)}
                        onClick={() => void handleStoreAddonAction(addon, release, installedAddon)}
                    >
                        <MdDownload aria-hidden="true" />
                        {isInstalled ? t('store.remove') : installingAddonId === addon.id ? t('common.importing') : t('store.download')}
                    </button>
                </div>

                <div className={st.featuredBody}>
                    <div className={st.featuredCopy}>
                        <p className={st.featuredDescription}>{release.description}</p>
                        <div className={st.featuredGroup}>
                            <h2>{t('store.catalog.authors')}</h2>
                            <div className={st.badgeRow}>
                                {release.authors.map((author, index) => (
                                    <button
                                        key={`${author}:${index}`}
                                        type="button"
                                        className={cn(st.authorBadge, st.toneInfo)}
                                        onClick={() => author && openModal(Modals.USER_PROFILE, { profileName: author })}
                                    >
                                        <span aria-hidden="true" />
                                        {author}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {releaseTags.length ? (
                            <div className={st.featuredGroup}>
                                <h2>{t('store.catalog.tags')}</h2>
                                <div className={st.badgeRow}>
                                    <Badge
                                        variant={kindBadgeVariant}
                                        uppercase={false}
                                        size="md"
                                        className={cn(
                                            st.metaBadge,
                                            addon.type === 'theme' ? st.toneInfo : addon.type === 'script' ? st.toneWarning : st.toneSuccess,
                                        )}
                                        icon={kindBadgeIcon}
                                    >
                                        {addon.type === 'theme' ? t('store.kind.theme') : t(`store.kind.${addon.type}`)}
                                    </Badge>
                                    {releaseTags.map(tag => (
                                        <Badge key={tag} uppercase={false} size="md" icon={<MdLabel />} className={cn(st.metaBadge, st.neutralBadge)}>
                                            {tag}
                                        </Badge>
                                    ))}
                                </div>
                            </div>
                        ) : null}
                        {release.githubUrl ? (
                            <div className={cn(st.featuredGroup, st.featuredGroupCompact)}>
                                <h2>{t('store.catalog.links')}</h2>
                                <button type="button" className={st.githubLink} onClick={() => desktopApi.system.openExternal(release.githubUrl!)}>
                                    <FaGithub aria-hidden="true" />
                                    {t('store.catalog.openGithub')}
                                </button>
                            </div>
                        ) : null}
                    </div>
                    <div className={st.featuredMedia}>
                        <img
                            src={image}
                            alt=""
                            className={cn(!hasImage && st.featuredMediaFallback)}
                            onError={event => {
                                event.currentTarget.onerror = null
                                event.currentTarget.src = fallbackBanner
                                event.currentTarget.classList.add(st.featuredMediaFallback)
                            }}
                        />
                    </div>
                </div>
            </section>
        )
    }

    const searchResults = (
        <section className={st.searchResults}>
            <header className={st.searchResultsHeader}>
                <div className={st.searchResultsHeading}>
                    <h2>{t('store.catalog.results')}</h2>
                    <div className={st.searchResultsSort}>
                        <MdFilterAlt aria-hidden="true" />
                        <span>{t(`store.catalog.searchSort.${searchSort}`)}</span>
                    </div>
                </div>
                <DropdownMenu items={searchFilterItems} menuClassName={st.searchFilterMenu} placement="left-start" closeOnSelect={false}>
                    <button type="button" className={st.searchFilterButton} aria-label={t('store.catalog.openFilters')} data-tray-focus="filters">
                        <MdFilterAlt aria-hidden="true" />
                    </button>
                </DropdownMenu>
            </header>
            {activeLoading || isSearchDebouncing ? (
                <div className={st.searchResultsLoading}>
                    <StoreShimmer count={6} variant="list" />
                </div>
            ) : !visibleAddons.length ? (
                <div className={st.storeState}>{t('store.noResults')}</div>
            ) : (
                <StoreVirtualList addons={visibleAddons} scrollElementRef={scrollContainerRef}>
                    {addon => renderStoreCard(addon, 'list', { installLabel: t('layout.installAction') })}
                </StoreVirtualList>
            )}
        </section>
    )

    const selectDetailChannel = useCallback((addonId: string, channel: 'stable' | 'dev', addon: StoreAddon) => {
        setSelectedAddon(current =>
            current?.id === addonId
                ? {
                      ...current,
                      ...addon,
                      ratingAverage: current.ratingAverage,
                      ratingCount: current.ratingCount,
                      myRating: current.myRating,
                  }
                : current,
        )
        setDetailChannel(channel)
        setResolvedDetailRelease(`${addon.id}:${addon.currentRelease?.id}:${channel}`)
    }, [])

    useEffect(() => {
        if (!selectedAddon?.id) {
            ++detailRequestRef.current
            return
        }
        const addonId = selectedAddon.id
        const initialChannel = selectedAddon.currentRelease?.releaseChannels?.includes(releaseChannel)
            ? releaseChannel
            : selectedAddon.currentRelease?.releaseChannels?.includes('stable') === false
              ? 'dev'
              : 'stable'
        const preferredChannel =
            installedAddons.find(addon => addon.storeAddonId === addonId && addon.installSource === 'store')?.storeReleaseChannel ?? initialChannel
        setDetailChannel(initialChannel)
        setResolvedDetailRelease(null)
        if (selectedAddon.currentRelease?.status !== 'accepted') {
            setResolvedDetailRelease(`${addonId}:${selectedAddon.currentRelease?.id}:${initialChannel}`)
            setChannelLoading(false)
            return
        }
        const request = ++detailRequestRef.current
        setChannelLoading(true)
        void Promise.all([fetchStoreAddonUpdates([addonId], 'stable', true), fetchStoreAddonUpdates([addonId], 'dev', true)])
            .then(([stableAddons, devAddons]) => {
                if (request !== detailRequestRef.current) return
                const channelAddons = {
                    stable: stableAddons.find(addon => addon.id === addonId && addon.currentRelease?.releaseChannels?.includes('stable')),
                    dev: devAddons.find(addon => addon.id === addonId && addon.currentRelease?.releaseChannels?.includes('dev')),
                }
                const channel = channelAddons[preferredChannel]
                    ? preferredChannel
                    : channelAddons[initialChannel]
                      ? initialChannel
                      : channelAddons.stable
                        ? 'stable'
                        : 'dev'
                const addon = channelAddons[channel]
                if (!addon?.currentRelease) throw new Error('ADDON_CHANNEL_UNAVAILABLE')
                selectDetailChannel(addonId, channel, addon)
            })
            .catch(error => {
                console.error('[Store] failed to select channel', error)
                if (request === detailRequestRef.current)
                    toast.custom('error', t('common.errorTitle'), t('extensions.publication.channelUnavailable'))
            })
            .finally(() => {
                if (request === detailRequestRef.current) setChannelLoading(false)
            })
        return () => {
            ++detailRequestRef.current
        }
    }, [selectedAddon?.id, releaseChannel, selectDetailChannel])

    const modalAddon = selectedAddon ?? modalAddonRef.current
    const modalInstalledAddon = modalAddon ? installedStoreAddons.get(modalAddon.id) : undefined
    const isSwitchingChannel = Boolean(modalInstalledAddon && (modalInstalledAddon.storeReleaseChannel ?? 'stable') !== detailChannel)
    const content = isSearchMode ? (
        searchResults
    ) : activeLoading ? (
        <div className={st.storeLoading}>
            <StoreShimmer count={6} variant={catalogTab === 'main' ? 'catalog' : 'list'} />
        </div>
    ) : !visibleAddons.length ? (
        <div className={st.storeState}>
            {t(hasSearchOrFilter ? 'store.noResults' : catalogTab === 'moderation' ? 'store.pendingEmpty' : 'store.empty')}
        </div>
    ) : catalogTab !== 'main' ? (
        <section className={st.catalogSection}>
            <header className={st.sectionHeader}>
                <div>
                    <h2>{t(catalogTab === 'moderation' ? 'store.pendingSectionTitle' : 'store.catalog.myAddons')}</h2>
                    {catalogTab === 'moderation' ? <p>{t('store.pendingSectionSubtitle')}</p> : null}
                </div>
            </header>
            <StoreVirtualList addons={visibleAddons} scrollElementRef={scrollContainerRef}>
                {addon => renderStoreCard(addon, 'list', catalogTab === 'moderation' ? { forceStatus: 'pending' } : undefined)}
            </StoreVirtualList>
        </section>
    ) : (
        <>
            {renderFeatured()}

            <div className={st.pagerDots}>
                <button
                    type="button"
                    className={st.pagerArrow}
                    onClick={() => scrollFeatured(-1)}
                    disabled={featuredAddons.length <= 1}
                    aria-label={t('store.catalog.previous')}
                >
                    <MdChevronLeft />
                </button>
                {featuredAddons.map((addon, index) => (
                    <button
                        key={addon.id}
                        type="button"
                        className={cn(st.pagerDot, index === featuredIndex && st.pagerDotActive)}
                        onClick={() => {
                            setFeaturedDirection(index >= featuredIndex ? 1 : -1)
                            setFeaturedIndex(index)
                        }}
                        aria-label={addon.name}
                        aria-current={index === featuredIndex ? 'true' : undefined}
                    />
                ))}
                <button
                    type="button"
                    className={st.pagerArrow}
                    onClick={() => scrollFeatured(1)}
                    disabled={featuredAddons.length <= 1}
                    aria-label={t('store.catalog.next')}
                >
                    <MdChevronRight />
                </button>
            </div>

            <section className={st.catalogSection}>
                <header className={st.sectionHeader}>
                    <h2>{t('store.catalog.newAddons')}</h2>
                    <div className={st.sectionActions}>
                        <button type="button" onClick={() => scrollNewAddons(-1)} aria-label={t('store.catalog.previous')}>
                            <MdChevronLeft />
                        </button>
                        <button type="button" onClick={() => scrollNewAddons(1)} aria-label={t('store.catalog.next')}>
                            <MdChevronRight />
                        </button>
                    </div>
                </header>
                <div ref={newAddonsRef} className={st.posterRail} {...newAddonsDragProps}>
                    {newAddons.map(addon => renderStoreCard(addon, 'poster'))}
                </div>
            </section>

            <section className={st.catalogSection}>
                <header className={st.sectionHeader}>
                    <h2>{t('store.catalog.recentlyUpdated')}</h2>
                </header>
                <div className={st.listShell}>
                    <StoreVirtualList addons={visibleAddons} scrollElementRef={scrollContainerRef}>
                        {addon => renderStoreCard(addon, 'list')}
                    </StoreVirtualList>
                    {isInitialShimmerVisible ? (
                        <div className={cn(st.initialShimmerOverlay, isInitialShimmerFading && st.initialShimmerOverlayHidden)}>
                            <StoreShimmer count={6} />
                        </div>
                    ) : null}
                </div>
            </section>
        </>
    )

    return (
        <PageLayout
            title={selectedAddon ? t('extensions.pageTitle') : t('pages.store.title')}
            titleDetail={
                selectedAddon
                    ? {
                          label: selectedAddon.name,
                          icon: selectedAddon.currentRelease?.avatarUrl || undefined,
                      }
                    : undefined
            }
        >
            <>
                <Scrollbar
                    ref={scrollContainerRef}
                    className={st.containerFix}
                    classNameInner={cn(st.containerFixInner, (activeLoading || isInitialShimmerVisible) && st.containerFixInnerLocked)}
                    onScroll={() => {
                        animationsEnabledRef.current = true
                    }}
                >
                    <main className={st.store} data-tray-draft={installingAddonId ? '' : undefined}>
                        <div className={st.catalogToolbar} ref={toolbarRef}>
                            <Tabs
                                key={isSearchMode ? 'search' : 'catalog'}
                                value={isSearchMode ? '__search__' : catalogTab}
                                onChange={handleCatalogTabChange}
                                className={st.catalogTabsRoot}
                            >
                                <TabList className={cn('ps-tabs-flush', st.catalogTabs)}>
                                    <Tab value="main" data-tray-focus="tab:main">
                                        {t('store.catalog.main')}
                                    </Tab>
                                    <Tab value="owned" data-tray-focus="tab:owned">
                                        {t('store.catalog.myAddons')}
                                    </Tab>
                                    {isDeveloperUser && (
                                        <Tab value="moderation" data-tray-focus="tab:moderation">
                                            {t('store.catalog.moderation')}
                                        </Tab>
                                    )}
                                </TabList>
                            </Tabs>
                            <div className={st.catalogControls}>
                                <DropdownMenu
                                    items={(['stable', 'dev'] as const).map(channel => ({
                                        key: channel,
                                        label: t(`store.catalog.channel.${channel}`),
                                        radio: true,
                                        checked: releaseChannel === channel,
                                        onClick: () => void setReleaseChannel(channel),
                                    }))}
                                    placement="bottom-start"
                                >
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="compact"
                                        className={st.catalogChannel}
                                        uppercase={false}
                                        icon={<MdKeyboardArrowDown />}
                                        iconPosition="right"
                                        aria-label={`${t('extensions.publication.channelLabel')}: ${t(`store.catalog.channel.${releaseChannel}`)}`}
                                        data-tray-focus="release-channel"
                                    >
                                        {t(`store.catalog.channel.${releaseChannel}`)}
                                    </Button>
                                </DropdownMenu>
                                <div
                                    className={st.catalogSearchSlot}
                                    data-tray-focus="search"
                                    data-tray-search={canPersistTraySearch ? '' : undefined}
                                >
                                    <img className={st.catalogSearchIcon} src={staticAsset('assets/icons/package_search.svg')} alt="" />
                                    <SearchBox
                                        value={searchQuery}
                                        onChange={value => {
                                            if (typeof value !== 'string') return
                                            cancelTrayRestore()
                                            setSearchQuery(value)
                                        }}
                                        onFocus={() => {
                                            if (!isSearchMode) scrollContainerRef.current?.scrollTo({ top: 0 })
                                            setIsSearchOpen(true)
                                        }}
                                        onKeyDown={event => {
                                            if (event.key !== 'Escape') return
                                            closeSearch()
                                            if (event.target instanceof HTMLElement) event.target.blur()
                                        }}
                                        placeholder={t('store.catalog.search')}
                                        className={st.catalogSearch}
                                    />
                                </div>
                            </div>
                        </div>

                        {content}
                    </main>
                </Scrollbar>
                {modalAddon ? (
                    <StoreAddonDetailsModal
                        key={modalAddon.id}
                        addon={modalAddon}
                        releaseChannel={detailChannel}
                        isSwitchingChannel={isSwitchingChannel}
                        isOpen={Boolean(selectedAddon)}
                        isInstalled={installedStoreAddons.has(modalAddon.id)}
                        actionDisabled={
                            channelLoading ||
                            ((!modalInstalledAddon || isSwitchingChannel) &&
                                resolvedDetailRelease !== `${modalAddon.id}:${modalAddon.currentRelease?.id}:${detailChannel}`) ||
                            installingAddonId === modalAddon.id ||
                            (!installedStoreAddons.has(modalAddon.id) && !modalAddon.currentRelease?.downloadUrl?.trim())
                        }
                        actionLabel={
                            installedStoreAddons.has(modalAddon.id)
                                ? isSwitchingChannel
                                    ? t('extensions.publication.switchChannel')
                                    : t('store.remove')
                                : installingAddonId === modalAddon.id
                                  ? t('common.importing')
                                  : modalAddon.currentRelease?.downloadUrl?.trim()
                                    ? t('layout.installAction')
                                    : t('common.notAvailable')
                        }
                        currentUserId={user.id}
                        currentUserAvatarHash={user.avatarHash}
                        currentUserAvatarType={user.avatarType}
                        relatedAddons={addons.filter(addon => addon.id !== modalAddon.id && addon.currentRelease).slice(0, 8)}
                        installingAddonId={installingAddonId}
                        isAddonInstalled={addonId => installedStoreAddons.has(addonId)}
                        onAction={() => {
                            if (!modalAddon.currentRelease) return
                            setSelectedAddon(null)
                            void handleStoreAddonAction(
                                modalAddon,
                                modalAddon.currentRelease,
                                installedStoreAddons.get(modalAddon.id),
                                detailChannel,
                                isSwitchingChannel,
                            )
                        }}
                        onRelatedAddonAction={relatedAddon => {
                            if (!relatedAddon.currentRelease) return
                            void handleStoreAddonAction(
                                relatedAddon,
                                relatedAddon.currentRelease,
                                installedStoreAddons.get(relatedAddon.id),
                                releaseChannel,
                            )
                        }}
                        onRelatedAddonSelect={setSelectedAddon}
                        onAuthorClick={author => {
                            setSelectedAddon(null)
                            openModal(Modals.USER_PROFILE, { profileName: author })
                        }}
                        onRatingChange={handleRatingChange}
                        onClose={() => setSelectedAddon(null)}
                    />
                ) : null}
            </>
        </PageLayout>
    )
}
