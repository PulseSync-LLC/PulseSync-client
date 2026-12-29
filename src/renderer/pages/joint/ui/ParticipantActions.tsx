import { useState } from 'react'

import { useTranslation } from 'react-i18next'
import { MdPersonRemove, MdSwapHoriz } from 'react-icons/md'

import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

import RoomActionMenu, { type RoomActionMenuItem } from './RoomActionMenu'

import type { ListeningOperation, ListeningParticipant, ListeningRoom } from '@common/listening/types'

interface Props {
    participant: ListeningParticipant
    name: string
    room: ListeningRoom
    userId: string | null
    connected: boolean
    busy: boolean
    moderationAvailable: boolean
    roomOwnershipTransferAvailable: boolean
    run: (operation: ListeningOperation) => Promise<boolean>
}

export default function ParticipantActions({
    participant,
    name,
    room,
    userId,
    connected,
    busy,
    moderationAvailable,
    roomOwnershipTransferAvailable,
    run,
}: Props) {
    const { t } = useTranslation()
    const [pendingTransfer, setPendingTransfer] = useState<{ roomId: string; userId: string; targetUserId: string } | null>(null)
    const items: RoomActionMenuItem[] = []
    const owner = room.ownerUserId === userId
    const canModerate = moderationAvailable && (owner || room.hostUserId === userId)
    const transfersRoom = roomOwnershipTransferAvailable && owner && participant.userId !== userId
    const transferDisabled = busy || !connected || participant.connection !== 'online'
    const canConfirmTransfer =
        canModerate &&
        transfersRoom &&
        !transferDisabled &&
        pendingTransfer?.roomId === room.roomId &&
        pendingTransfer.userId === userId &&
        pendingTransfer.targetUserId === participant.userId

    function transfer() {
        void run({ type: 'transfer', userId: participant.userId })
    }

    if (canModerate && (transfersRoom || participant.userId !== room.hostUserId))
        items.push({
            key: 'transfer',
            label: t(transfersRoom ? 'pages.joint.ui.transferRoom' : participant.userId === userId ? 'pages.joint.accept' : 'pages.joint.offer'),
            icon: <MdSwapHoriz />,
            disabled: transferDisabled,
            onClick: () => {
                if (transfersRoom && userId) {
                    setPendingTransfer({ roomId: room.roomId, userId, targetUserId: participant.userId })
                } else {
                    transfer()
                }
            },
        })
    if (canModerate && participant.userId !== userId && participant.userId !== room.ownerUserId)
        items.push({
            key: 'kick',
            label: t('pages.joint.ui.kickParticipant'),
            icon: <MdPersonRemove />,
            disabled: busy || !connected,
            danger: true,
            onClick: () => void run({ type: 'kick', userId: participant.userId }),
        })

    if (!items.length && !pendingTransfer) return null

    return (
        <>
            {items.length > 0 && <RoomActionMenu label={t('pages.joint.ui.actionsFor', { name })} items={items} />}
            <CustomModalPS
                isOpen={pendingTransfer !== null}
                onClose={() => setPendingTransfer(null)}
                title={t('pages.joint.ui.transferRoom')}
                text={t('pages.joint.ui.confirmTransfer', { name })}
                buttons={[
                    {
                        text: t('common.cancel'),
                        variant: 'secondary',
                        initialFocus: true,
                        onClick: () => setPendingTransfer(null),
                    },
                    {
                        text: t('pages.joint.ui.transferRoom'),
                        disabled: !canConfirmTransfer,
                        onClick: () => {
                            if (!canConfirmTransfer) return
                            setPendingTransfer(null)
                            transfer()
                        },
                    },
                ]}
            />
        </>
    )
}
