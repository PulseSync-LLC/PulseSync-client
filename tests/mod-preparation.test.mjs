// node --experimental-test-module-mocks --import tsx --test tests/mod-preparation.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { promises as fs } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { after, mock, test } from 'node:test'

const ipcMain = Object.assign(new EventEmitter(), { handle() {} })
const cache = await fs.mkdtemp(join(tmpdir(), 'pulsesync-prepare-'))
after(() => fs.rm(cache, { force: true, recursive: true }))
const hash = data => createHash('sha256').update(data).digest('hex')
const state = new Map([['app.version', 'fixture']])
const requests = []
const music = join(cache, 'resources')
const get = mock.fn(assert.fail)
const closeMusic = mock.fn(assert.fail)
const catalog = mock.fn(async () => [
    { source: 'backend', modVersion: '1', downloadUrl: 'https://example.invalid/app.asar', checksum_v2: hash('app.asar') },
])
const log = {
    info(message, data) {
        if (message === 'Accepted PREPARE_MOD_UPDATE') requests.push(data)
    },
    warn() {},
    error() {},
}

registerHooks({ resolve: (specifier, context, next) => next(specifier === 'original-fs' ? 'node:fs' : specifier, context) })
mock.module('electron', { exports: { ipcMain } })
mock.module('axios', { exports: { default: { get } } })
mock.module('../src/common/desktopRuntime/version.ts', { exports: { DESKTOP_CORE_VERSION: 'fixture' } })
mock.module('../src/main/shared/logger.ts', { exports: { default: { modManager: log } } })
mock.module('../src/main/shared/i18n.ts', { exports: { t: key => key } })
mock.module('../src/main/shared/handlers/handleErrorsElectron.ts', { exports: { HandleErrorsElectron: { handleError() {} } } })
mock.module('../src/main/core/state.ts', { exports: { getState: () => state } })
mock.module('../src/main/core/constants/paths.ts', { exports: { CACHE_DIR: cache, TEMP_DIR: cache } })
mock.module('../src/main/core/nativeModules/pulsesyncNative.ts', {
    exports: { requirePulseSyncNative: () => ({ validateAsarUnpacked: assert.fail }) },
})
mock.module('../src/main/core/nativeModules/index.ts', {
    exports: {
        nativeFileExists: () => false,
        nativeDeleteFile: assert.fail,
        nativeRenameFile: assert.fail,
        nativePatchWindowsIntegrity: assert.fail,
    },
})
mock.module('../src/main/core/utils/appUtils/index.ts', {
    exports: {
        isLinux: () => false,
        isWindows: () => true,
        isMac: () => false,
        AsarPatcher: null,
        resolveModAsarPath: () => join(music, 'app.asar'),
        closeYandexMusic: assert.fail,
        copyFile: fs.copyFile,
        downloadYandexMusic: assert.fail,
        getInstalledYmMetadata: async () => ({ version: '1' }),
        getPathToYandexMusic: async () => music,
        getYandexMusicProcesses: closeMusic,
        isYandexMusicRunning: assert.fail,
        launchYandexMusic: assert.fail,
        updateIntegrityHashInExe: assert.fail,
    },
})
mock.module('../src/main/core/updater/idleUpdate.ts', {
    exports: {
        canInstallIdleUpdate: assert.fail,
        isUserIdle: assert.fail,
        closeMusicForIdleModUpdate: assert.fail,
    },
})
mock.module('../src/main/core/mod/integrityExperiment.ts', { exports: { isModIntegrityBypassed: assert.fail } })
mock.module('../src/main/core/mod/network/releaseCatalog.ts', {
    exports: {
        getModReleasesForSource: catalog,
        getGithubModRelease: async () => null,
        fetchGithubBranchBuilds: assert.fail,
    },
})
mock.module('../src/main/core/mod/network/artifactWorkerClient.ts', {
    exports: {
        hashArtifactInWorker: async ({ filePath }) => ({ checksum: hash(await fs.readFile(filePath)) }),
        installUnpackedArtifactInWorker: assert.fail,
        validateUnpackedArtifactInWorker: assert.fail,
        prepareAsarArtifactInWorker: async ({ archivePath, outputPath }) => {
            await fs.copyFile(archivePath, outputPath)
            return { preparedChecksum: hash(await fs.readFile(outputPath)), warnings: [] }
        },
        ArtifactWorkerError: Error,
    },
})

