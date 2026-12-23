// node --experimental-test-module-mocks --import tsx --test tests/desktop-update.test.mjs
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock, test } from 'node:test'
import { setImmediate } from 'node:timers/promises'

const app = Object.assign(new EventEmitter(), { isPackaged: true })
let idle = true
let playing = false
let writing = false
const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleTime: () => (idle ? 301 : 0) })
const socket = {
    connected: true,
    timeout() {
        return this
    },
    emitWithAck: async () => ({ pid: 42, safe: !playing }),
}
const logger = { info() {}, warn() {}, error() {} }
const source = buildNumber => ({ manifest: { buildNumber }, url: 'https://example.invalid/' + buildNumber })
const nextSource = source('2')

mock.module('electron', { exports: { app, powerMonitor } })
mock.module('../src/common/desktopRuntime/version.ts', { exports: { DESKTOP_CORE_VERSION: '1' } })
mock.module('../src/main/shared/logger.ts', { exports: { default: { main: logger, updater: logger } } })
mock.module('../src/main/shared/bootstrapper/paths.ts', { exports: { getBootstrapperRuntimePaths: () => ({ launcher: 'fixture' }) } })
mock.module('../src/main/shared/updater/bootstrapperUpdateService.ts', { exports: { discardPreparedUpdate: assert.fail } })
mock.module('../src/main/shared/updater/desktopManifestSource.ts', { exports: { getDesktopUpdateManifestRequest: () => ({}) } })
mock.module('../src/main/shared/updater/updateSource.ts', { exports: { getUpdateSource: () => 'backend' } })
mock.module('../src/main/core/createWindow.ts', { exports: { mainWindow: null } })
mock.module('../src/main/core/httpServer/index.ts', { exports: { getMusicSocketForIdleUpdate: () => socket } })
mock.module('../src/main/core/utils/appUtils/index.ts', {
    exports: { getYandexMusicProcesses: async () => [{ pid: 42 }], getYandexMusicAppDataPath: assert.fail },
})
mock.module('../src/main/core/mod/integrity.ts', {
    exports: {
        isInstalledModMutationInProgress: () => writing,
        beginInstalledModMutation: () => {
            assert.equal(writing, false)
            writing = true
            return () => {
                writing = false
            }
        },
    },
})
mock.module('../src/main/core/rendererSource.ts', { exports: { resolveMainRendererSource: async () => nextSource } })
mock.module('../src/main/core/rendererMemory.ts', { exports: { isRendererSuspended: () => false } })
const renderer = await import('../src/main/core/rendererUpdate.ts')
const { startIdleUpdateMonitor } = await import('../src/main/core/updater/idleUpdate.ts')
const { configureUpdaterBootstrapRuntime, getUpdater } = await import('../src/main/core/updater/updater.ts')

test('resume shares the idle monitor and rechecks playback and writes after the launch queue flush', async t => {
    let beforeApply = () => {}
    let handoffs = 0
    configureUpdaterBootstrapRuntime({
        runUpdate: async () => ({ state: 'prepared', transaction: { id: 'test' }, decision: { targetVersion: '2' }, source: {} }),
        handoffPreparedUpdate: async canApply => {
            beforeApply()
            if (!(await canApply())) return 'deferred'
            assert.equal(writing, true)
            handoffs++
            return true
        },
    })
    const updater = getUpdater()
    assert.equal(await updater.check(), 'DOWNLOADED')
    startIdleUpdateMonitor(() => updater.install(true))
    t.after(() => app.emit('will-quit'))
    const resume = async () => {
        powerMonitor.emit('resume')
        powerMonitor.emit('resume')
        await setImmediate()
    }
    idle = false
    await resume()
    idle = true
    playing = true
    await resume()
    playing = false
    beforeApply = () => {
        writing = true
    }
    await resume()
    await resume()
    writing = false
    beforeApply = () => {
        playing = true
    }
    await resume()
    assert.equal(handoffs, 0)
    assert.equal(updater.getStatus(), 'DOWNLOADED')
    beforeApply = () => {}
    playing = false
    await resume()
    assert.equal(handoffs, 1)
    assert.equal(writing, false)
})

test('UI_READY during activation cannot re-offer a build, and fallback allows a retry', async t => {
    const events = []
    let current = source('1')
    let fail = true
    renderer.startRendererUpdateMonitor({
        getActiveSource: () => current,
        window: { isDestroyed: () => false, isFocused: () => true, flashFrame() {}, webContents: { send: (...args) => events.push(args) } },
        activate: async next => {
            renderer.publishRendererUpdateStatus()
            if (fail) throw new Error('Renderer startup failed')
            current = next
            return true
        },
    })
    t.after(renderer.stopRendererUpdateMonitor)
    const available = ['UPDATE_AVAILABLE', { kind: 'renderer', version: '2' }]
    assert.equal(await renderer.checkRendererUpdate(), true)
    assert.deepEqual(events.splice(0), [available])
    assert.equal(await renderer.installRendererUpdate(), false)
    assert.deepEqual(events.splice(0), [available])
    fail = false
    assert.equal(await renderer.installRendererUpdate(), true)
    renderer.publishRendererUpdateStatus()
    assert.equal(await renderer.checkRendererUpdate(), false)
    assert.deepEqual(events, [['CHECK_UPDATE', { kind: 'renderer', updateAvailable: false }]])
})
