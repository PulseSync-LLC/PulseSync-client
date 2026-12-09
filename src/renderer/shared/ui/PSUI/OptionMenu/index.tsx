import { DropdownMenu, type DropdownMenuItem } from '@pulsesync/uikit/navigation'
import { useTranslation } from 'react-i18next'
import { MdArrowOutward, MdCreateNewFolder, MdDeleteOutline, MdDriveFolderUpload, MdFolderOpen, MdNoteAdd, MdRefresh } from 'react-icons/md'

import * as styles from '@shared/ui/PSUI/OptionMenu/OptionMenu.module.scss'

import type { DesktopAddonOrganizationCategory } from '@common/desktopApi/contract'
import type { ReactNode } from 'react'

interface OptionMenuProps {
    onReloadAddons: () => void
    onOpenAddonsDirectory: () => void
    onCreateNewAddon: () => void
    onOpenProject: () => void
    onCreateCategory: () => void
    onDeleteCategory: (categoryId: string, categoryName: string) => void
    categories: DesktopAddonOrganizationCategory[]
    onOpenChange?: (open: boolean) => void
    children: ReactNode
}

function folderActionLabel(label: string) {
    return (
        <span className={styles.folderAction}>
            <span className={styles.folderActionText}>{label}</span>
            <MdArrowOutward aria-hidden />
        </span>
    )
}

export default function OptionMenu({
    onReloadAddons,
    onOpenAddonsDirectory,
    onCreateNewAddon,
    onOpenProject,
    onCreateCategory,
    onDeleteCategory,
    categories,
    onOpenChange,
    children,
}: OptionMenuProps) {
    const { t } = useTranslation()
    const items: DropdownMenuItem[] = [
        { key: 'create-addon', label: t('options.createAddon'), icon: <MdNoteAdd />, onClick: onCreateNewAddon },
        {
            key: 'create-category',
            label: t('extensions.organization.createCategory'),
            icon: <MdCreateNewFolder />,
            onClick: onCreateCategory,
            divider: !categories.length,
        },
        ...(categories.length
            ? [
                  {
                      key: 'delete-category',
                      label: t('extensions.organization.deleteCategory'),
                      icon: <MdDeleteOutline />,
                      children: categories.map(category => ({
                          key: `delete-category-${category.id}`,
                          label: category.name,
                          onClick: () => onDeleteCategory(category.id, category.name),
                      })),
                      divider: true,
                  },
              ]
            : []),
        {
            key: 'open-project',
            label: folderActionLabel(t('options.openLocalProject')),
            icon: <MdDriveFolderUpload />,
            onClick: onOpenProject,
        },
        {
            key: 'directory',
            label: folderActionLabel(t('options.addonsDirectory')),
            icon: <MdFolderOpen />,
            divider: true,
            onClick: onOpenAddonsDirectory,
        },
        { key: 'reload', label: t('options.reloadAddons'), icon: <MdRefresh />, onClick: onReloadAddons },
    ]

    return (
        <DropdownMenu items={items} menuClassName={styles.menu} placement="bottom-end" onOpenChange={onOpenChange}>
            {children}
        </DropdownMenu>
    )
}
