import React, { useEffect, useMemo, useState } from 'react'

import { Button as UIKitButton } from '@pulsesync/uikit/actions'
import { Skeleton } from '@pulsesync/uikit/feedback'
import { DropdownMenu, type DropdownMenuItem } from '@pulsesync/uikit/navigation'
import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { FaGithub } from 'react-icons/fa'
import {
    MdContentCopy,
    MdEdit,
    MdErrorOutline,
    MdKeyboardArrowDown,
    MdMoreHoriz,
    MdPowerSettingsNew,
    MdShare,
    MdStoreMallDirectory,
    MdSync,
} from 'react-icons/md'
import { useNavigate } from 'react-router'

import config from '@common/appConfig'
import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useModalContext } from '@app/providers/modal'
import { createContextMenuActions } from '@features/context_menu_themes/sectionConfig'
import { isAddonAuthor, isRestrictedLegacyAddon } from '@entities/addon/lib/legacyAddonRestrictions'
import { useLegacyAddonMigrationModal } from '@entities/addon/lib/useLegacyAddonMigrationModal'
import LegacyAddonRestrictionBadge from '@entities/addon/ui/LegacyAddonRestrictionBadge'
import userContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import { staticAsset } from '@shared/lib/staticAssets'
import Button from '@shared/ui/buttonV2'
import toast from '@shared/ui/toast'

import * as s from '@pages/extension/route/extBox/ThemeInfo/ThemeInfo.module.scss'

import type { DesktopAddonRecoveryEntry, DesktopAddonRecoverySnapshot } from '@common/addons/recovery'
import type AddonInterface from '@entities/addon/model/addon.interface'
import type { StoreAddon, StoreAddonVisibility } from '@entities/addon/model/storeAddon.interface'

interface Props {
    recoveryEntries: DesktopAddonRecoveryEntry[]
    recoveryConnection: DesktopAddonRecoverySnapshot['connection']
    addon: AddonInterface
    onEditProject?: (linkedOnly?: boolean) => Promise<boolean>
    isEnabled: boolean
    enableBlockedReason?: string | null
    dependencyInstallBusy?: boolean
    onInstallDependencies?: () => void
    hasStoreUpdate?: boolean
    storeUpdateBusy?: boolean
    storeChannelLoading?: boolean
    availableStoreChannels?: ('stable' | 'dev')[]
    onStoreChannelChange?: (channel: 'stable' | 'dev') => void
    onStoreUpdate?: () => void
    onToggleEnabled: (enabled: boolean) => void
    publication?: StoreAddon | null
    publicationChangelogText?: string
    publicationGithubUrlText?: string
    canManagePublication?: boolean
    publicationBusy?: boolean
    onPublicationChangelogChange?: (value: string) => void
    onPublicationGithubUrlChange?: (value: string) => void
    onPublishAddon?: (
        changelogText: string,
        githubUrl: string,
        usedAiDuringDevelopment: boolean,
        previewPath: string,
        visibility?: StoreAddonVisibility,
        releaseChannel?: 'stable' | 'dev',
    ) => void
    onUpdateAddon?: (
        changelogText: string,
        githubUrl: string,
        usedAiDuringDevelopment: boolean,
        previewPath: string,
        visibility?: StoreAddonVisibility,
        releaseChannel?: 'stable' | 'dev',
    ) => void
    setSelectedTags?: React.Dispatch<React.SetStateAction<Set<string>>>
}

function useResolvedImage(url: string | null, fallback: string | null) {
    const [state, setState] = useState<{
        loading: boolean
        resolved: string | null
        source: string | null
    }>(() => ({ loading: Boolean(url), resolved: url ? null : fallback, source: url }))

    useEffect(() => {
        if (!url) {
            setState({ loading: false, resolved: fallback, source: null })
            return
        }

        let active = true
        setState({ loading: true, resolved: null, source: url })
        const img = new Image()
        img.onload = () => {
            if (active) setState({ loading: false, resolved: url, source: url })
        }
        img.onerror = () => {
            if (active) setState({ loading: false, resolved: fallback, source: url })
        }
        img.src = url

        return () => {
            active = false
        }
    }, [url, fallback])

    if (state.source !== url) {
        return { loading: Boolean(url), resolved: url ? null : fallback }
    }

    return state
}

