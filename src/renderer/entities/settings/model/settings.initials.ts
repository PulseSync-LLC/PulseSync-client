import type SettingsInterface from '@entities/settings/model/settings.interface'

const settingsInitials: SettingsInterface = {
    settings: {
        autoStartInTray: false,
        openWindowOnManualLaunch: false,
        saveWindowPositionOnRestart: true,
        saveWindowDimensionsOnRestart: true,
        autoStartMusic: false,
        autoStartApp: false,
        startWithMusic: false,
        hardwareAcceleration: true,
        deletePextAfterImport: false,
        autoUpdateStoreAddons: true,
        closeAppInTray: false,
        askSavePath: false,
        saveAsMp3: false,
        devSocket: false,
        showDevFrame: true,
        showModModalAfterInstall: true,
        language: 'ru',
        modSavePath: '',
        modSource: {
            type: 'stable',
            branch: '',
        },
    },
    info: {
        version: '',
        branch: '',
        devmark: false,
    },
    mod: {
        version: '',
        name: '',
        musicVersion: '',
        installed: false,
        integrityStatus: 'UNKNOWN',
        integrityBlocked: false,
        showModal: true,
        updated: false,
        changelog: [],
        sourceType: 'stable',
        branch: '',
        commit: '',
    },
    tokens: {
        token: '',
    },
}

export default settingsInitials
