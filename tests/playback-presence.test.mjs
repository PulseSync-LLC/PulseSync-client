// node --experimental-test-module-mocks --import tsx --test tests/playback-presence.test.mjs
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { mock, test } from 'node:test'
import { zstdDecompressSync } from 'node:zlib'

const remote = new EventEmitter()
remote.connected = true
remote.connect = () => remote.emit('connect')
remote.disconnect = () => {}
registerHooks({ resolve: (specifier, context, next) => next(specifier === 'original-fs' ? 'node:fs' : specifier, context) })
mock.module('socket.io-client', { exports: { io: () => remote } })
mock.module('../src/common/appConfig.ts', { exports: { default: {}, branch: 'dev' } })
mock.module('../src/main/shared/logger.ts', { exports: { default: { main: { warn() {} } } } })
mock.module('../src/main/core/state.ts', { exports: { getState() {} } })
mock.module('../src/main/core/auth/session.ts', { exports: { currentAuthSessionId: () => 'session', getAuthToken: async () => 'token' } })
mock.module('../src/main/core/mod/network/userAgent.ts', { exports: { getPulseSyncUserAgent: () => 'test' } })
mock.module('../src/main/core/utils/addonRegistry.ts', { exports: { listAddonMetadata() {}, resolveAddonDirectory() {} } })
mock.module('../src/main/core/utils/backgroundAddonFiles.ts', { exports: { backgroundAddonWatchRevision() {} } })
mock.module('../src/main/core/utils/addonPaths.ts', {
    exports: { getAddonsRoot() {}, resolveExistingFileInsideBase() {}, resolveExistingPathInsideBase() {}, resolvePathInsideBase() {} },
})
mock.module('../src/main/core/auth/browserAuth.ts', { exports: { exchangeBrowserAuthCode() {}, processBrowserAuth() {} } })
mock.module('../src/main/core/mod/installModUpdateFrom.ts', { exports: { extractInstallModUpdateFromPayload() {}, installModUpdateFromAsar() {} } })
mock.module('../src/main/core/httpServer/playerSubscriptions.ts', { exports: { sendPlayerEvent() {} } })

const { realtime } = await import('../src/main/core/realtime.ts')
const { nextTrackUpdate } = await import('../src/common/player/trackUpdate.ts')
const { createTrackSources } = await import('../src/main/core/httpServer/trackSources.ts')
const { createHttpRequestHandler } = await import('../src/main/core/httpServer/httpRequestHandler.ts')
const { registerSocketClientEvents } = await import('../src/main/core/httpServer/events/registerSocketClientEvents.ts')

const playing = id => ({ track: { id, title: 'Same title' }, status: 'playing', isPlaying: true, progress: { position: 0 } })

test('only progress updates wait for one second', () => {
    const track = { id: 'song', title: 'Title', status: 'playing', progress: { position: 0 } }
    const first = nextTrackUpdate(track, true, undefined, 0)
    const progress = { ...track, progress: { position: 1 } }
    assert.equal(nextTrackUpdate(progress, true, first.sent, 999), undefined)
    assert.equal(nextTrackUpdate(progress, true, first.sent, 1000).payload, progress)
    assert.equal(nextTrackUpdate({ ...track, id: 'new' }, true, first.sent, 10).payload.id, 'new')
    for (const delay of [1, 1500]) {
        const pause = nextTrackUpdate({ ...track, status: 'paused' }, true, first.sent, delay)
        assert.deepEqual(pause.payload, { id: 'song', status: 'paused' })
        assert.equal(nextTrackUpdate(track, true, pause.sent, delay + 1).payload, track)
    }
    assert.deepEqual(nextTrackUpdate(track, false, first.sent, 2).payload, { id: '', status: 'refresh' })
    assert.equal(nextTrackUpdate(track, false), undefined)
})

function localServer() {
    const published = []
    const trackSources = createTrackSources(payload => {
        published.push(payload)
        realtime.updateTrack(payload)
    })
    const logger = { http: { log() {}, error() {} } }
    const handler = createHttpRequestHandler({ logger, allowedOrigins: [], getTrackData: trackSources.getTrackData })
    function getTrack() {
        let body
        handler(
            { method: 'GET', url: '/get_track', headers: {} },
            {
                setHeader() {},
                writeHead(code) {
                    assert.equal(code, 200)
                },
                end(data) {
                    body = JSON.parse(data)
                },
            },
        )
        return body
    }
    function connect(type = 'yaMusic', verified = type === 'yaMusic') {
        const socket = Object.assign(new EventEmitter(), {
            handshake: { query: { type, v: 'test' }, headers: {} },
            data: { modIntegrityVerified: verified },
            connected: true,
        })
        registerSocketClientEvents({ socket, logger, trackSources, allowedWebOrigins: [] })
        return socket
    }
    return { getTrack, connect, published }
}

test('music and web disconnections in both orders leave HTTP, local subscriptions and playback in sync', () => {
    for (const webFirst of [true, false]) {
        const { getTrack, connect, published } = localServer()
        const music = connect()
        const web = connect('web')
        const unverified = connect('yaMusic', false)
        music.emit('UPDATE_DATA', playing('song'))
        unverified.emit('UPDATE_DATA', playing('invalid'))
        unverified.emit('disconnect')
        if (webFirst) web.emit('disconnect')
        assert.deepEqual(getTrack(), playing('song'))
        assert.equal(realtime.playbackStatus, 'playing')
        music.data.modIntegrityVerified = false
        music.emit('disconnect')
        if (!webFirst) web.emit('disconnect')
        assert.equal(getTrack().status, 'paused')
        assert.equal(getTrack().title, '')
        assert.equal(realtime.playbackStatus, 'paused')
        assert.deepEqual(published, [playing('song'), { type: 'refresh' }])
    }
})

test('overlapping music sockets retain the latest connected snapshot and clear once on explicit refresh', () => {
    const { getTrack, connect, published } = localServer()
    const first = connect()
    const second = connect()
    first.emit('UPDATE_DATA', playing('A'))
    second.emit('UPDATE_DATA', playing('B'))
    first.emit('disconnect')
    assert.deepEqual(getTrack(), playing('B'))
    const third = connect()
    third.emit('UPDATE_DATA', playing('C'))
    third.emit('disconnect')
    assert.deepEqual(getTrack(), playing('B'))
    second.emit('UPDATE_DATA', { type: 'refresh' })
    second.emit('disconnect')
    assert.equal(getTrack().title, '')
    assert.deepEqual(published, [playing('A'), playing('B'), playing('C'), playing('B'), { type: 'refresh' }])
})

test('real compressed gateway frames reflect pause, reconnect and player exit', async t => {
    t.after(() => realtime.stop())
    const frames = []
    await realtime.start({ userId: 'user' })
    remote.on('gw', bytes => frames.push(JSON.parse(zstdDecompressSync(bytes))))
    realtime.setPreferences({ trackSendingEnabled: true, userId: 'user' })
    const { connect } = localServer()
    const music = connect()
    music.emit('UPDATE_DATA', playing('song'))
    remote.emit('connect')
    remote.emit('track_ready')
    music.emit('UPDATE_DATA', { ...playing('song'), isPlaying: false, status: 'paused' })
    music.emit('UPDATE_DATA', playing('song'))
    music.emit('disconnect')
    assert.ok(frames.every(frame => frame.e === 'send_track'))
    assert.deepEqual(
        frames.map(frame => frame.d.status),
        ['playing', 'playing', 'playing', 'paused', 'playing', 'refresh'],
    )
    assert.deepEqual(frames.at(-1).d, { id: '', status: 'refresh' })
})
