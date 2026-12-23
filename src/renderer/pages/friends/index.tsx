import { useContext, useEffect, useState } from 'react'

import { skipToken, useApolloClient, useMutation, useQuery } from '@apollo/client/react'
import { Button, IconButton } from '@pulsesync/uikit/actions'
import { Avatar } from '@pulsesync/uikit/data-display'
import { Skeleton } from '@pulsesync/uikit/feedback'
import { SearchBox } from '@pulsesync/uikit/inputs'
import { Typography } from '@pulsesync/uikit/layout'
import { DropdownMenu } from '@pulsesync/uikit/navigation'
import { useTranslation } from 'react-i18next'
import {
    MdArrowBack,
    MdArrowForward,
    MdCheck,
    MdClose,
    MdMailOutline,
    MdMoreHoriz,
    MdPeopleOutline,
    MdPersonAdd,
    MdPersonRemove,
    MdSearch,
} from 'react-icons/md'
import { useSearchParams } from 'react-router'

import PageLayout from '@widgets/layout/PageLayout'
import {
    FRIENDSHIP,
    getFriendshipErrorKey,
    getOnlineFriends,
    invalidateFriendshipLists,
    MY_FRIENDSHIPS,
    refreshExpiredFriendshipLists,
    SEARCH_FRIEND_CANDIDATES,
    SEND_FRIEND_REQUEST,
    UPDATE_FRIENDSHIP,
} from '@features/friendships/api'
import { useFriendshipUpdates } from '@features/friendships/useFriendshipUpdates'
import UserContext from '@entities/user/model/context'
import { getAvatarMediaUrls } from '@shared/lib/mediaVariants'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'
import TooltipButton from '@shared/ui/tooltip_button'

import FriendProfile from './FriendProfile'

import * as styles from './friends.module.scss'

import type { FriendCandidate, FriendshipAction, FriendshipEntry, FriendshipUser } from '@features/friendships/api'
import type { ReactNode } from 'react'

const sections = {
    friends: { label: 'title', kind: 'FRIENDS' },
    incoming: { label: 'incoming', kind: 'INCOMING' },
    outgoing: { label: 'outgoing', kind: 'OUTGOING' },
} as const

const requestSections = ['incoming', 'outgoing'] as const

type Section = keyof typeof sections | 'online' | 'search'
type Person = FriendCandidate
type OnlineList = { state: 'loading' | 'error' } | { state: 'ready'; items: FriendshipEntry[] }

function nameOf(person: FriendshipUser) {
    return person.nickname || person.username
}

function PersonRow({ person, active, onSelect, children }: { person: Person; active: boolean; onSelect: () => void; children: ReactNode }) {
    const name = nameOf(person)
    const media = getAvatarMediaUrls({ hash: person.avatarHash, ext: person.avatarType })

    return (
        <li className={styles.row} data-selected={active}>
            <Button
                type="button"
                aria-current={active ? 'true' : undefined}
                variant="ghost"
                size="compact"
                uppercase={false}
                className={styles.person}
                onClick={onSelect}
            >
                <span className={styles.personContent}>
                    <Avatar
                        src={media?.src}
                        srcSet={media?.srcSet}
                        sizes="32px"
                        size="sm"
                        shape="rounded"
                        className={styles.rowAvatar}
                        fallback={Array.from(name)[0]}
                        loading="lazy"
                    />
                    <span className={styles.personIdentity}>
                        <span className={styles.personName}>{name}</span>
                        {name.toLowerCase() !== person.username.toLowerCase() && <span className={styles.personHandle}>@{person.username}</span>}
                    </span>
                </span>
            </Button>
            {children}
        </li>
    )
}

