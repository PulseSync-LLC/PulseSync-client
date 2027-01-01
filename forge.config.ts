import { fileURLToPath } from 'node:url'

import { FuseV1Options, FuseVersion } from '@electron/fuses'
import { FusesPlugin } from '@electron-forge/plugin-fuses'
import { VitePlugin } from '@electron-forge/plugin-vite'
import fs from 'fs'
import path from 'path'

import { componentContainerName, readRuntimeComponentMetadata } from './scripts/component-layout.js'
import { prepareGlitchTipSourceMaps } from './scripts/glitchtip-sourcemaps.js'
import { appCopyright, copyrightHolder } from './scripts/installer-config.js'
import { verifyDesktopCorePackage } from './scripts/verify-desktop-core-package.js'

import type { ForgeConfig } from '@electron-forge/shared-types'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const desktopCorePackage = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'packages', 'desktop-core', 'package.json'), 'utf8')) as {
    name: string
    private: boolean
    version: string
    main: string
}

async function packageDesktopCore(buildPath: string): Promise<void> {
    const desktopCore = readRuntimeComponentMetadata(__dirname).desktopCore
    const mainOutputDir = path.join(buildPath, '.vite', 'main')
    const coreFiles = [
        { source: 'desktopCore.cjs', target: 'index.cjs' },
        { source: 'mainWindowPreload.cjs', target: 'mainWindowPreload.cjs' },
        { source: 'addonWorker.cjs', target: 'addonWorker.cjs' },
    ]
    const resourcesPath = path.resolve(buildPath, '..')
    const packagedAppRoot = path.resolve(resourcesPath, '..')
    const modulesRoot = path.join(packagedAppRoot, 'modules')
    const coreModuleRoot = path.join(modulesRoot, componentContainerName(desktopCore))
    const coreModuleDir = path.join(coreModuleRoot, desktopCore.diskName)

    if (fs.existsSync(modulesRoot)) {
        for (const name of fs.readdirSync(modulesRoot)) {
            if (name === desktopCore.name || name.startsWith(`${desktopCore.name}-`) || name.startsWith(`${desktopCore.diskName}-`)) {
                fs.rmSync(path.join(modulesRoot, name), { force: true, recursive: true })
            }
        }
    }
    fs.mkdirSync(coreModuleDir, { recursive: true })

    for (const file of coreFiles) {
        const sourcePath = path.join(mainOutputDir, file.source)
        if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
            throw new Error(`Desktop core build output was not found: ${sourcePath}`)
        }
        fs.copyFileSync(sourcePath, path.join(coreModuleDir, file.target))
    }

    fs.writeFileSync(path.join(coreModuleDir, 'package.json'), `${JSON.stringify(desktopCorePackage, null, 4)}\n`, 'utf8')
    verifyDesktopCorePackage(coreModuleDir)

    for (const file of coreFiles) {
        fs.rmSync(path.join(mainOutputDir, file.source), { force: true })
    }
}

const forgeConfig: ForgeConfig = {
    packagerConfig: {
        icon: process.platform === 'linux' ? './icons/icon.png' : './icons/icon',
        name: 'PulseSync',
        executableName: process.platform === 'linux' ? 'pulsesync' : 'PulseSync',
        appCopyright: process.env.PULSESYNC_APP_COPYRIGHT || appCopyright,
        asar: true,
        win32metadata: {
            CompanyName: copyrightHolder,
        },
        appBundleId: 'pulsesync.app',
        extendInfo: 'Info.plist',
    },
    rebuildConfig: {
        ignoreModules: ['@parcel/watcher', 'bufferutil', 'utf-8-validate'],
    },
    plugins: [
        new VitePlugin({
            build: [
                {
                    entry: 'src/main/host/bootstrap.ts',
                    config: 'vite.main.config.ts',
                },
                {
                    entry: 'src/main/core/desktopCore.ts',
                    config: 'vite.main.config.ts',
                },
                {
                    entry: 'src/main/core/addons/addonWorker.ts',
                    config: 'vite.main.config.ts',
                },
                {
                    entry: 'src/preload/mainWindowPreload.ts',
                    config: 'vite.preload.config.ts',
                    target: 'preload',
                },
                {
                    entry: 'src/preload/bootstrapWindowPreload.ts',
                    config: 'vite.preload.config.ts',
                    target: 'preload',
                },
                {
                    entry: 'src/main/core/mod/network/artifactWorker.ts',
                    config: 'vite.worker.config.ts',
                },
            ],
            renderer: [
                {
                    name: 'preloader',
                    config: 'vite.renderer.config.ts',
                },
            ],
        }),
        new FusesPlugin({
            version: FuseVersion.V1,
            resetAdHocDarwinSignature: false,
            [FuseV1Options.RunAsNode]: true,
            [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
            [FuseV1Options.OnlyLoadAppFromAsar]: true,
            [FuseV1Options.EnableNodeCliInspectArguments]: false,
        }),
    ],
    hooks: {
        packageAfterPrune: async (_forgeConfig, buildPath) => {
            const packageJsonPath = path.resolve(buildPath, 'package.json')
            const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
            Object.keys(pkg).forEach(key => {
                switch (key) {
                    case 'name':
                    case 'version':
                    case 'main':
                    case 'author':
                    case 'devDependencies':
                    case 'homepage':
                    case 'buildInfo':
                        break
                    default:
                        delete pkg[key]
                }
            })
            fs.writeFileSync(packageJsonPath, JSON.stringify(pkg, null, '\t'))
        },
        packageAfterCopy: async (_forgeConfig, buildPath, electronVersion, platform, arch) => {
            prepareGlitchTipSourceMaps(buildPath, platform, arch)
            await packageDesktopCore(buildPath)
            fs.rmSync(path.join(buildPath, '.vite', 'worker'), { force: true, recursive: true })
            fs.rmSync(path.join(buildPath, '.vite', 'renderer', 'assets'), { force: true, recursive: true })
            const resourcesPath = path.resolve(buildPath, '..')
            if (platform === 'win32') {
                const werHelperPath = path.resolve(resourcesPath, '..', 'electron_wer.dll')
                if (fs.existsSync(werHelperPath)) {
                    fs.renameSync(werHelperPath, path.resolve(resourcesPath, '..', 'PulseSync_wer.dll'))
                }
            }
            const iconSource = path.resolve(__dirname, 'static', 'assets', 'icon')
            const iconDestination = path.join(resourcesPath, 'assets', 'icon')
            fs.mkdirSync(iconDestination, { recursive: true })
            fs.cpSync(iconSource, iconDestination, { recursive: true })
            const pextIconSource = path.resolve(__dirname, 'icons', 'pext')
            const pextIconDestination = path.join(resourcesPath, 'assets', 'pext')
            fs.mkdirSync(pextIconDestination, { recursive: true })
            fs.cpSync(pextIconSource, pextIconDestination, { recursive: true })
            console.log(`Built app ${platform}-${arch} with Electron ${electronVersion}`)
        },
    },
}

export default forgeConfig
