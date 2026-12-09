import React from 'react'

import { Skeleton } from '@pulsesync/uikit/feedback'
import * as kitInputs from '@pulsesync/uikit/inputs'
import { DropdownMenu, type DropdownMenuItem } from '@pulsesync/uikit/navigation'
import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { LuCodeXml } from 'react-icons/lu'
import { MdErrorOutline, MdFavorite, MdFavoriteBorder, MdFolderOpen, MdMoreHoriz, MdShare } from 'react-icons/md'

import config from '@common/appConfig'
import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { isAddonAuthor, isRestrictedLegacyAddon } from '@entities/addon/lib/legacyAddonRestrictions'
import LegacyAddonRestrictionBadge from '@entities/addon/ui/LegacyAddonRestrictionBadge'
import userContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import toast from '@shared/ui/toast'
import TooltipButton from '@shared/ui/tooltip_button'

import * as extensionStylesV2 from '@pages/extension/extension.module.scss'

import type { DesktopAddonRecoveryEntry } from '@common/addons/recovery'
import type { DesktopAddonOrganizationCategory } from '@common/desktopApi/contract'
import type Addon from '@entities/addon/model/addon.interface'

// Older published UI kit builds still use the native checkbox in add-on rows.
const kitCheckbox = Reflect.get(kitInputs, 'Checkbox') as React.ComponentType<React.ComponentPropsWithoutRef<'input'>> | undefined
const AddonCheckbox = kitCheckbox ?? 'input'

type Props = {
    recoveryEntries: DesktopAddonRecoveryEntry[]
    addon: Addon
    categories: DesktopAddonOrganizationCategory[]
    categoryId: string | null
    currentTheme: string
    enabledScripts: string[]
    fallbackAddonImage: string
    getImagePath: (addon: Addon) => string
    imageReady: boolean
    isActive: boolean
    isDragging: boolean
    isFavorite: boolean
    onAssignCategory: (addon: Addon, categoryId: string | null) => void
    onClick: (addon: Addon) => void
    onDisable: (addon: Addon) => void
    onDragEnd: () => void
    onDragStart: (addon: Addon, event: React.DragEvent<HTMLDivElement>) => void
    onEnable: (addon: Addon) => void
    onSetFavorite: (addon: Addon, favorite: boolean) => void
}

type AddonImageProps = {
    alt: string
    fallbackSrc: string
    ready: boolean
    src: string
}

function AddonImage({ alt, fallbackSrc, ready, src }: AddonImageProps) {
    const [resolvedSrc, setResolvedSrc] = React.useState(src)
    const [loaded, setLoaded] = React.useState(false)

    return (
        <span className={extensionStylesV2.addonImageFrame}>
            {!ready || !loaded ? <Skeleton width={22} height={22} borderRadius={4} className={extensionStylesV2.addonImageSkeleton} /> : null}
            <img
                src={resolvedSrc}
                alt={alt}
                className={cn(extensionStylesV2.addonImage, ready && loaded && extensionStylesV2.addonImageVisible)}
                loading="lazy"
                onLoad={() => setLoaded(true)}
                onError={() => {
                    if (resolvedSrc === fallbackSrc) {
                        setLoaded(true)
                        return
                    }

                    setLoaded(false)
                    setResolvedSrc(fallbackSrc)
                }}
            />
        </span>
    )
}