export default function FriendsPage() {
    const { t } = useTranslation()
    const { user } = useContext(UserContext)
    const client = useApolloClient()
    const [params, setParams] = useSearchParams()
    const requestedTab = params.get('tab')
    const tab =
        requestedTab === 'incoming' || requestedTab === 'outgoing' || requestedTab === 'online' || requestedTab === 'search'
            ? requestedTab
            : 'friends'
    const viewingRequests = tab === 'incoming' || tab === 'outgoing'
    const viewingOnline = tab === 'online'
    const [page, setPage] = useState(1)
    const [searchText, setSearchText] = useState('')
    const [selectedId, setSelectedId] = useState<string>()
    const [busy, setBusy] = useState(false)
    const [actionError, setActionError] = useState<string>()
    const [onlineList, setOnlineList] = useState<OnlineList>({ state: 'loading' })
    const [onlineRevision, setOnlineRevision] = useState(0)

    const list = useQuery(
        MY_FRIENDSHIPS,
        tab === 'search' || viewingOnline ? skipToken : { variables: { kind: sections[tab].kind, page }, fetchPolicy: 'cache-first' },
    )
    const search = useQuery(
        SEARCH_FRIEND_CANDIDATES,
        tab === 'search' && searchText ? { variables: { search: searchText }, fetchPolicy: 'network-only' } : skipToken,
    )
    const [send] = useMutation(SEND_FRIEND_REQUEST, { refetchQueries: [FRIENDSHIP] })
    const [update] = useMutation(UPDATE_FRIENDSHIP, { refetchQueries: [FRIENDSHIP] })
    const currentQuery = tab === 'search' ? search : list
    const loading = viewingOnline ? onlineList.state === 'loading' : currentQuery.loading
    const loadError = viewingOnline ? onlineList.state === 'error' : Boolean(currentQuery.error)
    const entries = viewingOnline ? (onlineList.state === 'ready' ? onlineList.items : []) : (list.data?.myFriendships.items ?? [])
    const people: Person[] =
        tab === 'search'
            ? searchText
                ? (search.data?.getUsersWithPagination.users.filter(person => person.id !== user.id) ?? [])
                : []
            : entries.map(({ user: person, id, kind }) => ({ ...person, friendship: { id, kind } }))
    const selected = people.find(person => person.id === selectedId) ?? people[0]
    const showProfilePane = Boolean(selected) || loading

    useEffect(() => {
        refreshExpiredFriendshipLists(client)
    }, [client, tab, page])

    useEffect(() => {
        if (!viewingOnline) return
        const controller = new AbortController()
        void getOnlineFriends(client, controller.signal).then(
            items => {
                if (!controller.signal.aborted) setOnlineList({ state: 'ready', items })
            },
            () => {
                if (!controller.signal.aborted) setOnlineList({ state: 'error' })
            },
        )
        return () => {
            controller.abort()
            setOnlineList({ state: 'loading' })
        }
    }, [client, viewingOnline, onlineRevision])

    const refresh = async () => {
        if (viewingOnline) {
            setOnlineList({ state: 'loading' })
            setOnlineRevision(revision => revision + 1)
        } else if (tab !== 'search' || searchText) {
            await currentQuery.refetch()
        }
    }
    useFriendshipUpdates(async () => {
        if (tab === 'search' || viewingOnline) await refresh()
    })

    const switchSection = (next: Section) => {
        setSelectedId(undefined)
        setActionError(undefined)
        setPage(1)
        if (next !== tab) setParams(next === 'friends' ? {} : { tab: next })
    }

    const submitSearch = (value: string) => {
        if (busy) return
        const query = value.trim().replace(/^@/, '')
        if (query.length < 2) return
        setSearchText(query)
        switchSection('search')
        if (tab === 'search' && query === searchText) void search.refetch().catch(() => undefined)
    }

    const apply = async (person: Person, action: 'SEND' | FriendshipAction) => {
        setBusy(true)
        setActionError(undefined)
        try {
            if (action === 'SEND') await send({ variables: { userId: person.id } })
            else if (person.friendship) await update({ variables: { friendshipId: person.friendship.id, action } })
            invalidateFriendshipLists(client)
            if (tab === 'search' || viewingOnline) await refresh()
            else {
                const { data } = await list.refetch()
                if (page > 1 && !data?.myFriendships.items.length) setPage(page - 1)
            }
        } catch (error) {
            setActionError(getFriendshipErrorKey(error))
        } finally {
            setBusy(false)
        }
    }

    const actionButton = (person: Person, action: 'SEND' | 'ACCEPT' | 'DECLINE' | 'CANCEL', label: string, icon: ReactNode) => (
        <TooltipButton as="span" side="top" tooltipText={label}>
            <IconButton
                size="compact"
                variant="ghost"
                aria-label={`${label} · ${nameOf(person)}`}
                disabled={busy}
                onClick={() => void apply(person, action)}
            >
                {icon}
            </IconButton>
        </TooltipButton>
    )

    const rowActions = (person: Person) => {
        switch (person.friendship?.kind) {
            case 'FRIENDS': {
                const label = t('pages.friends.actionsFor', { name: nameOf(person) })
                return (
                    <TooltipButton as="span" side="top" tooltipText={label}>
                        <DropdownMenu
                            placement="bottom-end"
                            items={[
                                {
                                    key: 'remove',
                                    label: t('pages.friends.remove'),
                                    icon: <MdPersonRemove />,
                                    onClick: () => void apply(person, 'REMOVE'),
                                },
                            ]}
                        >
                            <IconButton size="compact" variant="ghost" aria-label={label} disabled={busy}>
                                <MdMoreHoriz />
                            </IconButton>
                        </DropdownMenu>
                    </TooltipButton>
                )
            }
            case 'INCOMING':
                return (
                    <>
                        {actionButton(person, 'ACCEPT', t('pages.friends.accept'), <MdCheck />)}
                        {actionButton(person, 'DECLINE', t('pages.friends.decline'), <MdClose />)}
                    </>
                )
            case 'OUTGOING':
                return actionButton(person, 'CANCEL', t('pages.friends.cancel'), <MdClose />)
            default:
                return actionButton(person, 'SEND', t('profile.friendButton.addFriend'), <MdPersonAdd />)
        }
    }

    const sectionLabel = t(`pages.friends.${tab === 'search' ? 'addFriend' : viewingOnline ? 'online' : sections[tab].label}`)
    const EmptyIcon = tab === 'search' ? MdSearch : viewingRequests ? MdMailOutline : MdPeopleOutline
    const tabs = [
        { id: 'online', label: t('pages.friends.online'), active: viewingOnline },
        { id: 'friends', label: t('pages.friends.all'), active: tab === 'friends' },
        { id: 'incoming', label: t('pages.friends.requests'), active: viewingRequests },
    ] as const

    return (
        <PageLayout title={t('pages.friends.title')} titleDetail={selected ? { label: nameOf(selected) } : undefined} className={styles.page}>
            <nav className={styles.tabs} aria-label={t('pages.friends.title')}>
                {tabs.map(({ id, label, active }) => (
                    <Button
                        key={id}
                        type="button"
                        size="compact"
                        variant="ghost"
                        className={styles.tab}
                        uppercase={false}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => !active && switchSection(id)}
                    >
                        {label}
                    </Button>
                ))}
                <Button
                    type="button"
                    size="compact"
                    variant="primary"
                    className={styles.addFriend}
                    icon={<MdPersonAdd />}
                    uppercase={false}
                    aria-current={tab === 'search' ? 'page' : undefined}
                    onClick={() => switchSection('search')}
                >
                    {t('pages.friends.addFriend')}
                </Button>
            </nav>
            {viewingRequests && (
                <nav className={styles.requestFilters} aria-label={t('pages.friends.requests')}>
                    {requestSections.map(section => (
                        <Button
                            key={section}
                            type="button"
                            size="compact"
                            variant="ghost"
                            uppercase={false}
                            aria-current={tab === section ? 'page' : undefined}
                            onClick={() => tab !== section && switchSection(section)}
                        >
                            {t(`pages.friends.requestFilter.${section}`)}
                        </Button>
                    ))}
                </nav>
            )}
            {tab === 'search' && (
                <div className={styles.searchBar}>
                    <SearchBox
                        className={styles.search}
                        aria-label={t('pages.friends.searchLabel')}
                        placeholder={t('pages.friends.searchLabel')}
                        defaultValue={searchText}
                        onSubmit={submitSearch}
                        rightAddons={
                            <Button type="submit" size="compact" variant="ghost" uppercase={false} disabled={busy}>
                                {t('pages.friends.search')}
                            </Button>
                        }
                    />
                </div>
            )}
            <div className={styles.workspace} data-has-profile={showProfilePane}>
                <aside className={styles.sidebar} aria-label={sectionLabel}>
                    <Scrollbar className={styles.sidebarScroll} classNameInner={styles.scrollContent}>
                        <div className={styles.directory}>
                            {actionError && (
                                <Typography className={styles.notice} variant="bodySmall" tone="secondary" role="alert">
                                    {t(actionError)}
                                </Typography>
                            )}
                            {loading && !people.length ? (
                                <div className={styles.skeletons} role="status" aria-label={t('pages.friends.loading')}>
                                    {[104, 82, 116].map(width => (
                                        <div key={width} className={styles.skeletonRow} aria-hidden="true">
                                            <div className={styles.personContent}>
                                                <Skeleton width={32} height={32} borderRadius={7} className={styles.skeletonShape} />
                                                <div className={styles.skeletonIdentity}>
                                                    <Skeleton width={width} height={11} borderRadius={4} className={styles.skeletonShape} />
                                                    <Skeleton width={64} height={8} borderRadius={4} className={styles.skeletonShape} />
                                                </div>
                                            </div>
                                            <div className={styles.skeletonActions}>
                                                {tab === 'incoming' && (
                                                    <Skeleton width={30} height={30} borderRadius={6} className={styles.skeletonShape} />
                                                )}
                                                <Skeleton width={30} height={30} borderRadius={6} className={styles.skeletonShape} />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : loadError && !people.length ? (
                                <div className={styles.notice}>
                                    <Typography variant="bodySmall" tone="secondary" role="alert">
                                        {t('pages.friends.loadError')}
                                    </Typography>
                                    <Button
                                        size="compact"
                                        variant="secondary"
                                        uppercase={false}
                                        onClick={() => void refresh().catch(() => undefined)}
                                    >
                                        {t('pages.friends.retry')}
                                    </Button>
                                </div>
                            ) : people.length ? (
                                <ul key={tab} className={styles.list}>
                                    {people.map(person => (
                                        <PersonRow
                                            key={person.id}
                                            person={person}
                                            active={selected?.id === person.id}
                                            onSelect={() => setSelectedId(person.id)}
                                        >
                                            {rowActions(person)}
                                        </PersonRow>
                                    ))}
                                </ul>
                            ) : (
                                <div key={tab} className={styles.emptyState}>
                                    <span className={styles.emptyIcon} aria-hidden="true">
                                        <EmptyIcon size={24} />
                                    </span>
                                    <Typography as="p" variant="body" tone="secondary" className={styles.emptyText}>
                                        {t(tab === 'search' && !searchText ? 'pages.friends.searchHint' : `pages.friends.empty.${tab}`)}
                                    </Typography>
                                    {(viewingOnline || tab === 'friends') && (
                                        <Button
                                            size="compact"
                                            variant="secondary"
                                            uppercase={false}
                                            onClick={() => switchSection(viewingOnline ? 'friends' : 'search')}
                                        >
                                            {t(viewingOnline ? 'pages.friends.showAll' : 'pages.friends.addFriend')}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>
                    </Scrollbar>
                    {tab !== 'search' && !viewingOnline && (page > 1 || list.data?.myFriendships.hasMore) && (
                        <div className={styles.pagination}>
                            <TooltipButton as="span" side="top" tooltipText={t('pages.friends.previous')}>
                                <IconButton
                                    size="compact"
                                    variant="ghost"
                                    aria-label={t('pages.friends.previous')}
                                    disabled={page === 1 || busy || list.loading}
                                    onClick={() => setPage(current => current - 1)}
                                >
                                    <MdArrowBack />
                                </IconButton>
                            </TooltipButton>
                            <TooltipButton as="span" side="top" tooltipText={t('pages.friends.next')}>
                                <IconButton
                                    size="compact"
                                    variant="ghost"
                                    aria-label={t('pages.friends.next')}
                                    disabled={!list.data?.myFriendships.hasMore || busy || list.loading}
                                    onClick={() => setPage(current => current + 1)}
                                >
                                    <MdArrowForward />
                                </IconButton>
                            </TooltipButton>
                        </div>
                    )}
                </aside>
                {showProfilePane && <FriendProfile person={selected} viewer={user} />}
            </div>
        </PageLayout>
    )
}