const { markUiReady, markUiNotReady } = await import('../src/main/core/uiReady.ts')
const { modManager } = await import('../src/main/core/mod/modManager.ts')
const { default: MainEvents } = await import('../src/common/types/mainEvents.ts')
await fs.writeFile(join(cache, hash('app.asar') + '.asar'), 'app.asar')

for (const ready of [true, false]) {
    test('a preparation request ' + (ready ? 'after' : 'before') + ' UI_READY runs once', { timeout: 5000 }, async t => {
        markUiNotReady()
        ipcMain.removeAllListeners()
        catalog.mock.resetCalls()
        requests.length = 0
        const events = new EventEmitter()
        const started = t.mock.fn()
        events.on('MOD_UPDATE_DOWNLOAD_STARTED', started)
        const completed = once(events, 'MOD_UPDATE_READY')
        modManager({ webContents: { send: (...args) => events.emit(...args) }, setProgressBar() {} })
        if (ready) markUiReady()
        ipcMain.emit(MainEvents.PREPARE_MOD_UPDATE, {}, { version: '1' })
        ipcMain.emit(MainEvents.PREPARE_MOD_UPDATE, {}, { version: '1' })
        assert.equal(catalog.mock.callCount(), ready ? 1 : 0)
        if (!ready) markUiReady()
        const [{ release }] = await completed
        assert.equal(release.version, '1')
        assert.equal(catalog.mock.callCount(), 1)
        assert.equal(requests.length, 1)
        assert.equal(requests[0].sinceUiReadyMs !== null, ready)
        assert.equal(started.mock.callCount(), 1)
    })
}

test('manual installation leaves the current pair intact when either download fails', { timeout: 5000 }, async () => {
    const asar = join(music, 'app.asar')
    const unpacked = asar + '.unpacked'
    const backup = join(music, 'app.backup.asar')
    await fs.mkdir(unpacked, { recursive: true })
    await fs.writeFile(asar, 'installed')
    await fs.writeFile(backup, 'original')
    await fs.writeFile(join(unpacked, 'file.bin'), 'installed')
    const release = {
        source: 'backend',
        modVersion: '2',
        downloadUrl: 'https://example.invalid/app.asar',
        checksum_v2: hash('release'),
        downloadUnpackedUrl: 'https://example.invalid/unpacked.zip',
        unpackedChecksum: hash('unpacked'),
    }
    catalog.mock.mockImplementation(async () => [release])
    ipcMain.removeAllListeners()
    const events = new EventEmitter()
    modManager({ webContents: { send: (...args) => events.emit(...args) }, setProgressBar() {} })
    for (const stage of ['asar', 'unpacked', 'corrupt']) {
        await fs.rm(join(cache, release.checksum_v2 + '.asar'), { force: true })
        get.mock.mockImplementation(async url => {
            const first = url === release.downloadUrl
            if (stage === 'asar' || (!first && stage === 'unpacked')) throw new Error('Connection lost')
            return { headers: {}, data: Readable.from([Buffer.from(first ? 'release' : 'corrupt')]) }
        })
        const failed = once(events, 'DOWNLOAD_FAILURE')
        ipcMain.emit(MainEvents.INSTALL_MOD, {}, { version: '2' })
        const [result] = await failed
        assert.equal(result.type, stage === 'asar' ? 'download_error' : 'download_unpacked_error')
        assert.equal(await fs.readFile(asar, 'utf8'), 'installed')
        assert.equal(await fs.readFile(backup, 'utf8'), 'original')
        assert.equal(await fs.readFile(join(unpacked, 'file.bin'), 'utf8'), 'installed')
        assert.equal(state.has('app.modInstallation'), false)
    }
    assert.equal(closeMusic.mock.callCount(), 0)
})
