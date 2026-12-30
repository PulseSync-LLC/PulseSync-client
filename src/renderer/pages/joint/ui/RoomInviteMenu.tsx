import { useDeferredValue, useEffect, useId, useRef, useState } from 'react'

import { useApolloClient, useReactiveVar } from '@apollo/client/react'
import { Button } from '@pulsesync/uikit/actions'
import { Avatar } from '@pulsesync/uikit/data-display'
import { Skeleton } from '@pulsesync/uikit/feedback'
import { Input } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { MdCheck, MdPersonAddAlt, MdSearch, MdSend } from 'react-icons/md'

import { useListeningNotifications } from '@app/providers/ListeningNotificationsProvider'
import { friendshipListsRevision, MY_FRIENDSHIPS, readCachedFriends, refreshExpiredFriendshipLists } from '@features/friendships/api'
import { getAvatarMediaUrls } from '@shared/lib/mediaVariants'

import * as styles from '../joint.module.scss'

import type { ListeningParticipant } from '@common/listening/types'
import type { FriendshipUser } from '@features/friendships/api'

interface Props {
    disabled: boolean
    participants: ListeningParticipant[]
    onInviteFriend: (userId: string) => Promise<boolean>
}

type FriendsList = { state: 'loading' | 'error' } | { state: 'ready'; users: FriendshipUser[] }

