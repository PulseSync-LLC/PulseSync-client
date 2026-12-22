import { useDeferredValue, useEffect, useId, useRef, useState } from 'react'

import { useApolloClient } from '@apollo/client/react'
import { Button } from '@pulsesync/uikit/actions'
import { Avatar } from '@pulsesync/uikit/data-display'
import { Input } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { MdCheck, MdExpandMore, MdSearch, MdSend } from 'react-icons/md'

import { MY_FRIENDSHIPS } from '@features/friendships/api'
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
    const client = useApolloClient()
    const panelId = useId()
    const searchInput = useRef<HTMLInputElement>(null)
    const friendsList = useRef<HTMLUListElement>(null)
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
        const controller = new AbortController()
        const { signal } = controller
        const load = async () => {
            const users = new Map<string, FriendshipUser>()
            let hasMore = true
            for (let page = 1; hasMore; page++) {
                signal.throwIfAborted()
                const { data } = await client.query({
                    query: MY_FRIENDSHIPS,
                    variables: { kind: 'FRIENDS', page },
                    fetchPolicy: 'no-cache',
                    context: { fetchOptions: { signal }, queryDeduplication: false },
                })
                if (!data) throw new Error('Missing friends list')
                for (const { user } of data.myFriendships.items) users.set(user.id, user)
                hasMore = data.myFriendships.hasMore
            }
            if (!signal.aborted) setList({ state: 'ready', users: [...users.values()] })
        }
        void load().catch(() => {
            if (!signal.aborted) setList({ state: 'error' })
        })
        return () => controller.abort()
    }, [client, open, retry])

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
                variant="secondary"
                size="sm"
                uppercase={false}
                icon={<MdExpandMore className={styles.inviteChevron} aria-hidden="true" />}
                iconPosition="right"
                className={styles.inviteTrigger}
                popoverTarget={panelId}
                aria-expanded={open}
                disabled={disabled && !open}
            >
                {t('pages.joint.ui.inviteMenu')}
            </Button>
            <div
                id={panelId}
                className={styles.inviteMenu}
                popover="auto"
                inert={!open}
                onBeforeToggle={event => {
                    if (event.newState === 'open') {
                        setSearch('')
                        setList({ state: 'loading' })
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
                {list.state === 'error' ? (
                    <div className={styles.inviteNotice}>
                        <span role="alert">{t('pages.friends.loadError')}</span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="compact"
                            uppercase={false}
                            onClick={() => {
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
                            const sent = sentUntil[user.id] !== undefined
                            const inRoom = participants.some(participant => participant.userId === user.id)
                            const detail =
                                sent || inRoom
                                    ? t(sent ? 'pages.joint.ui.inviteSent' : 'pages.joint.ui.inviteInRoom')
                                    : name === user.username
                                      ? null
                                      : `@${user.username}`
                            return (
                                <li key={user.id}>
                                    <button
                                        type="button"
                                        className={styles.inviteRecipient}
                                        data-sent={sent}
                                        disabled={disabled || sent || inRoom}
                                        onClick={() => void sendInvite(user.id)}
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
                                        {sent ? <MdCheck aria-hidden="true" /> : <MdSend aria-hidden="true" />}
                                    </button>
                                </li>
                            )
                        })}
                    </ul>
                ) : (
                    <p className={styles.inviteNotice} role="status">
                        {t(
                            list.state === 'loading'
                                ? 'pages.friends.loading'
                                : query
                                  ? 'pages.joint.ui.inviteSearchEmpty'
                                  : 'pages.joint.ui.inviteFriendsEmpty',
                        )}
                    </p>
                )}
            </div>
        </>
    )
}
