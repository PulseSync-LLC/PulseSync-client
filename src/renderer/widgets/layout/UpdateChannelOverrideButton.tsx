import React from 'react'

import { useTranslation } from 'react-i18next'

import { useClientUpdateChannel } from '@app/providers/ClientUpdateChannelProvider'
import { useModalContext } from '@app/providers/modal'
import { staticAsset } from '@shared/lib/staticAssets'
import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from '@widgets/layout/header.module.scss'

const UpdateChannelOverrideButton: React.FC = () => {
    const { t } = useTranslation()
    const { Modals, openModal } = useModalContext()
    const { busy, pending } = useClientUpdateChannel()
    const isSwitchBlocked = busy || pending === 'saving'
    const label = t(pending === 'saving' ? 'header.updateChannel.saving' : busy ? 'header.updateChannel.busy' : 'header.updateChannel.open')

    return (
        <TooltipButton tooltipText={label} side="bottom" as="div" className={styles.devOverridesTrigger}>
            <button
                disabled={isSwitchBlocked}
                type="button"
                className={styles.headerIconButton}
                aria-label={label}
                onClick={() => openModal(Modals.SETTINGS, { activeSection: 'updates' })}
            >
                <img src={staticAsset('assets/icons/ui/header-routing.svg')} alt="" aria-hidden="true" />
            </button>
        </TooltipButton>
    )
}

export default UpdateChannelOverrideButton
