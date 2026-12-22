import { useState } from 'react'

import { useApolloClient, useMutation, useQuery } from '@apollo/client/react'
import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { MdPersonAdd, MdSettings } from 'react-icons/md'

import config from '@common/appConfig'
import { useFriends } from '@app/providers/FriendsProvider'
import {
    FRIENDSHIP,
    getFriendshipErrorKey,
    invalidateFriendshipLists,
    SEARCH_FRIEND_CANDIDATES,
    SEND_FRIEND_REQUEST,
    UPDATE_FRIENDSHIP,
} from '@features/friendships/api'
import { useFriendshipUpdates } from '@features/friendships/useFriendshipUpdates'
import { desktopApi } from '@shared/desktop/desktopApi'
import { isProfileSlugForUser } from '@shared/lib/profileSlug'

import * as styles from '@widgets/userProfileModal/userProfileModal.module.scss'

import type UserInterface from '@entities/user/model/user.interface'
import type { Friendship, FriendshipAction } from '@features/friendships/api'

function ProfileRelationship({ userId, initialFriendship }: { userId: string; initialFriendship?: Friendship | null }) {
    const { t } = useTranslation()
    const client = useApolloClient()
    const variables = { userId }
    const { data, loading, error: loadError, refetch } = useQuery(FRIENDSHIP, { variables, fetchPolicy: 'network-only' })
    const [send] = useMutation(SEND_FRIEND_REQUEST, { refetchQueries: [SEARCH_FRIEND_CANDIDATES] })
    const [update] = useMutation(UPDATE_FRIENDSHIP, { refetchQueries: [SEARCH_FRIEND_CANDIDATES] })
    const [busy, setBusy] = useState(false)
    const [actionError, setActionError] = useState<string>()
    const friendship = data ? data.friendship : initialFriendship
    const hasRelationship = Boolean(data) || initialFriendship !== undefined
    useFriendshipUpdates(refetch, userId)

    const apply = async (action: 'SEND' | FriendshipAction) => {
        setBusy(true)
        setActionError(undefined)
        try {
            if (action === 'SEND') {
                await send({ variables })
            } else if (friendship) {
                await update({ variables: { friendshipId: friendship.id, action } })
            }
            invalidateFriendshipLists(client)
            await refetch()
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
    profileName,
    initialFriendship,
}: {
    userProfile: Pick<UserInterface, 'id'>
    user: UserInterface
    profileName: string
    initialFriendship?: Friendship | null
}) {
    const { t } = useTranslation()
    const { available } = useFriends()
    if (userProfile.id === user.id || isProfileSlugForUser(profileName, user)) {
        return (
            <Button icon={<MdSettings />} uppercase={false} onClick={() => void desktopApi.system.openExternal(`${config.WEBSITE_URL}/settings`)}>
                {t('profile.friendButton.editProfile')}
            </Button>
        )
    }
    if (!available) return null
    return <ProfileRelationship key={userProfile.id} userId={userProfile.id} initialFriendship={initialFriendship} />
}
