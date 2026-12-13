import React from 'react'

import { useTranslation } from 'react-i18next'

import { useModalContext } from '@app/providers/modal'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

import * as styles from '@widgets/modalContainer/modals/UntrustedLocalAddonModal.module.scss'

const UntrustedLocalAddonModal: React.FC = () => {
    const { t } = useTranslation()
    const titleId = React.useId()
    const descriptionId = React.useId()
    const captionId = React.useId()
    const { Modals, closeModal, isModalOpen, getModalState } = useModalContext()
    const { addonName, onConfirm } = getModalState(Modals.UNTRUSTED_LOCAL_ADDON_MODAL)

    const handleClose = () => {
        closeModal(Modals.UNTRUSTED_LOCAL_ADDON_MODAL)
    }

    const handleConfirm = () => {
        handleClose()
        onConfirm?.()
    }

    return (
        <CustomModalPS
            className={styles.modal}
            allowNoChoice={false}
            labelledBy={titleId}
            describedBy={[descriptionId, captionId].join(' ')}
            isOpen={isModalOpen(Modals.UNTRUSTED_LOCAL_ADDON_MODAL)}
            onClose={handleClose}
            buttons={[
                {
                    text: t('extensions.untrustedLocal.confirm'),
                    onClick: handleConfirm,
                    variant: 'secondary',
                },
                {
                    text: t('common.cancel'),
                    onClick: handleClose,
                    initialFocus: true,
                    variant: 'primary',
                },
            ]}
        >
            <div className={styles.body}>
                <span className={styles.eyebrow}>{t('common.attentionTitle')}</span>
                <h2 id={titleId} className={styles.title}>
                    {t('extensions.untrustedLocal.title')}
                </h2>
                <p id={descriptionId} className={styles.description}>
                    {t('extensions.untrustedLocal.description', { name: addonName || t('store.unknownAddon') })}
                </p>
                <p id={captionId} className={styles.caption}>
                    {t('extensions.untrustedLocal.caption')}
                </p>
            </div>
        </CustomModalPS>
    )
}

export default UntrustedLocalAddonModal
