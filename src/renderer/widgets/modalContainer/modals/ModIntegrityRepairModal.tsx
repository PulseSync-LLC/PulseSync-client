import { useTranslation } from 'react-i18next'

import { useModalContext } from '@app/providers/modal'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

export default function ModIntegrityRepairModal({ onReinstall, ready }: { onReinstall: () => void; ready: boolean }) {
    const { t } = useTranslation()
    const { Modals, isModalOpen, closeModal } = useModalContext()
    const close = () => closeModal(Modals.MOD_INTEGRITY_REPAIR)

    return (
        <CustomModalPS
            isOpen={isModalOpen(Modals.MOD_INTEGRITY_REPAIR)}
            onClose={close}
            title={t('layout.modIntegrityTitle')}
            text={t('layout.modIntegrityDescription')}
            buttons={[
                { text: t('modals.basicConfirmation.cancel'), onClick: close, variant: 'secondary' },
                {
                    text: t('layout.reinstallModAction'),
                    onClick: () => {
                        close()
                        onReinstall()
                    },
                    disabled: !ready,
                },
            ]}
        />
    )
}
