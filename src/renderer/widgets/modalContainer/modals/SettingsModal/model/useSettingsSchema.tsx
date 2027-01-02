import { lazy } from 'react'

import { useTranslation } from 'react-i18next'
import {
    MdAccountCircle,
    MdCloudQueue,
    MdCode,
    MdDevices,
    MdExtension,
    MdInfoOutline,
    MdInsights,
    MdLaunch,
    MdLink,
    MdLockOutline,
    MdMusicNote,
    MdScience,
    MdSettings,
    MdShare,
    MdSystemUpdateAlt,
    MdVideocam,
    MdWidgets,
} from 'react-icons/md'

import { interactionFields, privacyFields } from '@entities/user/api/profilePrivacy'

import type SettingsInterface from '@entities/settings/model/settings.interface'
import type { useSettingsActions } from '@features/settings/model/useSettingsActions'
import type { DeveloperSetting, SettingsCategorySchema, SettingsSectionSchema } from '@widgets/modalContainer/modals/SettingsModal/model/types'
import type { ReactNode } from 'react'

type SettingsActions = ReturnType<typeof useSettingsActions>

const DeveloperToolsPanel = lazy(() => import('@features/developerTools/DeveloperToolsPanel'))
const ExperimentOverridesPanel = lazy(() => import('@features/developerTools/ExperimentOverridesPanel'))

interface UseSettingsSchemaOptions {
    actions: SettingsActions
    app: SettingsInterface
    canOverrideExperiments: boolean
    hasDeveloperSection: boolean
    isLocalDev: boolean
    accountSettings: { profile: ReactNode; privacy: ReactNode; connections: ReactNode; sessions: ReactNode } | null
    onNavigate: (path: string) => void
    onUpdateDeveloperSetting: (setting: DeveloperSetting, checked: boolean) => void
}

