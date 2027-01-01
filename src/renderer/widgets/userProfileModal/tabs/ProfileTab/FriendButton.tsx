import { useState } from 'react'

import { useMutation, useQuery } from '@apollo/client/react'
import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { MdPersonAdd, MdSettings } from 'react-icons/md'

import { useFriends } from '@app/providers/FriendsProvider'
import { useModalContext } from '@app/providers/modal'
import { FRIENDSHIP, getFriendshipErrorKey, invalidateFriendshipLists, SEND_FRIEND_REQUEST, UPDATE_FRIENDSHIP } from '@features/friendships/api'
import { useFriendshipUpdates } from '@features/friendships/useFriendshipUpdates'

import * as styles from '@widgets/userProfileModal/userProfileModal.module.scss'

import type UserInterface from '@entities/user/model/user.interface'
import type { Friendship, FriendshipAction } from '@features/friendships/api'

function ProfileRelationship({ userId, initialFriendship }: { userId: string; initialFriendship?: Friendship | null }) {
    const { t } = useTranslation()
    const variables = { userId }
    const fromDirectory = initialFriendship !== undefined
    const {
        data,
        loading,
        error: loadError,
        refetch,
    } = useQuery(FRIENDSHIP, {
        variables,
        skip: fromDirectory,
        fetchPolicy: 'no-cache',
        context: { queryDeduplication: false },
    })
    const [send] = useMutation(SEND_FRIEND_REQUEST)
    const [update] = useMutation(UPDATE_FRIENDSHIP)
    const [busy, setBusy] = useState(false)
    const [actionError, setActionError] = useState<string>()
    const friendship = fromDirectory ? initialFriendship : data?.friendship
    const hasRelationship = fromDirectory || Boolean(data)
    useFriendshipUpdates(type => {
        if (type === 'friend.requested' && !fromDirectory) void refetch().catch(() => undefined)
    }, userId)

    const apply = async (action: 'SEND' | FriendshipAction) => {
        setBusy(true)
        setActionError(undefined)
        try {
            if (action === 'SEND') {
                await send({ variables })
            } else if (friendship) {
                await update({ variables: { friendshipId: friendship.id, action } })
            }
            invalidateFriendshipLists(action)
            // Membership changes remount the modal. The friends directory refreshes its own selection.
            if (!fromDirectory && action !== 'ACCEPT' && action !== 'REMOVE') await refetch()
        } catch (error) {
            setActionError(getFriendshipErrorKey(error))
        } finally {
            setBusy(false)
        }
    }

    const action = (kind: FriendshipAction, label: string) => (
        <Button size="sm" variant={kind === 'ACCEPT' ? 'primary' : 'secondary'} uppercase={false} disabled={busy} onClick={() => void apply(kind)}>
            {label}
        </Button>
    )

    return (
        <div className={styles.profileRelationship}>
            <div className={styles.profileRelationshipActions}>
                {loading && !hasRelationship && <span role="status">{t('pages.friends.loading')}</span>}
                {loadError && !hasRelationship && (
                    <Button size="sm" variant="secondary" uppercase={false} onClick={() => void refetch().catch(() => undefined)}>
                        {t('pages.friends.retry')}
                    </Button>
                )}
                {hasRelationship && !friendship && (
                    <Button size="sm" icon={<MdPersonAdd />} uppercase={false} disabled={busy} onClick={() => void apply('SEND')}>
                        {t('profile.friendButton.addFriend')}
                    </Button>
                )}
                {friendship?.kind === 'INCOMING' && (
                    <>
                        {action('ACCEPT', t('pages.friends.accept'))}
                        {action('DECLINE', t('pages.friends.decline'))}
                    </>
                )}
                {friendship?.kind === 'OUTGOING' && action('CANCEL', t('pages.friends.cancel'))}
                {friendship?.kind === 'FRIENDS' && action('REMOVE', t('pages.friends.remove'))}
            </div>
            {(actionError || loadError) && <span role="alert">{t(actionError ?? 'profile.friendButton.actionError')}</span>}
            {friendship?.kind === 'OUTGOING' && <span>{t('pages.friends.requestSent')}</span>}
        </div>
    )
}

export default function FriendButton({
    userProfile,
    user,
    initialFriendship,
}: {
    userProfile: Pick<UserInterface, 'id'>
    user: UserInterface
    initialFriendship?: Friendship | null
}) {
    const { t } = useTranslation()
    const { available } = useFriends()
    const { Modals, openModal } = useModalContext()
    if (userProfile.id === user.id && user.id !== '-1') {
        return (
            <Button
                icon={<MdSettings aria-hidden="true" />}
                uppercase={false}
                onClick={() => openModal(Modals.SETTINGS, { activeSection: 'profile' })}
            >
                {t('profile.friendButton.editProfile')}
            </Button>
        )
    }
    if (!available) return null
    return <ProfileRelationship key={userProfile.id} userId={userProfile.id} initialFriendship={initialFriendship} />
}
