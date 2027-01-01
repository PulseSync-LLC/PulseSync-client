import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useReactiveVar } from '@apollo/client/react'
import cn from 'clsx'
import debounce from 'lodash.debounce'
import { useTranslation } from 'react-i18next'
import { MdKeyboardArrowDown, MdKeyboardArrowUp, MdSearch } from 'react-icons/md'

import { useModalContext } from '@app/providers/modal'
import { getUserGridMetrics, SORT_FIELDS, sortUsers, USER_CARD_HEIGHT, USER_CARD_MIN_WIDTH } from '@pages/users/model/userList'
import UsersVirtualGrid from '@pages/users/ui/UsersVirtualGrid'
import PageLayout from '@widgets/layout/PageLayout'
import { profileAccessRevision } from '@features/friendships/api'
import { getUsersPage } from '@entities/user/api/getUsersPage'
import UserContext from '@entities/user/model/context'
import { getBannerMediaUrls } from '@shared/lib/mediaVariants'
import { readTrayPageState, useCanPersistTraySearch, useTrayPageState } from '@shared/lib/trayPageState'
import { Banner } from '@shared/ui/PSUI/Image'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'
import UsersShimmer from '@shared/ui/PSUI/Shimmer/variants/UsersShimmer'
import toast from '@shared/ui/toast'

import * as s from '@pages/users/users.module.scss'

import type { PublicUser } from '@entities/user/model/user.interface'
import type { SortState, UserGridMetrics } from '@pages/users/model/userList'

type UsersTrayState = { search: string; sorting: SortState }
type UsersQuery = { perPage: number; sorting: SortState; search: string }

const USER_SEARCH_DELAY_MS = 300

function isUsersTrayState(value: unknown): value is UsersTrayState {
    if (!value || typeof value !== 'object') return false
    const { search, sorting } = value as Partial<UsersTrayState>
    return (
        typeof search === 'string' &&
        Array.isArray(sorting) &&
        sorting.length === 1 &&
        SORT_FIELDS.includes(sorting[0]?.id) &&
        typeof sorting[0].desc === 'boolean'
    )
}

export default function UsersPage() {
    const { user } = useContext(UserContext)
    return <UsersDirectory key={user.id} />
}