export function useSettingsSchema({
    actions,
    app,
    canOverrideExperiments,
    hasDeveloperSection,
    isLocalDev,
    accountSettings,
    onNavigate,
    onUpdateDeveloperSetting,
}: UseSettingsSchemaOptions): SettingsCategorySchema[] {
    const { t } = useTranslation()
    const widgetInstalled = actions.widgetStatus === 'installed'
    const widgetBusy = actions.widgetStatus === null || actions.widgetStatus === 'installing'
    const widgetIncomplete = actions.widgetStatus === 'incomplete'
    const isModInstalled = app.mod.installed && Boolean(app.mod.version)
    const backendSelected = !actions.isAutonomousMode && actions.updateSource === 'backend'
    const githubSelected = actions.isAutonomousMode || actions.updateSource === 'github'
    const { clientChannel } = actions
    // Choosing the build channel clears the override, exactly like the default option.
    const channelItems = clientChannel.options
        .filter(option => option.value !== clientChannel.state?.buildChannel || option.selected)
        .map(option => ({
            id: option.value,
            label: option.label,
            description:
                option.value === 'unavailable'
                    ? undefined
                    : option.disabled
                      ? t('header.updateChannel.switchDisabled')
                      : t(`header.updateChannel.description.${option.value}`),
            selected: option.selected,
            disabled: option.disabled || actions.updateSourceSwitchBlocked || !!clientChannel.pending,
            onSelect: () => void clientChannel.select(option.value),
        }))
    const selectedModSource = actions.modSourceCatalog.selected
    const branchSourceItems = actions.modSourceCatalog.branches.map(build => ({
        id: `mod-source-branch-${build.branch}`,
        label: build.branch === 'dev' ? t('contextMenu.mod.devBranch') : build.branch,
        description: t('contextMenu.mod.experimentalBuild', {
            commit: build.commit.slice(0, 7),
            version: build.version,
        }),
        selected: selectedModSource.type === 'branch' && selectedModSource.branch === build.branch,
        disabled: actions.modSourceLoading,
        onSelect: () => void actions.setModSource({ type: 'branch', branch: build.branch }),
    }))

    if (selectedModSource.type === 'branch' && !actions.modSourceCatalog.branches.some(build => build.branch === selectedModSource.branch)) {
        branchSourceItems.push({
            id: `mod-source-branch-${selectedModSource.branch}`,
            label: selectedModSource.branch === 'dev' ? t('contextMenu.mod.devBranch') : selectedModSource.branch,
            description: t('contextMenu.mod.branchUnavailable'),
            selected: true,
            disabled: true,
            onSelect: () => {},
        })
    }

    const categories: SettingsCategorySchema[] = [
        {
            id: 'application',
            label: 'PulseSync',
            sections: [
                {
                    id: 'general',
                    icon: MdSettings,
                    label: t('settingsModal.sections.general'),
                    title: t('settingsModal.sections.general'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'language',
                                title: t('contextMenu.language.title'),
                                kind: 'segmented',
                                items: [
                                    {
                                        id: 'language-ru',
                                        label: t('contextMenu.language.russian'),
                                        selected: app.settings.language === 'ru',
                                        onSelect: () => void actions.setLanguage('ru'),
                                    },
                                    {
                                        id: 'language-en',
                                        label: t('contextMenu.language.english'),
                                        selected: app.settings.language === 'en',
                                        onSelect: () => void actions.setLanguage('en'),
                                    },
                                ],
                            },
                            {
                                id: 'application',
                                title: t('contextMenu.appSettings.title'),
                                items: [
                                    {
                                        id: 'hardware-acceleration',
                                        kind: 'toggle',
                                        label: t('contextMenu.appSettings.hardwareAcceleration'),
                                        checked: app.settings.hardwareAcceleration,
                                        onChange: checked => actions.toggleSetting('hardwareAcceleration', checked),
                                    },
                                    ...(app.info.devmark
                                        ? [
                                              {
                                                  id: 'show-dev-frame',
                                                  kind: 'toggle' as const,
                                                  label: t('contextMenu.misc.showDevFrame'),
                                                  description: t('settingsModal.developer.showDevFrameDescription'),
                                                  checked: app.settings.showDevFrame,
                                                  onChange: (checked: boolean) => onUpdateDeveloperSetting('showDevFrame', checked),
                                              },
                                          ]
                                        : []),
                                ],
                            },
                            {
                                id: 'window',
                                title: t('contextMenu.windowSettings.title'),
                                items: [
                                    {
                                        id: 'save-window-dimensions',
                                        kind: 'toggle',
                                        label: t('contextMenu.windowSettings.saveWindowDimensions'),
                                        checked: app.settings.saveWindowDimensionsOnRestart,
                                        onChange: checked => actions.toggleSetting('saveWindowDimensionsOnRestart', checked),
                                    },
                                    {
                                        id: 'save-window-position',
                                        kind: 'toggle',
                                        label: t('contextMenu.windowSettings.saveWindowPosition'),
                                        checked: app.settings.saveWindowPositionOnRestart,
                                        onChange: checked => actions.toggleSetting('saveWindowPositionOnRestart', checked),
                                    },
                                ],
                            },
                        ],
                    },
                },
                {
                    id: 'startup',
                    icon: MdLaunch,
                    label: t('settingsModal.sections.startup'),
                    title: t('settingsModal.sections.startup'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'startup',
                                title: t('settingsModal.autoLaunch'),
                                items: [
                                    {
                                        id: 'auto-start',
                                        kind: 'toggle',
                                        label: t('contextMenu.appSettings.autoStartApp'),
                                        checked: app.settings.autoStartApp,
                                        onChange: checked => actions.toggleSetting('autoStart', checked),
                                    },
                                    ...(actions.isWindows
                                        ? [
                                              {
                                                  id: 'start-with-music',
                                                  kind: 'toggle' as const,
                                                  label: t('settingsModal.musicStartup.label'),
                                                  description: t('settingsModal.musicStartup.description'),
                                                  checked: app.settings.startWithMusic,
                                                  disabled: actions.musicStartupSaving,
                                                  onChange: (checked: boolean) => void actions.setStartWithMusic(checked),
                                              },
                                          ]
                                        : []),
                                ],
                            },
                            {
                                id: 'tray',
                                title: t('contextMenu.traySettings.title'),
                                items: [
                                    {
                                        id: 'auto-tray',
                                        kind: 'toggle',
                                        label: t('contextMenu.traySettings.autoTray'),
                                        checked: app.settings.autoStartInTray,
                                        onChange: checked => actions.toggleSetting('autoTray', checked),
                                    },
                                    {
                                        id: 'open-window-on-manual-launch',
                                        kind: 'toggle',
                                        label: t('contextMenu.traySettings.openWindowOnManualLaunch'),
                                        description: t('contextMenu.traySettings.openWindowOnManualLaunchDescription'),
                                        checked: app.settings.openWindowOnManualLaunch,
                                        disabled: !app.settings.autoStartInTray,
                                        onChange: checked => actions.toggleSetting('openWindowOnManualLaunch', checked),
                                    },
                                    {
                                        id: 'close-to-tray',
                                        kind: 'toggle',
                                        label: t('contextMenu.traySettings.hideOnClose'),
                                        checked: app.settings.closeAppInTray,
                                        onChange: checked => actions.toggleSetting('closeAppInTray', checked),
                                    },
                                ],
                            },
                        ],
                    },
                },
            ],
        },
        {
            id: 'account',
            label: t('settingsModal.sections.account'),
            sections: [
                ...(accountSettings
                    ? [
                          {
                              id: 'profile',
                              icon: MdAccountCircle,
                              label: t('settingsModal.sections.profile'),
                              title: t('settingsModal.sections.profile'),
                              searchLabel: [
                                  t('profile.settings.username'),
                                  t('profile.settings.nickname'),
                                  t('profile.settings.changeAvatar'),
                                  t('profile.settings.changeBanner'),
                              ].join(' '),
                              content: { kind: 'custom', node: accountSettings.profile },
                          } satisfies SettingsSectionSchema,
                          {
                              id: 'privacy',
                              icon: MdLockOutline,
                              label: t('settingsModal.sections.privacy'),
                              title: t('settingsModal.sections.privacy'),
                              searchLabel: [
                                  t('settingsModal.privacy.closed'),
                                  t('settingsModal.privacy.visibility'),
                                  t('settingsModal.privacy.interactions'),
                                  ...[...privacyFields, ...interactionFields].map(field => t(`settingsModal.privacy.fields.${field}`)),
                              ].join(' '),
                              content: { kind: 'custom', node: accountSettings.privacy },
                          } satisfies SettingsSectionSchema,
                          {
                              id: 'connections',
                              icon: MdShare,
                              label: t('settingsModal.sections.connections'),
                              title: t('settingsModal.sections.connections'),
                              searchLabel: [
                                  t('settingsModal.email.title'),
                                  t('settingsModal.connections.yandex'),
                                  'Yandex Discord Google GitHub email',
                              ].join(' '),
                              content: { kind: 'custom', node: accountSettings.connections },
                          } satisfies SettingsSectionSchema,
                          {
                              id: 'sessions',
                              icon: MdDevices,
                              label: t('settingsModal.sections.sessions'),
                              title: t('settingsModal.sections.sessions'),
                              searchLabel: [
                                  t('settingsModal.sessions.description'),
                                  t('settingsModal.sessions.closeAll'),
                                  t('settingsModal.sessions.closeCurrent'),
                                  'IP',
                              ].join(' '),
                              content: { kind: 'custom', node: accountSettings.sessions },
                          } satisfies SettingsSectionSchema,
                      ]
                    : []),
                {
                    id: 'account',
                    icon: MdCloudQueue,
                    label: t('settingsModal.sections.subscriptionAndCloud'),
                    title: t('settingsModal.sections.subscriptionAndCloud'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'subscription',
                                title: t('settingsModal.subscription'),
                                items: [
                                    actions.subscriptionPageEnabled
                                        ? {
                                              id: 'open-subscription',
                                              kind: 'action',
                                              label: t('header.subscription.open'),
                                              onClick: actions.openSubscriptionPage,
                                          }
                                        : {
                                              id: 'open-boosty',
                                              kind: 'action',
                                              label: t('contextMenu.boostyUrl'),
                                              onClick: actions.openBoostyUrl,
                                          },
                                ],
                            },
                            {
                                id: 'cloud-settings',
                                title: t('settingsModal.cloud.title'),
                                items: [
                                    {
                                        id: 'cloud-settings-enabled',
                                        kind: 'toggle',
                                        label: t('settingsModal.cloud.enabled'),
                                        description: actions.cloudSettings.pendingDelete
                                            ? t('settingsModal.cloud.pendingDelete')
                                            : actions.cloudSettings.addonRestoreFailed
                                              ? t('settingsModal.cloud.restoreError')
                                              : actions.cloudSettings.error
                                                ? t('settingsModal.cloud.error')
                                                : actions.cloudSettings.addonRestoreUnavailable
                                                  ? t('settingsModal.cloud.restoreUnavailable')
                                                  : t('settingsModal.cloud.description'),
                                        checked: actions.cloudSettings.enabled,
                                        disabled:
                                            !actions.cloudSettings.available || actions.cloudSettings.busy || actions.cloudSettings.pendingDelete,
                                        onChange: checked => void actions.cloudSettings.setEnabled(checked),
                                    },
                                ],
                            },
                        ],
                    },
                },
            ],
        },
        {
            id: 'components',
            label: t('settingsModal.components'),
            sections: [
                {
                    id: 'integrations',
                    icon: MdMusicNote,
                    label: t('contextMenu.mod.title'),
                    title: t('contextMenu.mod.title'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'mod',
                                title: t('contextMenu.mod.title'),
                                meta: isModInstalled
                                    ? `${app.mod.name || t('contextMenu.mod.defaultName')} v${app.mod.version}`
                                    : t('contextMenu.mod.notInstalled'),
                                items: [
                                    {
                                        id: 'open-mod-changelog',
                                        kind: 'action',
                                        label: t('settingsModal.actions.changelog'),
                                        disabled: !isModInstalled,
                                        onClick: actions.openModChangelog,
                                    },
                                    {
                                        id: 'show-mod-changelog',
                                        kind: 'toggle',
                                        label: t('contextMenu.mod.showChangelog'),
                                        checked: app.settings.showModModalAfterInstall,
                                        onChange: checked => actions.toggleSetting('showModModalAfterInstall', checked),
                                    },
                                ],
                            },
                            {
                                id: 'mod-version',
                                kind: 'dropdown',
                                title: t('contextMenu.mod.version'),
                                searchLabel: t('contextMenu.mod.testVersions'),
                                items: [
                                    {
                                        id: 'mod-source-stable',
                                        label: t('contextMenu.mod.stable'),
                                        description: t('contextMenu.mod.stableDescription'),
                                        selected: selectedModSource.type === 'stable',
                                        disabled: actions.modSourceLoading,
                                        onSelect: () => void actions.setModSource({ type: 'stable', branch: '' }),
                                    },
                                    ...branchSourceItems,
                                ],
                            },
                            {
                                id: 'mod-maintenance',
                                title: t('settingsModal.maintenance'),
                                items: [
                                    {
                                        id: 'clear-mod-cache',
                                        kind: 'action',
                                        label: t('contextMenu.mod.clearCache'),
                                        onClick: actions.clearModCache,
                                    },
                                    ...(actions.isLinux
                                        ? [
                                              {
                                                  id: 'reset-asar-path',
                                                  kind: 'action' as const,
                                                  label: t('contextMenu.mod.resetAsarPath'),
                                                  disabled: !actions.canResetAsarPath,
                                                  onClick: actions.resetAsarPath,
                                              },
                                          ]
                                        : []),
                                    {
                                        id: 'remove-mod',
                                        kind: 'action',
                                        destructive: true,
                                        label: t('contextMenu.mod.remove'),
                                        disabled: !isModInstalled,
                                        onClick: actions.deleteMod,
                                    },
                                ],
                            },
                        ],
                    },
                },
                {
                    id: 'addons',
                    icon: MdExtension,
                    label: t('settingsModal.sections.addons'),
                    title: t('settingsModal.sections.addons'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'addons',
                                title: t('settingsModal.addonManagement'),
                                items: [
                                    {
                                        id: 'auto-update-store-addons',
                                        kind: 'toggle',
                                        label: t('contextMenu.appSettings.autoUpdateStoreAddons'),
                                        checked: app.settings.autoUpdateStoreAddons,
                                        onChange: checked => actions.toggleSetting('autoUpdateStoreAddons', checked),
                                    },
                                    {
                                        id: 'delete-pext-after-import',
                                        kind: 'toggle',
                                        label: t('contextMenu.appSettings.deletePextAfterImport'),
                                        checked: app.settings.deletePextAfterImport,
                                        onChange: checked => actions.toggleSetting('deletePextAfterImport', checked),
                                    },
                                    {
                                        id: 'installed-addons',
                                        kind: 'action',
                                        label: t('settingsModal.actions.installedAddons'),
                                        disabled: actions.isAutonomousMode,
                                        onClick: () => onNavigate('/extensions'),
                                    },
                                ],
                            },
                        ],
                    },
                },
                {
                    id: 'obs',
                    icon: MdVideocam,
                    label: t('contextMenu.obsWidget.title'),
                    title: t('contextMenu.obsWidget.title'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'obs-widget',
                                title: t('contextMenu.obsWidget.title'),
                                meta: widgetIncomplete
                                    ? t('obsWidget.incomplete')
                                    : t(
                                          widgetBusy
                                              ? 'common.loading'
                                              : widgetInstalled
                                                ? 'settingsModal.status.installed'
                                                : 'settingsModal.status.notInstalled',
                                      ),
                                items: [
                                    {
                                        id: 'download-obs-widget',
                                        kind: 'action',
                                        label: widgetIncomplete
                                            ? t('obsWidget.repair')
                                            : t('contextMenu.obsWidget.download', {
                                                  status: t(
                                                      widgetBusy
                                                          ? 'common.loading'
                                                          : widgetInstalled
                                                            ? 'contextMenu.status.installed'
                                                            : 'contextMenu.status.notInstalled',
                                                  ),
                                              }),
                                        disabled: widgetBusy || widgetInstalled,
                                        onClick: actions.downloadObsWidget,
                                    },
                                    {
                                        id: 'open-obs-widget-directory',
                                        kind: 'action',
                                        label: t('contextMenu.obsWidget.openFolder'),
                                        disabled: !widgetInstalled,
                                        onClick: actions.openObsWidgetDirectory,
                                    },
                                    {
                                        id: 'copy-obs-widget-path',
                                        kind: 'action',
                                        label: t('contextMenu.obsWidget.copyPath'),
                                        disabled: !widgetInstalled,
                                        onClick: () => void actions.copyWidgetPath(),
                                    },
                                    {
                                        id: 'remove-obs-widget',
                                        kind: 'action',
                                        destructive: true,
                                        label: t('contextMenu.obsWidget.remove'),
                                        disabled: !widgetInstalled,
                                        onClick: actions.removeObsWidget,
                                    },
                                ],
                            },
                        ],
                    },
                },
            ],
        },
        {
            id: 'system',
            label: t('contextMenu.misc.title'),
            sections: [
                {
                    id: 'updates',
                    icon: MdSystemUpdateAlt,
                    label: t('contextMenu.updates.title'),
                    title: t('contextMenu.updates.title'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'update-source',
                                title: t('settingsModal.updateSource'),
                                kind: 'segmented',
                                items: [
                                    {
                                        id: 'update-source-backend',
                                        label: t('contextMenu.updates.backend'),
                                        selected: backendSelected,
                                        disabled: actions.isAutonomousMode || actions.updateSourceSwitchBlocked,
                                        onSelect: () => void actions.setReleaseSource('backend'),
                                    },
                                    {
                                        id: 'update-source-github',
                                        label: t('contextMenu.updates.github'),
                                        selected: githubSelected,
                                        disabled: actions.isAutonomousMode || actions.updateSourceSwitchBlocked,
                                        onSelect: () => void actions.setReleaseSource('github'),
                                    },
                                ],
                            },
                            {
                                id: 'update-channel',
                                kind: 'dropdown',
                                title: t('contextMenu.updates.channel'),
                                meta: clientChannel.pending === 'saving' ? t('header.updateChannel.saving') : undefined,
                                hint: clientChannel.busy
                                    ? t('header.updateChannel.busy')
                                    : clientChannel.downloaded
                                      ? t('header.updateChannel.downloadedHint')
                                      : undefined,
                                items: channelItems,
                            },
                            {
                                id: 'update-actions',
                                title: t('settingsModal.actions.title'),
                                items: [
                                    {
                                        id: 'check-app-updates',
                                        kind: 'action',
                                        label: t('contextMenu.updates.checkAppUpdates'),
                                        disabled: clientChannel.pending === 'saving',
                                        onClick: actions.checkAppUpdates,
                                    },
                                    {
                                        id: 'check-mod-updates',
                                        kind: 'action',
                                        label: t('contextMenu.updates.checkModUpdates'),
                                        onClick: actions.checkModUpdates,
                                    },
                                ],
                            },
                        ],
                    },
                },
                {
                    id: 'system',
                    icon: MdInfoOutline,
                    label: t('settingsModal.sections.about'),
                    title: t('settingsModal.sections.about'),
                    content: {
                        kind: 'groups',
                        groups: [
                            {
                                id: 'application-info',
                                title: t('settingsModal.application'),
                                meta: `v${app.info.version} · #${app.info.branch}`,
                                items: [
                                    {
                                        id: 'open-app-changelog',
                                        kind: 'action',
                                        label: t('settingsModal.actions.changelog'),
                                        onClick: actions.openAppChangelog,
                                    },
                                    {
                                        id: 'collect-logs',
                                        kind: 'action',
                                        label: t('contextMenu.misc.collectLogs'),
                                        onClick: actions.collectLogs,
                                    },
                                    {
                                        id: 'open-app-directory',
                                        kind: 'action',
                                        label: t('contextMenu.appDirectory'),
                                        onClick: actions.openAppDirectory,
                                    },
                                ],
                            },
                        ],
                    },
                },
            ],
        },
    ]

    if (hasDeveloperSection) {
        categories.push({
            id: 'developer',
            label: t('settingsModal.developer.category'),
            sections: [
                {
                    id: 'developer',
                    icon: MdCode,
                    label: t('settingsModal.developer.settingsTab'),
                    title: t('settingsModal.developer.title'),
                    content: {
                        kind: 'groups',
                        groups: isLocalDev
                            ? [
                                  {
                                      id: 'developer-runtime',
                                      title: t('settingsModal.developer.runtimeTitle'),
                                      items: [
                                          {
                                              id: 'developer-websocket',
                                              kind: 'toggle',
                                              label: t('contextMenu.misc.websocketStatus'),
                                              description: t('settingsModal.developer.websocketDescription'),
                                              checked: app.settings.devSocket,
                                              onChange: checked => onUpdateDeveloperSetting('devSocket', checked),
                                          },
                                      ],
                                  },
                              ]
                            : [],
                    },
                },
                ...(canOverrideExperiments
                    ? [
                          {
                              id: 'experiments' as const,
                              icon: MdScience,
                              label: t('header.devOverrides.title'),
                              title: t('header.devOverrides.title'),
                              content: {
                                  kind: 'custom' as const,
                                  node: <ExperimentOverridesPanel />,
                              },
                          },
                      ]
                    : []),
                {
                    id: 'metrics',
                    icon: MdInsights,
                    label: t('dev.sections.metrics'),
                    title: t('dev.sections.metrics'),
                    content: {
                        kind: 'custom',
                        node: <DeveloperToolsPanel section="metrics" onNavigate={onNavigate} />,
                    },
                },
                {
                    id: 'components',
                    icon: MdWidgets,
                    label: t('settingsModal.developer.componentsTitle'),
                    title: t('settingsModal.developer.componentsTitle'),
                    content: {
                        kind: 'custom',
                        node: <DeveloperToolsPanel section="components" onNavigate={onNavigate} />,
                    },
                },
                {
                    id: 'navigation',
                    icon: MdLink,
                    label: t('dev.sections.navigation'),
                    title: t('dev.sections.navigation'),
                    content: {
                        kind: 'custom',
                        node: <DeveloperToolsPanel section="navigation" onNavigate={onNavigate} />,
                    },
                },
            ],
        })
    }

    return categories
}