function normalizeAuthorNames(author: AddonInterface['author']): string[] {
    if (typeof author === 'string') {
        return author
            .split(',')
            .map(name => name.trim())
            .filter(Boolean)
    }

    return author.map(name => String(name).trim()).filter(Boolean)
}

const ThemeInfo: React.FC<Props> = ({
    recoveryEntries,
    recoveryConnection,
    addon,
    onEditProject,
    isEnabled,
    enableBlockedReason = null,
    dependencyInstallBusy = false,
    onInstallDependencies,
    hasStoreUpdate = false,
    storeUpdateBusy = false,
    storeChannelLoading = false,
    availableStoreChannels = [],
    onStoreChannelChange,
    onStoreUpdate,
    onToggleEnabled,
    publication,
    publicationChangelogText = '',
    publicationGithubUrlText = '',
    canManagePublication = false,
    publicationBusy = false,
    onPublicationChangelogChange,
    onPublicationGithubUrlChange,
    onPublishAddon,
    onUpdateAddon,
    setSelectedTags,
}) => {
    const { t } = useTranslation()
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const { Modals, openModal, setModalState } = useModalContext()
    const { refreshAddons, user } = React.useContext(userContext)
    const nav = useNavigate()
    const fallbackBanner = staticAsset('assets/images/no_themeBackground.png')

    const authorNames = normalizeAuthorNames(addon.author)

    const [isMac, setIsMac] = useState(false)
    const [recoveryPending, setRecoveryPending] = useState<string | null>(null)
    const recoveryEntry = recoveryEntries.find(entry => entry.status === 'quarantined') ?? recoveryEntries[0]
    const isRecoveryBlocked = isEnabled && !!recoveryEntry
    const recoveryBusy = recoveryPending === addon.directoryName || recoveryEntries.some(entry => entry.status === 'retrying')
    const canRetryRecovery = isRecoveryBlocked && recoveryConnection === 'connected' && recoveryEntry?.connected && !recoveryBusy

    const retryRecovery = async (entry: DesktopAddonRecoveryEntry) => {
        const directoryName = addon.directoryName
        setRecoveryPending(directoryName)
        try {
            await desktopApi.addons.retryRecovery(entry)
        } catch (error) {
            console.error('[Addon recovery] Retry failed:', error)
            toast.custom('error', t('common.errorTitle'), t('extensions.recovery.retryFailed'))
        } finally {
            setRecoveryPending(current => (current === directoryName ? null : current))
        }
    }

    const requestRecovery = () => {
        if (!recoveryEntry || !canRetryRecovery) return
        if (recoveryEntry.runtime === 'legacy') {
            openModal(Modals.BASIC_CONFIRMATION, {
                title: t('extensions.recovery.restartTitle'),
                description: t('extensions.recovery.restartDescription'),
                confirmLabel: t('extensions.recovery.restartAction'),
                confirmVariant: 'primary',
                confirmDisabled: false,
                onConfirm: () => void retryRecovery(recoveryEntry),
            })
        } else {
            void retryRecovery(recoveryEntry)
        }
    }

    const showRecoveryDetails = () => {
        if (!recoveryEntry) return
        const description = [recoveryEntry.details || recoveryEntry.reason || t('extensions.recovery.description')]
        if (!recoveryEntry.connected || recoveryConnection !== 'connected') description.push(t('extensions.recovery.disconnected'))
        if (!isEnabled) description.push(t('extensions.recovery.disabled'))
        if (recoveryEntry.runtime === 'legacy') description.push(t('extensions.recovery.restartDescription'))
        openModal(Modals.BASIC_CONFIRMATION, {
            title: t('extensions.recovery.stoppedTitle', { name: recoveryEntry.name }),
            description: description.join('\n\n'),
            confirmLabel: t(recoveryEntry.runtime === 'legacy' ? 'extensions.recovery.restartAction' : 'extensions.recovery.retry'),
            confirmVariant: 'primary',
            confirmDisabled: !canRetryRecovery,
            onConfirm: () => void retryRecovery(recoveryEntry),
        })
    }

    const copyRecoveryDetails = async () => {
        if (!recoveryEntry) return
        try {
            await desktopApi.system.writeClipboardText(JSON.stringify(recoveryEntry, null, 2))
            toast.custom('success', t('common.doneTitle'), t('extensions.recovery.copied'))
        } catch {
            toast.custom('error', t('common.errorTitle'), t('extensions.recovery.copyFailed'))
        }
    }
    const isGif = (fn?: string | null) => !!fn && /\.gif$/i.test(fn)

    useEffect(() => {
        let active = true
        desktopApi.getRuntimeInfo().then(runtimeInfo => {
            if (active) {
                setIsMac(runtimeInfo.isMac)
            }
        })

        return () => {
            active = false
        }
    }, [])

    const getAssetUrl = (file: string) =>
        `http://127.0.0.1:${config.MAIN_PORT}/addon_file?directory=${encodeURIComponent(addon.directoryName)}&file=${encodeURIComponent(file)}`

    const bannerSource = useMemo(() => {
        if (!addon.banner || (isMac && isGif(addon.banner))) return null
        return getAssetUrl(addon.banner)
    }, [addon.banner, addon.directoryName, isMac])

    const logoSource = useMemo(() => {
        const logoFile = addon.libraryLogo?.trim() || addon.image?.trim()
        if (!logoFile || (isMac && isGif(logoFile))) return null
        if (/^(https?:\/\/|data:)/i.test(logoFile)) return logoFile
        return getAssetUrl(logoFile)
    }, [addon.directoryName, addon.image, addon.libraryLogo, isMac])

    const { loading: bannerLoading, resolved: bannerUrl } = useResolvedImage(bannerSource, fallbackBanner)
    const { loading: logoLoading, resolved: logoUrl } = useResolvedImage(logoSource, null)
    const hasLogo = logoLoading || Boolean(logoUrl)

    const authorsDisplay = authorNames.join(', ')
    const canAccessStore = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientExtensionStoreAccess, false)
    const storeAddonId = String(publication?.id || addon.storeAddonId || '').trim()
    const storeReleaseChannel = addon.storeReleaseChannel ?? 'stable'
    const storeChannelLabels = {
        stable: t('extensions.publication.channelStable'),
        dev: t('extensions.publication.channelDev'),
    }
    const canOpenStorePublication = canAccessStore && Boolean(storeAddonId)
    const legacyAddonRestrictionsEnabled = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientLegacyAddonRestrictions, false)
    const showLegacyRestriction = isRestrictedLegacyAddon(addon, legacyAddonRestrictionsEnabled) && isAddonAuthor(addon, user)
    const openLegacyAddonMigrationModal = useLegacyAddonMigrationModal()
    const resolvedGithubUrl = (publication?.currentRelease?.githubUrl || publicationGithubUrlText || '').trim()
    const hasGithubUrl = Boolean(resolvedGithubUrl)
    const openStorePublication = () => {
        if (!storeAddonId) return
        nav('/store', {
            state: publication?.currentRelease ? { openAddon: publication, openAddonId: storeAddonId } : { openAddonId: storeAddonId },
        })
    }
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
    const openPublication = () => {
        if (showLegacyRestriction) {
            openLegacyAddonMigrationModal()
            return
        }

        openModal(Modals.EXTENSION_PUBLICATION_MODAL, {
            addon,
            authorsDisplay,
            publication: publication ?? null,
            publicationBusy,
            changelogText: publicationChangelogText,
            githubUrlText: publicationGithubUrlText,
            onChangeChangelog: onPublicationChangelogChange ?? null,
            onChangeGithubUrl: onPublicationGithubUrlChange ?? null,
            onPublish: onPublishAddon ?? null,
            onUpdate: onUpdateAddon ?? null,
        })
    }
    const managementItems: DropdownMenuItem[] = [
        ...(recoveryEntry
            ? [
                  {
                      key: 'recovery-details',
                      label: t('extensions.recovery.details'),
                      icon: <MdErrorOutline size={18} />,
                      onClick: showRecoveryDetails,
                  },
                  {
                      key: 'recovery-copy',
                      label: t('extensions.recovery.copy'),
                      icon: <MdContentCopy size={18} />,
                      onClick: () => void copyRecoveryDetails(),
                      divider: !isRecoveryBlocked,
                  },
              ]
            : []),
        ...(isRecoveryBlocked
            ? [
                  {
                      key: 'recovery-disable',
                      label: t('extensions.disableAction'),
                      icon: <MdPowerSettingsNew size={18} />,
                      onClick: () => onToggleEnabled(false),
                      divider: true,
                  },
              ]
            : []),
        ...(canManagePublication
            ? [
                  {
                      key: 'publication',
                      label: t('extensions.publication.statusLabel'),
                      icon: <MdSync size={18} />,
                      onClick: openPublication,
                      divider: !storeAddonId,
                  },
              ]
            : []),
        ...(storeAddonId
            ? [
                  {
                      key: 'share',
                      label: t('store.share'),
                      icon: <MdShare size={18} />,
                      onClick: () => void copyShareLink(),
                      divider: true,
                  },
              ]
            : []),
        ...createContextMenuActions(
            { showDirectory: true, showExport: true, showDelete: true },
            addon,
            { Modals, openModal, setModalState },
            refreshAddons,
        )
            .filter(item => item.show && item.icon)
            .map((item, index) => ({ key: `management-${index}`, label: item.label, icon: item.icon, onClick: item.onClick })),
    ]
    return (
        <div className={s.summary}>
            <div className={s.themeInfo} style={bannerUrl ? { backgroundImage: `url(${bannerUrl})` } : undefined}>
                {bannerLoading ? <Skeleton width="100%" height="100%" borderRadius={12} className={s.mediaSkeleton} /> : null}
            </div>

            <div className={cn(s.identityRow, !hasLogo && s.identityRowWithoutLogo)}>
                {hasLogo ? (
                    <button className={s.libraryLogo} onClick={() => nav(`/${encodeURIComponent(addon.directoryName)}`)} aria-label={addon.name}>
                        {logoLoading ? (
                            <Skeleton width="100%" height="100%" borderRadius={11} className={s.mediaSkeleton} />
                        ) : logoUrl ? (
                            <img className={s.libraryLogoImg} src={logoUrl} alt="" />
                        ) : null}
                    </button>
                ) : null}

                <div className={s.actions}>
                    {hasStoreUpdate ? (
                        <Button className={cn(s.toggleButton, s.updateState)} onClick={onStoreUpdate} disabled={storeUpdateBusy}>
                            {storeUpdateBusy ? t('common.importing') : t('layout.updateAction')}
                        </Button>
                    ) : isRecoveryBlocked ? (
                        <Button className={cn(s.toggleButton, s.disabledState)} disabled={!canRetryRecovery} onClick={requestRecovery}>
                            {t(recoveryBusy ? 'extensions.recovery.retrying' : 'extensions.recovery.retry')}
                        </Button>
                    ) : (
                        <Button
                            className={cn(
                                s.toggleButton,
                                isEnabled && !recoveryEntries.length ? s.enabledState : s.disabledState,
                                !isEnabled && enableBlockedReason && s.dependencyInstallButton,
                            )}
                            disabled={dependencyInstallBusy || (!isEnabled && !!enableBlockedReason && !onInstallDependencies)}
                            title={!isEnabled && enableBlockedReason ? enableBlockedReason : undefined}
                            onClick={() => {
                                if (!isEnabled && enableBlockedReason && onInstallDependencies) onInstallDependencies()
                                else onToggleEnabled(!isEnabled)
                            }}
                        >
                            {dependencyInstallBusy
                                ? t('common.importing')
                                : isEnabled
                                  ? t('extensions.disableAction')
                                  : enableBlockedReason
                                    ? t('extensions.relations.installDependencies')
                                    : t('common.enable')}
                        </Button>
                    )}

                    <DropdownMenu items={managementItems} menuClassName={s.managementMenu} placement="right-start">
                        <Button className={s.miniButton} title={t('common.more')}>
                            <MdMoreHoriz size={20} />
                        </Button>
                    </DropdownMenu>
                </div>
            </div>

            <div className={s.copy}>
                <div className={s.titleRow}>
                    <h1>{addon.name}</h1>
                    {isRecoveryBlocked ? (
                        <span className={s.recoveryState} role="status">
                            <MdErrorOutline size={16} aria-hidden />
                            {t(recoveryBusy ? 'extensions.recovery.retrying' : 'extensions.recovery.shortStopped')}
                        </span>
                    ) : null}
                </div>
                {addon.description ? <p>{addon.description}</p> : null}
            </div>

            {!!addon.duplicateDirectories?.length && (
                <section className={s.section}>
                    <p className={s.duplicateFolders}>
                        {t('extensions.duplicateDirectories', {
                            selected: addon.directoryName,
                            copies: addon.duplicateDirectories.join(', '),
                        })}
                    </p>
                    <Button className={s.linkButton} onClick={() => desktopApi.addons.openRootDirectory()}>
                        {t('options.addonsDirectory')}
                    </Button>
                </section>
            )}

            {addon.type === 'web-addon' && isAddonAuthor(addon, user) && onEditProject && (
                <section className={s.section}>
                    <Button className={s.linkButton} onClick={() => void onEditProject()}>
                        <MdEdit size={16} /> {t('extensions.project.editProject')}
                    </Button>
                </section>
            )}

            <div className={s.meta}>
                <div className={s.metaItem}>
                    <span className={s.label}>{t('extensions.meta.version')}</span>
                    <span className={s.value}>{addon.version ?? t('common.emDash')}</span>
                </div>
                <div className={s.metaItem}>
                    <span className={s.label}>{t('extensions.meta.updated')}</span>
                    <span className={s.value}>{addon.lastModified ?? t('common.emDash')}</span>
                </div>
                <div className={s.metaItem}>
                    <span className={s.label}>{t('extensions.meta.size')}</span>
                    <span className={s.value}>{addon.size ?? t('common.emDash')}</span>
                </div>
                <div className={s.metaItem}>
                    <span className={s.label}>{t('extensions.meta.source')}</span>
                    <span className={s.value}>{addon.installSource === 'store' ? t('extensions.source.store') : t('extensions.source.local')}</span>
                </div>
                {availableStoreChannels.includes('dev') && (
                    <div className={s.channelMetaRow}>
                        <span className={s.label}>{t('extensions.publication.channelLabel')}</span>
                        <DropdownMenu
                            items={(['stable', 'dev'] as const).map(channel => ({
                                key: channel,
                                label: storeChannelLabels[channel],
                                radio: true,
                                checked: storeReleaseChannel === channel,
                                disabled:
                                    storeChannelLoading ||
                                    storeUpdateBusy ||
                                    (channel !== storeReleaseChannel && !availableStoreChannels.includes(channel)),
                                onClick: () => onStoreChannelChange?.(channel),
                            }))}
                            placement="bottom-start"
                        >
                            <UIKitButton
                                type="button"
                                variant="ghost"
                                size="compact"
                                uppercase={false}
                                icon={<MdKeyboardArrowDown />}
                                iconPosition="right"
                                disabled={storeUpdateBusy}
                            >
                                {storeChannelLabels[storeReleaseChannel]}
                            </UIKitButton>
                        </DropdownMenu>
                    </div>
                )}
            </div>

            <section className={s.section}>
                <h2>{t('extensions.meta.authors')}</h2>
                <div className={s.chipList}>
                    {authorNames.map(author => (
                        <button key={author} className={s.authorChip} onClick={() => openModal(Modals.USER_PROFILE, { profileName: author })}>
                            <span /> {author}
                        </button>
                    ))}
                </div>
            </section>

            {(showLegacyRestriction || addon.tags?.length > 0) && (
                <section className={s.section}>
                    <h2>{t('extensions.meta.tags')}</h2>
                    <div className={s.chipList}>
                        {showLegacyRestriction ? <LegacyAddonRestrictionBadge className={s.legacyRestrictionTag} /> : null}
                        {addon.tags?.map(tag => (
                            <Button key={tag} className={s.tag} onClick={() => setSelectedTags?.(previous => new Set([...previous, tag]))}>
                                {tag}
                            </Button>
                        ))}
                    </div>
                </section>
            )}

            {(canOpenStorePublication || hasGithubUrl) && (
                <section className={s.section}>
                    <h2>{t('extensions.linksTitle')}</h2>
                    <div className={s.linkList}>
                        {canOpenStorePublication ? (
                            <Button className={s.linkButton} onClick={openStorePublication}>
                                <MdStoreMallDirectory size={16} /> {t('extensions.actions.openStore')}
                            </Button>
                        ) : null}
                        {hasGithubUrl ? (
                            <Button className={s.linkButton} onClick={() => window.open(resolvedGithubUrl, '_blank', 'noopener,noreferrer')}>
                                <FaGithub size={16} /> {t('extensions.actions.openGithub')}
                            </Button>
                        ) : null}
                    </div>
                </section>
            )}
        </div>
    )
}

export default ThemeInfo
