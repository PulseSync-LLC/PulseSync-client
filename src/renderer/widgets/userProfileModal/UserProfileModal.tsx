import { lazy, useContext } from 'react'

import { useReactiveVar } from '@apollo/client/react'
import { useTranslation } from 'react-i18next'
import { MdClose } from 'react-icons/md'

import { useModalContext } from '@app/providers/modal'
import { profileAccessRevision } from '@features/friendships/api'
import userContext from '@entities/user/model/context'
import DeferredContent from '@shared/ui/DeferredContent'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

import * as styles from '@widgets/userProfileModal/profileOverlay.module.scss'

const ProfileView = lazy(() => import('@widgets/userProfileModal/ProfileView'))

export default function UserProfileModal() {
    const { t } = useTranslation()
    const { user } = useContext(userContext)
    const accessRevision = useReactiveVar(profileAccessRevision)
    const { Modals, closeModal, getModalState, isModalOpen } = useModalContext()
    const { profileName } = getModalState(Modals.USER_PROFILE)
    const open = isModalOpen(Modals.USER_PROFILE)
    const handleClose = () => closeModal(Modals.USER_PROFILE)

    return (
        <CustomModalPS inline isOpen={open} onClose={handleClose} className={styles.modal} backdropClassName={styles.backdrop}>
            <div className={styles.content}>
                <button type="button" className={styles.closeButton} onClick={handleClose} aria-label={t('common.done')}>
                    <MdClose aria-hidden="true" />
                </button>
                <DeferredContent active={open}>
                    {profileName && open ? <ProfileView key={`${user.id}:${accessRevision}:${profileName}`} profileName={profileName} /> : null}
                </DeferredContent>
            </div>
        </CustomModalPS>
    )
}