export default function RoomInviteMenu({ disabled, participants, onInviteFriend }: Props) {
    const { t } = useTranslation()
    const { approvals, canRun, run } = useListeningNotifications()
    const client = useApolloClient()
    const revision = useReactiveVar(friendshipListsRevision)
    const panelId = useId()
    const searchInput = useRef<HTMLInputElement>(null)
    const friendsList = useRef<HTMLUListElement>(null)
    const pending = useRef<{ revision: number; work: Promise<FriendshipUser[]> } | null>(null)
    const failure = useRef<{ revision: number; retryAfter: number } | null>(null)
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState('')
    const query = useDeferredValue(search.trim().replace(/^@/u, '').toLocaleLowerCase())
    const [list, setList] = useState<FriendsList>({ state: 'loading' })
    const [retry, setRetry] = useState(0)
    const [sentUntil, setSentUntil] = useState<Record<string, number>>({})

    useEffect(() => {
        if (!open) return
        searchInput.current?.focus({ preventScroll: true })
    }, [open])

    useEffect(() => {
        if (!open) return
        const cached = readCachedFriends(client)
        if (cached) {
            setList({ state: 'ready', users: cached })
            return
        }
        if (failure.current?.revision === revision && Date.now() < failure.current.retryAfter) {
            setList({ state: 'error' })
            return
        }
        setList({ state: 'loading' })
        if (pending.current?.revision !== revision) {
            const load = async () => {
                const users = new Map<string, FriendshipUser>()
                for (let page = 1; ; page++) {
                    const { data } = await client.query({
                        query: MY_FRIENDSHIPS,
                        variables: { kind: 'FRIENDS', page },
                        fetchPolicy: 'cache-first',
                    })
                    if (!data || revision !== friendshipListsRevision()) throw new Error('Friends list changed')
                    for (const { user } of data.myFriendships.items) users.set(user.id, user)
                    if (!data.myFriendships.hasMore) return [...users.values()]
                }
            }
            const work = load()
                .catch(error => {
                    if (revision === friendshipListsRevision()) failure.current = { revision, retryAfter: Date.now() + 5000 }
                    throw error
                })
                .finally(() => {
                    if (pending.current?.work === work) pending.current = null
                })
            pending.current = { revision, work }
        }
        let openForResult = true
        void pending.current.work.then(
            users => {
                if (openForResult) setList({ state: 'ready', users })
            },
            () => {
                if (openForResult) setList({ state: 'error' })
            },
        )
        return () => {
            openForResult = false
        }
    }, [client, open, retry, revision])

    useEffect(() => {
        const nextExpiry = Math.min(...Object.values(sentUntil))
        if (!Number.isFinite(nextExpiry)) return
        const timer = window.setTimeout(
            () => {
                setSentUntil(current => Object.fromEntries(Object.entries(current).filter(([, expiry]) => expiry > Date.now())))
            },
            Math.max(0, nextExpiry - Date.now()),
        )
        return () => window.clearTimeout(timer)
    }, [sentUntil])

    const friends =
        list.state === 'ready'
            ? list.users.filter(user => user.username.toLocaleLowerCase().includes(query) || user.nickname?.toLocaleLowerCase().includes(query))
            : []
    const sendInvite = async (userId: string) => {
        if (await onInviteFriend(userId)) setSentUntil(current => ({ ...current, [userId]: Date.now() + 60000 }))
    }

    return (
        <>
            <Button
                type="button"
                variant="primary"
                size="sm"
                uppercase={false}
                icon={<MdPersonAddAlt aria-hidden="true" />}
                className={styles.inviteTrigger}
                popoverTarget={panelId}
                aria-expanded={open}
                disabled={disabled && !open}
            >
                {t('header.notifications.inviteShort')}
            </Button>
            <div
                id={panelId}
                className={styles.inviteMenu}
                popover="auto"
                inert={!open}
                onBeforeToggle={event => {
                    if (event.newState === 'open') {
                        setSearch('')
                        refreshExpiredFriendshipLists(client)
                        const cached = readCachedFriends(client)
                        if (cached) setList({ state: 'ready', users: cached })
                        else if (failure.current?.revision === friendshipListsRevision() && Date.now() < failure.current.retryAfter)
                            setList({ state: 'error' })
                        else setList({ state: 'loading' })
                    }
                }}
                onToggle={event => setOpen(event.newState === 'open')}
            >
                <div className={styles.inviteSearch}>
                    <Input
                        ref={searchInput}
                        type="search"
                        size="sm"
                        leftIcon={<MdSearch aria-hidden="true" />}
                        value={search}
                        placeholder={t('pages.friends.searchLabel')}
                        aria-label={t('pages.friends.searchLabel')}
                        onChange={event => {
                            if (friendsList.current) friendsList.current.scrollTop = 0
                            setSearch(event.target.value)
                        }}
                    />
                </div>
                {list.state === 'loading' ? (
                    <div className={styles.inviteSkeletons} role="status" aria-label={t('pages.friends.loading')}>
                        {[104, 78, 118].map(width => (
                            <div key={width} className={styles.inviteSkeletonRow} aria-hidden="true">
                                <Skeleton width={32} height={32} borderRadius={10} className={styles.inviteSkeletonShape} />
                                <Skeleton width={width} height={11} borderRadius={4} className={styles.inviteSkeletonShape} />
                            </div>
                        ))}
                    </div>
                ) : list.state === 'error' ? (
                    <div className={styles.inviteNotice}>
                        <span role="alert">{t('pages.friends.loadError')}</span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="compact"
                            uppercase={false}
                            onClick={() => {
                                failure.current = null
                                setList({ state: 'loading' })
                                setRetry(current => current + 1)
                            }}
                        >
                            {t('pages.friends.retry')}
                        </Button>
                    </div>
                ) : friends.length ? (
                    <ul ref={friendsList} className={styles.inviteFriendsList} aria-label={t('pages.friends.title')}>
                        {friends.map(user => {
                            const name = user.nickname || user.username
                            const avatar = getAvatarMediaUrls({ hash: user.avatarHash, ext: user.avatarType })
                            const inRoom = participants.some(participant => participant.userId === user.id)
                            const approval = approvals.get(user.id)
                            const sent = !inRoom && (approval ? approval.approved : sentUntil[user.id] !== undefined)
                            let detail = name === user.username ? null : `@${user.username}`
                            if (inRoom) detail = t('pages.joint.ui.inviteInRoom')
                            else if (approval) detail = t(approval.approved ? 'header.notifications.approved' : 'header.notifications.approveShort')
                            else if (sent) detail = t('pages.joint.ui.inviteSent')
                            return (
                                <li key={user.id}>
                                    <button
                                        type="button"
                                        className={styles.inviteRecipient}
                                        data-sent={sent}
                                        disabled={disabled || sent || inRoom || (!!approval && !canRun(approval.item))}
                                        onClick={() => void (approval ? run(approval.item) : sendInvite(user.id))}
                                    >
                                        <Avatar
                                            size="sm"
                                            src={avatar?.src}
                                            srcSet={avatar?.srcSet}
                                            sizes="32px"
                                            loading="lazy"
                                            fallback={Array.from(name)[0]}
                                        />
                                        <span className={styles.inviteRecipientName}>
                                            <span>{name}</span>
                                            {detail && <small>{detail}</small>}
                                        </span>
                                        {inRoom || sent ? <MdCheck aria-hidden="true" /> : <MdSend aria-hidden="true" />}
                                    </button>
                                </li>
                            )
                        })}
                    </ul>
                ) : (
                    <p className={styles.inviteNotice} role="status">
                        {t(query ? 'pages.joint.ui.inviteSearchEmpty' : 'pages.joint.ui.inviteFriendsEmpty')}
                    </p>
                )}
            </div>
        </>
    )
}