function UsersDirectory() {
    const INITIAL_SHIMMER_FADE_MS = 180
    const accessRevision = useReactiveVar(profileAccessRevision)
    const { user } = useContext(UserContext)
    const [remembered] = useState(() => readTrayPageState('users', user.id, isUsersTrayState))
    const [restoringScroll, setRestoringScroll] = useState(Boolean(remembered?.scrollTop))

    const [loading, setLoading] = useState(true)
    const [isFetchingMore, setIsFetchingMore] = useState(false)
    const [hasLoadMoreError, setHasLoadMoreError] = useState(false)
    const [users, setUsers] = useState<PublicUser[]>([])
    const { id, username, nickname, avatarHash, avatarType, bannerHash, bannerType } = user
    const displayedUsers = useMemo(() => {
        const index = users.findIndex(item => item.id === id)
        if (index === -1) return users
        return users.with(index, { ...users[index], username, nickname, avatarHash, avatarType, bannerHash, bannerType })
    }, [users, id, username, nickname, avatarHash, avatarType, bannerHash, bannerType])
    const [page, setPage] = useState(1)
    const [maxPages, setMaxPages] = useState(1)
    const [hasMore, setHasMore] = useState(false)
    const [sorting, setSorting] = useState<SortState>(remembered?.state.sorting ?? [{ id: 'lastOnline', desc: true }])
    const [search, setSearch] = useState(remembered?.state.search ?? '')
    const canPersistTraySearch = useCanPersistTraySearch(search)
    const [indicatorStyle, setIndicatorStyle] = useState({ left: 0, width: 0 })
    const [isHeaderHovered, setIsHeaderHovered] = useState(false)
    const [isInitialShimmerVisible, setIsInitialShimmerVisible] = useState(true)
    const [isInitialShimmerFading, setIsInitialShimmerFading] = useState(false)

    const inputRef = useRef<HTMLInputElement>(null)
    const containerRef = useRef<HTMLDivElement>(null)
    const headerRef = useRef<HTMLDivElement>(null)
    const userPageRef = useRef<HTMLDivElement>(null)
    const loadMoreRef = useRef<HTMLDivElement>(null)
    const sortRefs = useRef<(HTMLDivElement | null)[]>(SORT_FIELDS.map(() => null))
    const queryKeyRef = useRef(0)
    const pageRequestPendingRef = useRef(false)
    const endCursorRef = useRef<string | null>(null)
    const legacyPaginationRef = useRef(false)
    const animationsEnabledRef = useRef(false)
    const scrollDirectionRef = useRef<'up' | 'down'>('down')
    const lastScrollTopRef = useRef(0)
    const shimmerFadeTimeoutRef = useRef<number | null>(null)
    const shimmerFadeRafRef = useRef<number | null>(null)
    const queryParamsRef = useRef<UsersQuery>({
        perPage: 0,
        sorting,
        search: '',
    })
    const { t } = useTranslation()
    const { Modals, openModal } = useModalContext()
    const [gridMetrics, setGridMetrics] = useState<UserGridMetrics | null>(null)
    const [gridScrollMargin, setGridScrollMargin] = useState(0)
    const cancelTrayRestore = useTrayPageState('users', user.id, containerRef, remembered, !loading && !restoringScroll, () => ({ search, sorting }))

    const openProfile = useCallback(
        (profileName: string) => {
            if (profileName) openModal(Modals.USER_PROFILE, { profileName })
        },
        [Modals.USER_PROFILE, openModal],
    )

    const setSortRef =
        (idx: number) =>
        (el: HTMLDivElement | null): void => {
            sortRefs.current[idx] = el
        }

    const measureGrid = useCallback(() => {
        const container = containerRef.current
        const userPage = userPageRef.current

        if (!container || !userPage) return

        const userPageStyles = window.getComputedStyle(userPage)
        const paddingLeft = Number.parseFloat(userPageStyles.paddingLeft) || 0
        const paddingRight = Number.parseFloat(userPageStyles.paddingRight) || 0
        const paddingTop = Number.parseFloat(userPageStyles.paddingTop) || 0
        const contentWidth = Math.max(USER_CARD_MIN_WIDTH, userPage.clientWidth - paddingLeft - paddingRight)
        const topOffset = Math.max(0, userPage.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop + paddingTop)
        setGridScrollMargin(topOffset)
        const availableHeight = Math.max(USER_CARD_HEIGHT, container.clientHeight - topOffset)
        const nextMetrics = getUserGridMetrics(contentWidth, availableHeight)

        setGridMetrics(prevMetrics => {
            if (
                prevMetrics &&
                prevMetrics.columns === nextMetrics.columns &&
                prevMetrics.visibleRows === nextMetrics.visibleRows &&
                prevMetrics.visibleCount === nextMetrics.visibleCount &&
                prevMetrics.perPage === nextMetrics.perPage &&
                prevMetrics.prefetchOffsetPx === nextMetrics.prefetchOffsetPx
            ) {
                return prevMetrics
            }

            return nextMetrics
        })
    }, [])

    const calculateIndicator = useCallback((index: number) => {
        const el = sortRefs.current[index]
        if (el && el.parentElement) {
            const rect = el.getBoundingClientRect()
            const containerRect = el.parentElement.getBoundingClientRect()
            const nextLeft = rect.left - containerRect.left
            const nextWidth = rect.width

            setIndicatorStyle(prevStyle => {
                if (prevStyle.left === nextLeft && prevStyle.width === nextWidth) {
                    return prevStyle
                }

                return {
                    left: nextLeft,
                    width: nextWidth,
                }
            })
        }
    }, [])

    const fetchUsers = useCallback(
        async (page_: number, perPage_: number, sorting_: SortState, search_: string, mode: 'replace' | 'append', queryKey: number) => {
            if (mode === 'append') {
                setIsFetchingMore(true)
            } else {
                setLoading(true)
            }

            try {
                const useCursor = mode === 'append' && sorting_.length === 1 && sorting_[0].id === 'createdAt' && sorting_[0].desc
                const { payload, legacy } = await getUsersPage({
                    page: page_,
                    perPage: perPage_,
                    sorting: sorting_,
                    search: search_,
                    after: useCursor ? endCursorRef.current : null,
                    includeTotalPages: mode === 'replace',
                    legacy: legacyPaginationRef.current,
                })

                if (queryKey !== queryKeyRef.current) return
                legacyPaginationRef.current = legacy

                if (payload) {
                    const raw: PublicUser[] = Array.isArray(payload.users) ? payload.users : []
                    const nextUsers = sortUsers(raw, sorting_)
                    endCursorRef.current = payload.endCursor ?? null
                    setHasMore(typeof payload.hasMore === 'boolean' ? payload.hasMore : page_ < (payload.totalPages || 1))

                    setUsers(prevUsers => {
                        if (mode !== 'append') return nextUsers

                        const byId = new Map(prevUsers.map(user => [user.id, user]))
                        for (const user of nextUsers) byId.set(user.id, user)
                        return [...byId.values()]
                    })
                    setMaxPages(previous => Math.max(page_, payload.totalPages ?? previous))
                    setPage(page_)
                    if (mode === 'append') setHasLoadMoreError(false)
                } else {
                    if (mode !== 'append') setUsers([])
                    setMaxPages(1)
                    setHasMore(false)
                    endCursorRef.current = null
                }
            } catch (e) {
                if (queryKey !== queryKeyRef.current) return
                console.error(e)
                if (mode === 'append') {
                    setHasLoadMoreError(true)
                }
                toast.custom('error', t('common.errorTitle'), t('users.fetchError'))
            } finally {
                if (queryKey === queryKeyRef.current) {
                    pageRequestPendingRef.current = false
                    if (mode === 'append') setIsFetchingMore(false)
                    else setLoading(false)
                }
            }
        },
        [t],
    )

    const getPT = useCallback(() => Math.round(window.innerHeight * 0.15), [])
    const [pt, setPt] = useState(getPT())

    const fallbackGridMetrics = useMemo(() => {
        const estimatedWidth = typeof window === 'undefined' ? USER_CARD_MIN_WIDTH : Math.max(window.innerWidth - 80, USER_CARD_MIN_WIDTH)
        const estimatedHeight = typeof window === 'undefined' ? USER_CARD_HEIGHT : Math.max(window.innerHeight - pt - 140, USER_CARD_HEIGHT)

        return getUserGridMetrics(estimatedWidth, estimatedHeight)
    }, [pt])

    const effectiveGridMetrics = gridMetrics ?? fallbackGridMetrics
    const perPage = gridMetrics?.perPage ?? 0
    const shouldRenderUsers = users.length > 0

    const clearInitialShimmerTimers = useCallback(() => {
        if (shimmerFadeTimeoutRef.current !== null) {
            window.clearTimeout(shimmerFadeTimeoutRef.current)
            shimmerFadeTimeoutRef.current = null
        }

        if (shimmerFadeRafRef.current !== null) {
            window.cancelAnimationFrame(shimmerFadeRafRef.current)
            shimmerFadeRafRef.current = null
        }
    }, [])

    useLayoutEffect(() => {
        const syncLayout = () => {
            setPt(prevPt => {
                const nextPt = getPT()
                return prevPt === nextPt ? prevPt : nextPt
            })
            measureGrid()
            calculateIndicator(SORT_FIELDS.indexOf(sorting[0].id))
        }

        syncLayout()

        const debouncedSyncLayout = debounce(syncLayout, 120)
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => debouncedSyncLayout())

        if (observer) {
            ;[containerRef.current, headerRef.current, userPageRef.current].forEach(element => {
                if (element) observer.observe(element)
            })
        }

        window.addEventListener('resize', debouncedSyncLayout)

        return () => {
            debouncedSyncLayout.cancel()
            observer?.disconnect()
            window.removeEventListener('resize', debouncedSyncLayout)
        }
    }, [calculateIndicator, getPT, measureGrid, sorting])

    useLayoutEffect(() => {
        if (!perPage) return

        const previousQuery = queryParamsRef.current
        queryParamsRef.current = { perPage, sorting, search }
        const queryKey = ++queryKeyRef.current
        pageRequestPendingRef.current = true

        const loadFirstPage = () => {
            animationsEnabledRef.current = false
            scrollDirectionRef.current = 'down'
            lastScrollTopRef.current = 0
            clearInitialShimmerTimers()
            setIsInitialShimmerVisible(true)
            setIsInitialShimmerFading(false)

            setPage(1)
            setMaxPages(1)
            setHasMore(false)
            endCursorRef.current = null
            setUsers([])
            setIsFetchingMore(false)
            setHasLoadMoreError(false)

            void fetchUsers(1, perPage, sorting, search, 'replace', queryKey)
        }

        const isSearchEdit = previousQuery.perPage === perPage && previousQuery.sorting === sorting && previousQuery.search !== search
        const timeout = isSearchEdit ? window.setTimeout(loadFirstPage, USER_SEARCH_DELAY_MS) : null
        if (timeout === null) loadFirstPage()

        return () => {
            if (timeout !== null) window.clearTimeout(timeout)
            queryKeyRef.current += 1
        }
    }, [accessRevision, clearInitialShimmerTimers, fetchUsers, perPage, search, sorting])

    useEffect(() => {
        return () => {
            clearInitialShimmerTimers()
        }
    }, [clearInitialShimmerTimers])

    useEffect(() => {
        if (loading) return

        if (!shouldRenderUsers) {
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
    }, [INITIAL_SHIMMER_FADE_MS, clearInitialShimmerTimers, isInitialShimmerFading, isInitialShimmerVisible, loading, shouldRenderUsers])

    useLayoutEffect(() => {
        const activeIndex = SORT_FIELDS.indexOf(sorting[0].id)
        const timer = setTimeout(() => calculateIndicator(activeIndex), 0)
        return () => clearTimeout(timer)
    }, [calculateIndicator, sorting])

    useEffect(() => {
        const container = containerRef.current
        if (!restoringScroll || !remembered || !container || loading || isFetchingMore || pageRequestPendingRef.current) return

        if (!hasMore || hasLoadMoreError || container.scrollHeight - container.clientHeight >= remembered.scrollTop) {
            setRestoringScroll(false)
            return
        }

        pageRequestPendingRef.current = true
        const { perPage, sorting, search } = queryParamsRef.current
        void fetchUsers(page + 1, perPage, sorting, search, 'append', queryKeyRef.current)
    }, [fetchUsers, hasLoadMoreError, hasMore, isFetchingMore, loading, page, remembered, restoringScroll])

    useEffect(() => {
        const root = containerRef.current
        const target = loadMoreRef.current

        if (!root || !target || restoringScroll || loading || isFetchingMore || hasLoadMoreError || !hasMore) return

        const queryKey = queryKeyRef.current
        let active = true
        const observer = new IntersectionObserver(
            entries => {
                const entry = entries[0]
                if (!active || queryKey !== queryKeyRef.current || !entry?.isIntersecting || pageRequestPendingRef.current) return

                active = false
                observer.disconnect()
                pageRequestPendingRef.current = true
                const currentQuery = queryParamsRef.current
                void fetchUsers(page + 1, currentQuery.perPage, currentQuery.sorting, currentQuery.search, 'append', queryKey)
            },
            {
                root,
                rootMargin: `0px 0px ${effectiveGridMetrics.prefetchOffsetPx}px 0px`,
                threshold: 0.1,
            },
        )

        observer.observe(target)
        return () => {
            active = false
            observer.disconnect()
        }
    }, [effectiveGridMetrics.prefetchOffsetPx, fetchUsers, hasLoadMoreError, hasMore, isFetchingMore, loading, page, restoringScroll])

    const handleSort = useCallback(
        (field: string) => {
            cancelTrayRestore()
            setRestoringScroll(false)
            setSorting(prev => (prev[0].id === field ? [{ id: field as any, desc: !prev[0].desc }] : [{ id: field as any, desc: true }]))
        },
        [cancelTrayRestore],
    )

    const getSortIcon = useCallback(
        (field: string) => {
            if (sorting[0].id !== (field as any)) return null
            return sorting[0].desc ? <MdKeyboardArrowDown className={s.sortIcon} /> : <MdKeyboardArrowUp className={s.sortIcon} />
        },
        [sorting],
    )

    const defaultBackground = useMemo(
        () => ({
            display: 'flex',
            alignItems: 'stretch',
            padding: `${pt}px 40px 12px 40px`,
            backgroundImage: 'linear-gradient(180deg, color-mix(in srgb, var(--background) 38%, transparent) 0%, var(--background) 100%)',
            backgroundColor: 'var(--background)',
            backgroundRepeat: 'no-repeat',
            backgroundPosition: 'center center',
            backgroundSize: 'cover',
        }),
        [pt],
    )

    const [bannerUser, setBannerUser] = useState<PublicUser | null>(null)

    useEffect(() => {
        let cancelled = false
        const usersWithBanner = users.filter(u => !u.profileClosed && u.bannerHash)

        const loadBanner = (urls: string[], onSuccess: (url: string) => void, onError: () => void) => {
            const tryLoad = (idx: number) => {
                if (cancelled) return
                if (idx >= urls.length) {
                    onError()
                    return
                }

                const candidate = urls[idx]
                const img = new window.Image()
                img.onload = () => {
                    if (!cancelled) onSuccess(candidate)
                }
                img.onerror = () => {
                    tryLoad(idx + 1)
                }
                img.src = candidate
            }

            tryLoad(0)
        }

        const checkBanner = (list: PublicUser[], idx = 0) => {
            if (idx >= list.length) {
                if (!cancelled) setBannerUser(null)
                return
            }

            const media = getBannerMediaUrls({
                hash: list[idx].bannerHash,
                ext: list[idx].bannerType,
            })

            if (!media?.src) {
                checkBanner(list, idx + 1)
                return
            }

            loadBanner(
                [media.src],
                () => setBannerUser(list[idx]),
                () => checkBanner(list, idx + 1),
            )
        }

        if (usersWithBanner.length) {
            checkBanner(usersWithBanner)
        } else {
            setBannerUser(null)
        }

        return () => {
            cancelled = true
        }
    }, [users])

    return (
        <PageLayout title={t('users.pageTitle')}>
            <Scrollbar
                className={s.containerFix}
                classNameInner={cn(s.containerFixInner, loading && s.containerFixInnerLocked)}
                ref={containerRef}
                onScroll={event => {
                    const nextScrollTop = event.currentTarget?.scrollTop ?? containerRef.current?.scrollTop ?? 0
                    animationsEnabledRef.current = true
                    if (nextScrollTop > lastScrollTopRef.current) {
                        scrollDirectionRef.current = 'down'
                    } else if (nextScrollTop < lastScrollTopRef.current) {
                        scrollDirectionRef.current = 'up'
                    }
                    lastScrollTopRef.current = nextScrollTop
                }}
            >
                <div
                    ref={headerRef}
                    style={defaultBackground}
                    className={s.headerSection}
                    onMouseEnter={() => setIsHeaderHovered(true)}
                    onMouseLeave={() => setIsHeaderHovered(false)}
                >
                    {bannerUser && users.includes(bannerUser) && (
                        <>
                            <Banner
                                className={s.headerBannerImage}
                                hash={bannerUser.bannerHash}
                                ext={bannerUser.bannerType}
                                sizes="100vw"
                                alt=""
                                allowAnimate={isHeaderHovered}
                            />
                            <div className={s.headerBannerGradient} />
                        </>
                    )}
                    <div className={s.topSection}>
                        <h1 className={s.title}>{t('users.title')}</h1>
                        <div className={s.searchContainer} onClick={() => inputRef.current?.focus()}>
                            <input
                                ref={inputRef}
                                data-tray-focus="search"
                                data-tray-search={canPersistTraySearch ? '' : undefined}
                                type="text"
                                placeholder={t('users.searchPlaceholder')}
                                value={search}
                                onChange={e => {
                                    cancelTrayRestore()
                                    setRestoringScroll(false)
                                    setSearch(e.target.value)
                                }}
                                className={s.searchInput}
                            />
                            <div className={s.searchIconWrapper}>
                                <MdSearch className={s.searchIcon} />
                            </div>
                        </div>
                    </div>
                    <div className={s.sortOptions}>
                        {SORT_FIELDS.map((field, idx) => (
                            <div
                                key={field}
                                ref={setSortRef(idx)}
                                className={cn(s.sortOption, sorting[0].id === field && s.active)}
                                onClick={() => handleSort(field)}
                            >
                                {
                                    {
                                        lastOnline: t('users.sort.lastOnline'),
                                        createdAt: t('users.sort.createdAt'),
                                        username: t('users.sort.username'),
                                    }[field]
                                }{' '}
                                {getSortIcon(field)}
                            </div>
                        ))}
                        <div className={s.indicator} style={{ left: `${indicatorStyle.left}px`, width: `${indicatorStyle.width}px` }} />
                    </div>
                </div>
                <div ref={userPageRef} className={s.userPage}>
                    {shouldRenderUsers ? (
                        <>
                            <div className={s.initialContentShell}>
                                <UsersVirtualGrid
                                    users={displayedUsers}
                                    columns={effectiveGridMetrics.columns}
                                    scrollElementRef={containerRef}
                                    scrollMargin={gridScrollMargin}
                                    openProfile={openProfile}
                                    animationsEnabledRef={animationsEnabledRef}
                                    scrollDirectionRef={scrollDirectionRef}
                                />
                                {isInitialShimmerVisible && (
                                    <div className={cn(s.initialShimmerOverlay, isInitialShimmerFading && s.initialShimmerOverlayHidden)}>
                                        <UsersShimmer count={effectiveGridMetrics.visibleCount} />
                                    </div>
                                )}
                            </div>
                            <div ref={loadMoreRef} className={s.loadMoreSentinel} aria-hidden="true" />
                            {maxPages > 1 && (
                                <div className={s.paginationStatus}>
                                    <span>
                                        {page} / {maxPages}
                                    </span>
                                </div>
                            )}
                            {isFetchingMore && (
                                <div className={s.loadMoreShimmer}>
                                    <UsersShimmer count={effectiveGridMetrics.columns} />
                                </div>
                            )}
                        </>
                    ) : loading ? (
                        <UsersShimmer count={effectiveGridMetrics.visibleCount} />
                    ) : (
                        !loading && <div className={s.noResults}>{t('users.noResults')}</div>
                    )}
                </div>
            </Scrollbar>
        </PageLayout>
    )
}
