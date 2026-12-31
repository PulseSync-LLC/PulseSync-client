import { useTranslation } from 'react-i18next'

import config from '@common/appConfig'
import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { desktopApi } from '@shared/desktop/desktopApi'
import { BOOSTY_BASIC_PURCHASE_URL, BOOSTY_RESPEKS_PURCHASE_URL } from '@shared/lib/boosty'

export function useRoomSubscription() {
    const { t } = useTranslation()
    const { isExperimentEnabled } = useExperiments()
    const subscriptionPageEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.WebSubscriptionsPage, false)
    const url = subscriptionPageEnabled ? `${config.WEBSITE_URL}/subscription` : BOOSTY_RESPEKS_PURCHASE_URL

    return {
        subscriptionPageEnabled,
        actionLabel: t(subscriptionPageEnabled ? 'pages.joint.ui.viewPlans' : 'pages.joint.ui.buyOnBoosty'),
        openBasicBoosty: () => void desktopApi.system.openExternal(BOOSTY_BASIC_PURCHASE_URL),
        openSubscription: () => void desktopApi.system.openExternal(url),
    }
}
