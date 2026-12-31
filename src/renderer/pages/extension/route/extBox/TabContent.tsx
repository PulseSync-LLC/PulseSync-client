import React, { useMemo, useState } from 'react'

import { useTranslation } from 'react-i18next'

import appConfig from '@common/appConfig'
import AddonRelationsPanel from '@pages/extension/route/extBox/AddonRelationsPanel'
import MetadataEditor from '@pages/extension/route/extBox/MetadataEditor'
import { DESCRIPTION_TAB, LICENSE_TAB, PUBLICATION_CHANGELOG_TAB, RELATIONS_TAB } from '@pages/extension/route/extBox/types'
import ConfigurationSettings from '@features/configurationSettings/ConfigurationSettings'
import ConfigurationSettingsEdit from '@features/configurationSettings/ConfigurationSettingsEdit'
import { normalizeStoreAddonChangelogMarkdown } from '@entities/addon/lib/storeAddonChangelog'
import { desktopApi } from '@shared/desktop/desktopApi'
import MarkdownContent from '@shared/ui/PSUI/MarkdownContent'

import * as styles from '@pages/extension/route/extensionview.module.scss'

import type { useConfig } from './useConfig'
import type Addon from '@entities/addon/model/addon.interface'
import type { StoreAddonRelease } from '@entities/addon/model/storeAddon.interface'
import type { AddonConfig } from '@features/configurationSettings/types'
import type { ActiveTab, AddonRelationsProps, DocTab } from '@pages/extension/route/extBox/types'

interface Props extends AddonRelationsProps, ReturnType<typeof useConfig> {
    active: ActiveTab
    docs: DocTab[]
    editMode: boolean
    addon: Addon
    addonRelationsEnabled?: boolean
    relationLabels?: Record<string, string>
    canEditMetadata?: boolean
    publicationReleases?: StoreAddonRelease[]
}

const createDefaultTemplate = (): AddonConfig => ({
    sections: [
        {
            title: 'Interface',
            items: [
                {
                    id: 'primaryColor',
                    name: 'Primary color',
                    description: 'Main accent color for buttons and highlights',
                    type: 'color',
                    value: '#3b82f6',
                    defaultValue: '#3b82f6',
                },
                {
                    id: 'secondaryColor',
                    name: 'Secondary color',
                    description: 'Additional accent color for UI elements',
                    type: 'color',
                    value: '#10b981',
                    defaultValue: '#10b981',
                },
                {
                    id: 'borderRadius',
                    name: 'Border radius',
                    description: 'Roundness of cards, buttons, and inputs',
                    type: 'slider',
                    min: 0,
                    max: 30,
                    step: 1,
                    value: 8,
                    defaultValue: 8,
                },
                {
                    id: 'layoutStyle',
                    name: 'Layout style',
                    description: 'Choose how lists and blocks should be displayed',
                    type: 'selector',
                    value: 2,
                    options: {
                        '1': { event: 'grid', name: 'Grid' },
                        '2': { event: 'list', name: 'List' },
                        '3': { event: 'compact', name: 'Compact' },
                    },
                    defaultValue: 2,
                },
                {
                    id: 'darkMode',
                    name: 'Dark mode',
                    description: 'Enable the dark appearance for the interface',
                    type: 'button',
                    value: false,
                    defaultValue: false,
                },
            ],
        },
        {
            title: 'Player',
            items: [
                {
                    id: 'enableCrossfade',
                    name: 'Enable crossfade',
                    description: 'Smoothly fade between tracks during playback',
                    type: 'button',
                    value: true,
                    defaultValue: true,
                },
                {
                    id: 'crossfadeDuration',
                    name: 'Crossfade duration',
                    description: 'Length of the fade effect between tracks in seconds',
                    type: 'slider',
                    min: 0,
                    max: 12,
                    step: 1,
                    value: 6,
                    defaultValue: 6,
                },
                {
                    id: 'audioQuality',
                    name: 'Audio quality',
                    description: 'Preferred playback quality',
                    type: 'selector',
                    value: 3,
                    options: {
                        '1': { event: 'low', name: 'Low' },
                        '2': { event: 'medium', name: 'Medium' },
                        '3': { event: 'high', name: 'High' },
                    },
                    defaultValue: 3,
                },
                {
                    id: 'customEqualizerPreset',
                    name: 'Custom equalizer preset',
                    description: 'Path to your custom EQ preset file',
                    type: 'file',
                    value: '',
                    defaultValue: '',
                },
            ],
        },
        {
            title: 'Notifications',
            items: [
                {
                    id: 'desktopNotifications',
                    name: 'Desktop notifications',
                    description: 'Show notifications for important events',
                    type: 'button',
                    value: true,
                    defaultValue: true,
                },
                {
                    id: 'notificationSound',
                    name: 'Notification sound',
                    description: 'Select the sound played for notifications',
                    type: 'selector',
                    value: 1,
                    options: {
                        '1': { event: 'chime', name: 'Chime' },
                        '2': { event: 'pop', name: 'Pop' },
                        '3': { event: 'ding', name: 'Ding' },
                    },
                    defaultValue: 1,
                },
                {
                    id: 'notificationVolume',
                    name: 'Notification volume',
                    description: 'Volume level for notification sounds',
                    type: 'slider',
                    min: 0,
                    max: 100,
                    step: 5,
                    value: 60,
                    defaultValue: 60,
                },
            ],
        },
        {
            title: 'About',
            items: [
                {
                    id: 'aboutName',
                    name: 'Application name',
                    description: 'Displayed name of the application or theme',
                    type: 'text',
                    value: 'PulseSync',
                    defaultValue: 'PulseSync',
                },
                {
                    id: 'aboutTagline',
                    name: 'Tagline',
                    description: 'Short description shown near the title',
                    type: 'text',
                    value: 'Your music, your rules',
                    defaultValue: 'Your music, your rules',
                },
                {
                    id: 'aboutVersion',
                    name: 'Version',
                    description: 'Version label displayed in the UI',
                    type: 'text',
                    value: '1.0.0',
                    defaultValue: '1.0.0',
                },
                {
                    id: 'customLogo',
                    name: 'Custom logo',
                    description: 'Path to a logo image file',
                    type: 'file',
                    value: '',
                    defaultValue: '',
                },
            ],
        },
    ],
})

