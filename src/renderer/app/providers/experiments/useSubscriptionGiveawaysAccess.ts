import { useContext } from 'react'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { isEnabledExperimentGroup } from '@app/providers/experiments/constants'
import UserContext from '@entities/user/model/context'

export function useSubscriptionGiveawaysAccess(): boolean {
    const { user, loading, isAutonomousMode } = useContext(UserContext)
    const { experiments, loading: experimentsLoading, isExperimentEnabled } = useExperiments()
    if (loading || experimentsLoading || isAutonomousMode || !user.id || user.id === '-1') return false

    // Local overrides may opt out, but only the server can grant access to the closed test.
    const key = CLIENT_EXPERIMENTS.ClientSubscriptionGiveaways
    const assignment = experiments.find(experiment => experiment.key === key)
    return !!assignment && isEnabledExperimentGroup(assignment.group) && isExperimentEnabled(key)
}
