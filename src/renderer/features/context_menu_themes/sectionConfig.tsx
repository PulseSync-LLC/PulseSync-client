import React from 'react'

import { MdDeleteForever, MdFileOpen, MdIosShare } from 'react-icons/md'

import { t } from '@app/i18n'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type { ModalsContextValue } from '@app/providers/modal/types'
import type Addon from '@entities/addon/model/addon.interface'
import type { DropdownMenuItem } from '@pulsesync/uikit/navigation'

interface ActionVisibility {
    showDirectory?: boolean
    showExport?: boolean
    showDelete?: boolean
}

type ContextMenuModalActions = Pick<ModalsContextValue, 'Modals' | 'openModal'>

export const createContextMenuActions = (
    actionVisibility: ActionVisibility = {},
    currentAddon: Addon,
    modalActions: ContextMenuModalActions,
    onAddonListChanged?: () => void,
): DropdownMenuItem[] => {
    const { Modals, openModal } = modalActions
    const items: DropdownMenuItem[] = []

    if (actionVisibility.showDirectory) {
        items.push({
            key: 'directory',
            label: t('contextMenuThemes.directory', { name: currentAddon.name }),
            onClick: () => desktopApi.addons.openDirectory(currentAddon.directoryName),
            icon: <MdFileOpen size={20} />,
        })
    }

    if (actionVisibility.showExport) {
        items.push({
            key: 'export',
            label: t('contextMenuThemes.export', { name: currentAddon.name }),
            onClick: () => {
                desktopApi.addons
                    .exportArchive({
                        path: currentAddon.path,
                        name: currentAddon.name,
                    })
                    .then(result => {
                        if (result) {
                            toast.custom('success', t('common.doneTitle'), t('contextMenuThemes.exportSuccess'))
                        }
                    })
                    .catch(error => {
                        console.error(error)
                    })
            },
            icon: <MdIosShare size={20} />,
        })
    }

    if (actionVisibility.showDelete) {
        items.push({
            key: 'delete',
            label: t('contextMenuThemes.delete', { name: currentAddon.name }),
            onClick: () => {
                openModal(Modals.BASIC_CONFIRMATION, {
                    title: t('modals.basicConfirmation.defaultTitle'),
                    description: t('contextMenuThemes.deleteConfirm', { name: currentAddon.name }),
                    confirmLabel: t('modals.basicConfirmation.delete'),
                    confirmVariant: 'danger',
                    onConfirm: () => {
                        const themeDirPath = currentAddon.path
                        desktopApi.addons
                            .deleteDirectory(themeDirPath)
                            .then(result => {
                                const deleteResult = result as { reason?: string; success?: boolean }
                                if (!deleteResult?.success) {
                                    throw new Error(deleteResult?.reason || 'DELETE_FAILED')
                                }
                                onAddonListChanged?.()
                                console.log(t('contextMenuThemes.deleteSuccess', { name: currentAddon.name }))
                            })
                            .catch(error => {
                                console.error(t('contextMenuThemes.deleteError', { name: currentAddon.name }), error)
                            })
                    },
                })
            },
            icon: <MdDeleteForever size={20} />,
        })
    }

    return items
}
