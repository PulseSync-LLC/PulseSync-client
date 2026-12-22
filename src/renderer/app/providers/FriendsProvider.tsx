import { createContext, useContext } from 'react'

import { skipToken, useApolloClient, useQuery } from '@apollo/client/react'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { FRIENDS_AVAILABLE, invalidateFriendshipLists } from '@features/friendships/api'
import { useFriendshipUpdates } from '@features/friendships/useFriendshipUpdates'
import UserContext from '@entities/user/model/context'

import type { PropsWithChildren } from 'react'

const FriendsContext = createContext({ available: false, loading: true })

export const useFriends = () => useContext(FriendsContext)

export default function FriendsProvider({ children }: PropsWithChildren) {
    const { user, isAutonomousMode } = useContext(UserContext)
    const client = useApolloClient()
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const enabled = !experimentsLoading && !isAutonomousMode && user.id !== '-1' && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientFriends, false)
    const { data, error, loading } = useQuery(FRIENDS_AVAILABLE, enabled ? { fetchPolicy: 'no-cache' } : skipToken)
    useFriendshipUpdates(async () => invalidateFriendshipLists(client))

    return (
        <FriendsContext.Provider
            value={{
                available: enabled && !loading && !error && data?.friendsAvailable === true,
                loading: !isAutonomousMode && (experimentsLoading || (enabled && loading)),
            }}
        >
            {children}
        </FriendsContext.Provider>
    )
}
