import { useTranslation } from 'react-i18next'

import config from '@common/appConfig'
import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { desktopApi } from '@shared/desktop/desktopApi'

const RESPEKS_PURCHASE_URL = 'https://boosty.to/evt/purchase/3449055?ssource=DIRECT&share=subscription_link'

export function useRoomSubscription(offerBasic = false) {
    const { t } = useTranslation()
    const { isExperimentEnabled } = useExperiments()
    const subscriptionPageEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.WebSubscriptionsPage, false)
    const boostyUrl = offerBasic ? config.BOOSTY_URL : RESPEKS_PURCHASE_URL
    const url = subscriptionPageEnabled ? `${config.WEBSITE_URL}/subscription` : boostyUrl

    return {
        subscriptionPageEnabled,
        actionLabel: t(subscriptionPageEnabled ? 'pages.joint.ui.viewPlans' : 'pages.joint.ui.buyOnBoosty'),
        openSubscription: () => void desktopApi.system.openExternal(url),
    }
}