const TabContent: React.FC<Props> = ({
    active,
    docs,
    configStatus,
    config,
    editConfig,
    configApi,
    editMode,
    addon,
    addonRelationsEnabled = false,
    relationLabels,
    relationStoreAddons,
    relationsLoading,
    relationsLoadFailed,
    dependencyInstallBusy,
    onInstallDependency,
    onRetryRelations,
    canEditMetadata = false,
    publicationReleases = [],
}) => {
    const { t } = useTranslation()
    const [creating, setCreating] = useState(false)

    const asset = useMemo(
        () => (f: string) =>
            `http://127.0.0.1:${appConfig.MAIN_PORT}/addon_file?directory=${encodeURIComponent(addon.directoryName)}&file=${encodeURIComponent(f)}`,
        [addon.directoryName],
    )

    const MDImg: React.FC<React.ImgHTMLAttributes<HTMLImageElement>> = ({ src = '', alt, ...rest }) => {
        let resolved = src
        if (!/^(https?:|data:)/i.test(src)) resolved = asset(src)
        else if (src.includes('github.com') && src.includes('/blob/'))
            resolved = src.replace('github.com/', 'raw.githubusercontent.com/').replace('/blob/', '/')
        return <img src={resolved} alt={alt} {...rest} />
    }

    const activeConfig = editMode ? (editConfig ?? config) : config
    if (active === 'Settings') {
        if (configStatus === 'loading')
            return (
                <div className={styles.alertContent} role="status">
                    {t('common.loading')}
                </div>
            )
        if (configStatus === 'error' || configStatus === 'invalid') {
            return (
                <div className={styles.alertContent} role="alert">
                    <p>{t(configStatus === 'invalid' ? 'extensions.configInvalid' : 'extensions.configReadError')}</p>
                    <button className={styles.primaryButton} onClick={() => void configApi.reload()}>
                        {t('extensions.configRetry')}
                    </button>
                    <button className={styles.primaryButton} onClick={() => desktopApi.addons.openDirectory(addon.directoryName)}>
                        {t('extensions.configFolder')}
                    </button>
                </div>
            )
        }
        if (configStatus === 'missing' && addon.type !== 'web-addon')
            return (
                <div className={styles.alertContent}>
                    <p>{t('extensions.handleEventsMissing')}</p>
                    <button
                        className={styles.primaryButton}
                        disabled={creating}
                        onClick={async () => {
                            setCreating(true)
                            try {
                                await configApi.create(createDefaultTemplate())
                            } finally {
                                setCreating(false)
                            }
                        }}
                    >
                        {t('extensions.createHandleEvents')}
                    </button>
                </div>
            )

        if (!activeConfig || (!editMode && !activeConfig.sections.length)) {
            return <div className={styles.alertContent}>{t('extensions.configEmpty')}</div>
        }

        return editMode && editConfig ? (
            <ConfigurationSettingsEdit
                addonId={addon.directoryName}
                configApi={configApi}
                save={configApi.saveSchema}
                configData={activeConfig}
                filePreviewSrc={asset}
            />
        ) : (
            <ConfigurationSettings
                addonId={addon.directoryName}
                configApi={configApi}
                save={configApi.save}
                saveSecret={
                    addon.type === 'web-addon' && Array.isArray(addon.settings?.sections)
                        ? (key, value) => desktopApi.addons.setSettingsSecret(addon.id, key, value)
                        : undefined
                }
                onAction={
                    addon.type === 'web-addon' && Array.isArray(addon.settings?.sections)
                        ? actionId => desktopApi.addons.runSettingsAction(addon.id, actionId)
                        : undefined
                }
                configData={activeConfig}
                filePreviewSrc={asset}
            />
        )
    }

    if (active === 'Metadata') {
        if (!canEditMetadata) {
            return <div className={styles.alertContent}>{t('metadata.authorOnlyAccess')}</div>
        }

        return <MetadataEditor addonPath={addon.path} addonRelationsEnabled={addonRelationsEnabled} />
    }

    if (active === RELATIONS_TAB && addonRelationsEnabled) {
        return (
            <div className={styles.galleryContainer}>
                <AddonRelationsPanel
                    addon={addon}
                    relationLabels={relationLabels}
                    relationStoreAddons={relationStoreAddons}
                    relationsLoading={relationsLoading}
                    relationsLoadFailed={relationsLoadFailed}
                    dependencyInstallBusy={dependencyInstallBusy}
                    onInstallDependency={onInstallDependency}
                    onRetryRelations={onRetryRelations}
                />
            </div>
        )
    }

    if (active === PUBLICATION_CHANGELOG_TAB && addon.installSource === 'store' && publicationReleases.length > 0) {
        return (
            <div className={styles.galleryContainer}>
                <div className={styles.changelogPanel}>
                    <div className={styles.changelogTitle}>{t('extensions.publication.changelogTabTitle')}</div>
                    {publicationReleases.length ? (
                        <div className={styles.changelogList}>
                            {publicationReleases.map(release => {
                                const changelogMarkdown = normalizeStoreAddonChangelogMarkdown(release.changelog)

                                return (
                                    <div key={release.id} className={styles.changelogItem}>
                                        <div className={styles.changelogVersionRow}>
                                            <span className={styles.changelogVersion}>v{release.version}</span>
                                            <span className={styles.changelogDate}>
                                                {new Date(release.updatedAt || release.createdAt).toLocaleDateString()}
                                            </span>
                                        </div>
                                        {changelogMarkdown ? (
                                            <MarkdownContent>{changelogMarkdown}</MarkdownContent>
                                        ) : (
                                            <div className={styles.alertContent}>{t('extensions.publication.changelogEmpty')}</div>
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                    ) : (
                        <div className={styles.alertContent}>{t('extensions.publication.changelogEmpty')}</div>
                    )}
                </div>
            </div>
        )
    }

    const doc =
        active === DESCRIPTION_TAB
            ? docs.find(d => (d.value || d.title).toLowerCase() === 'readme') || {
                  title: t('extensions.tabs.description'),
                  value: DESCRIPTION_TAB,
                  content: addon.description || '',
                  isMarkdown: true,
              }
            : active === LICENSE_TAB
              ? docs.find(d => /license|licence|mit/i.test(d.value || d.title))
              : docs.find(d => (d.value || d.title) === active)
    if (!doc) return null
    if (active === LICENSE_TAB && !doc.isMarkdown) {
        return <div className={styles.licenseText}>{doc.content}</div>
    }

    return (
        <div className={styles.galleryContainer}>
            <MarkdownContent
                components={{
                    img: MDImg,
                    a: ({ ...p }) => (
                        <a
                            href={p.href?.startsWith('#') ? p.href : `${encodeURIComponent(addon.directoryName)}/${p.href}`}
                            target="_blank"
                            rel="noreferrer"
                            {...p}
                        >
                            {p.children}
                        </a>
                    ),
                }}
            >
                {doc.content || addon.description}
            </MarkdownContent>
        </div>
    )
}

export default TabContent