export default function AddonCard({
    recoveryEntries,
    addon,
    categories,
    categoryId,
    currentTheme,
    enabledScripts,
    fallbackAddonImage,
    getImagePath,
    imageReady,
    isActive,
    isDragging,
    isFavorite,
    onAssignCategory,
    onClick,
    onDisable,
    onDragEnd,
    onDragStart,
    onEnable,
    onSetFavorite,
}: Props) {
    const { t } = useTranslation()
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const { user } = React.useContext(userContext)
    const addonNameId = React.useId()
    const organizerButtonRef = React.useRef<HTMLButtonElement>(null)
    const [organizerOpen, setOrganizerOpen] = React.useState(false)
    const isEnabled = addon.type === 'theme' ? addon.directoryName === currentTheme : enabledScripts.includes(addon.directoryName)
    const recoveryStatus = recoveryEntries.some(entry => entry.status === 'retrying') ? 'retrying' : recoveryEntries.length ? 'blocked' : null
    const legacyAddonRestrictionsEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions, false)
    const showLegacyRestriction = isRestrictedLegacyAddon(addon, legacyAddonRestrictionsEnabled) && isAddonAuthor(addon, user)
    const storeAddonId = String(addon.storeAddonId || '').trim()
    const imagePath = getImagePath(addon)
    const organizationLabel = t('extensions.organization.organizeAddon', { name: addon.name })
    const copyShareLink = async () => {
        if (!storeAddonId) return

        const shareUrl = new URL(`/store/${encodeURIComponent(storeAddonId)}`, config.WEBSITE_URL)

        try {
            await desktopApi.system.writeClipboardText(shareUrl.toString())
            toast.custom('success', t('common.doneTitle'), t('store.shareCopied'))
        } catch (error) {
            console.error('[Extensions] failed to copy addon share link', error)
            toast.custom('error', t('common.errorTitle'), t('store.shareFailed'))
        }
    }
    const organizationItems: DropdownMenuItem[] = [
        {
            key: 'favorite',
            label: isFavorite ? t('extensions.organization.removeFavorite') : t('extensions.organization.addFavorite'),
            icon: isFavorite ? <MdFavorite /> : <MdFavoriteBorder />,
            toggle: true,
            checked: isFavorite,
            onClick: () => onSetFavorite(addon, !isFavorite),
            divider: !storeAddonId,
        },
        ...(storeAddonId
            ? [
                  {
                      key: 'share',
                      label: t('store.share'),
                      icon: <MdShare />,
                      onClick: () => void copyShareLink(),
                      divider: true,
                  },
              ]
            : []),
        {
            key: 'category',
            label: t('extensions.organization.moveToCategory'),
            icon: <MdFolderOpen />,
            children: [
                {
                    key: 'category-none',
                    label: t('extensions.organization.uncategorized'),
                    radio: true,
                    checked: !categoryId,
                    onClick: () => onAssignCategory(addon, null),
                },
                ...categories.map(category => ({
                    key: `category-${category.id}`,
                    label: category.name,
                    radio: true,
                    checked: categoryId === category.id,
                    onClick: () => onAssignCategory(addon, category.id),
                })),
            ],
        },
    ]

    return (
        <div
            key={addon.directoryName}
            draggable
            className={cn(
                extensionStylesV2.addonCard,
                isActive && extensionStylesV2.addonCardSelected,
                isDragging && extensionStylesV2.addonCardDragging,
            )}
            onClick={() => onClick(addon)}
            onMouseDown={event => {
                // The dropdown otherwise treats a right click elsewhere in its row as an outside click.
                if (event.button === 2 && organizerOpen) event.stopPropagation()
            }}
            onContextMenu={event => {
                if (!event.currentTarget.contains(event.target as Node)) return

                event.preventDefault()
                if (!organizerOpen) organizerButtonRef.current?.click()
            }}
            onDragStart={event => onDragStart(addon, event)}
            onDragEnd={onDragEnd}
        >
            <span className={extensionStylesV2.addonType} aria-hidden>
                {addon.type === 'theme' ? <img src={staticAsset('assets/icons/ui/addon-type-sun.svg')} alt="" /> : <LuCodeXml />}
            </span>
            <AddonImage key={imagePath} src={imagePath} fallbackSrc={fallbackAddonImage} alt={addon.name} ready={imageReady} />
            <div className={extensionStylesV2.addonName} id={addonNameId}>
                {addon.name}
            </div>
            <div className={extensionStylesV2.addonActions} onClick={event => event.stopPropagation()}>
                {showLegacyRestriction ? <LegacyAddonRestrictionBadge className={extensionStylesV2.legacyRestrictionBadge} /> : null}
                <div className={extensionStylesV2.addonOrganizerSlot}>
                    <DropdownMenu
                        items={organizationItems}
                        menuClassName={extensionStylesV2.addonOrganizerMenu}
                        placement="right-start"
                        onOpenChange={setOrganizerOpen}
                    >
                        <TooltipButton tooltipText={organizationLabel} side="right" as="div" className={extensionStylesV2.addonOrganizerTooltip}>
                            <button
                                type="button"
                                ref={organizerButtonRef}
                                className={extensionStylesV2.addonOrganizerButton}
                                aria-label={organizationLabel}
                                aria-expanded={organizerOpen}
                            >
                                <MdMoreHoriz aria-hidden />
                            </button>
                        </TooltipButton>
                    </DropdownMenu>
                </div>
                <TooltipButton
                    as="span"
                    side="right"
                    className={extensionStylesV2.addonToggleSlot}
                    tooltipText={t(
                        recoveryStatus ? `extensions.recovery.${recoveryStatus}` : isEnabled ? 'extensions.disableAction' : 'common.enable',
                    )}
                >
                    {recoveryStatus ? (
                        <button
                            type="button"
                            aria-label={t(`extensions.recovery.${recoveryStatus}`)}
                            className={cn(extensionStylesV2.addonToggleHitArea, extensionStylesV2.addonRecoveryButton)}
                            onClick={() => onClick(addon)}
                        >
                            <MdErrorOutline size={18} aria-hidden />
                        </button>
                    ) : (
                        <label className={extensionStylesV2.addonToggleHitArea}>
                            <AddonCheckbox
                                type="checkbox"
                                className={cn(extensionStylesV2.addonCheckbox, !kitCheckbox && extensionStylesV2.addonCheckboxFallback)}
                                aria-labelledby={addonNameId}
                                checked={isEnabled}
                                onChange={event => (event.currentTarget.checked ? onEnable(addon) : onDisable(addon))}
                            />
                        </label>
                    )}
                </TooltipButton>
            </div>
        </div>
    )
}
