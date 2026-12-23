// node --experimental-test-module-mocks --import tsx --test tests/release-pipeline.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

import semver from 'semver'

import { verifyBootstrapperReuse } from '../scripts/desktop-release-manifest.js'
import { assetStatus, checkOwnership } from '../scripts/release-github.js'
import { assertBaseline, validateSource } from '../scripts/release-operation.js'
import { routeDev } from '../scripts/release-routing.mjs'
import { targetDists } from '../scripts/release-state.js'
import { prepareRendererManifest, rendererEntries, rendererForOrigin, requireRendererSupport } from '../scripts/renderer/manifest.js'
import { createRemoteRendererPublishPlan } from '../scripts/s3-upload.js'
import { checkRuntimeVersions } from '../scripts/verify-runtime-versions.mjs'

const source = 'a'.repeat(40)
const other = 'b'.repeat(40)
const head = 'c'.repeat(40)
const hash = '0'.repeat(64)
const backend = 'https://pulsesync.dev/app/dev'
const pages = 'https://static.pulsesync.dev/app/dev'
const ui = (buildNumber, api) => ({
    url: `${backend}/versions/${buildNumber}/index.html`,
    localizationUrl: `${backend}/versions/${buildNumber}/locales`,
    artifactSha256: hash,
    requiresDesktopApi: `^${api}`,
    buildNumber,
    sourceSha: source,
})

test('old and new clients retain compatible UI on both origins across the retention cutoff', () => {
    let catalog = ui('1', '2.7.0')
    for (let build = 2; build <= 9; build++) catalog = prepareRendererManifest(ui(String(build), '2.8.0'), catalog, ['2.7.0', '2.8.0'])
    assert.equal(catalog.buildNumber, '1')
    assert.deepEqual(
        catalog.versions.map(entry => entry.buildNumber),
        ['9', '8', '1'],
    )
    for (const origin of [backend, pages]) {
        const manifest = rendererForOrigin(catalog, origin)
        assert.ok(semver.satisfies('2.7.0', manifest.requiresDesktopApi))
        for (const [api, build] of [
            ['2.7.0', '1'],
            ['2.8.0', '9'],
        ]) {
            const match = rendererEntries(manifest).find(entry => semver.satisfies(api, entry.requiresDesktopApi))
            assert.equal(match.url, `${origin}/versions/${build}/index.html`)
            assert.equal(match.localizationUrl, `${origin}/versions/${build}/locales`)
        }
    }
    assert.throws(() => requireRendererSupport(catalog, ['2.6.0']))
    assert.throws(() => prepareRendererManifest(ui('9', '2.8.0'), catalog, ['2.8.0']))
    assert.throws(() => rendererForOrigin(catalog, pages.replace('dev/app/dev', 'dev/app/beta')))
})

test('Desktop selects the newest compatible UI from each source and enforces the origin after selection', async () => {
    let catalog = prepareRendererManifest(ui('2', '2.8.0'), ui('1', '2.7.0'), ['2.7.0', '2.8.0'])
    let mismatch = false
    mock.module('axios', {
        exports: {
            default: {
                isAxiosError: () => false,
                get: async url => {
                    const data = rendererForOrigin(catalog, url.startsWith(pages) ? pages : backend)
                    if (mismatch) data.versions[0].url = 'https://other.invalid/app/dev/versions/2/index.html'
                    return { data }
                },
            },
        },
    })
    mock.module('../src/common/appConfig.ts', { exports: { isDevmark: false } })
    mock.module('../src/common/desktopApi/contract.ts', { exports: { DESKTOP_API_VERSION: '2.8.0' } })
    mock.module('../src/main/shared/bootstrap/bootstrapSettings.ts', { exports: { readBootstrapSettings: () => ({}) } })
    mock.module('../src/main/shared/errorTracking.ts', { exports: { addMainBreadcrumb() {} } })
    mock.module('../src/main/shared/logger.ts', { exports: { default: { main: { info() {}, warn() {}, error() {} } } } })
    mock.module('../src/main/shared/updater/updateChannel.ts', { exports: { getEffectiveUpdateChannel: () => 'dev' } })
    mock.module('../src/main/shared/updater/updateSource.ts', { exports: { getUpdateSource: () => 'backend' } })
    mock.module('../src/main/shared/utils/isAppDev.ts', { exports: { default: false } })
    const { resolveMainRendererSource, resolveMainRendererSources } = await import('../src/main/core/rendererSource.ts')
    const selected = await Array.fromAsync(resolveMainRendererSources())
    assert.deepEqual(
        selected.map(item => item.url),
        [backend, pages].map(base => base + '/versions/2/index.html'),
    )
    mismatch = true
    await assert.rejects(resolveMainRendererSource(), /allowlisted/)
    mismatch = false
    catalog = prepareRendererManifest(ui('3', '3.0.0'), catalog, ['2.8.0', '3.0.0'])
    assert.equal((await resolveMainRendererSource()).manifest.buildNumber, '2')
    catalog = ui('1', '2.7.0')
    assert.equal((await resolveMainRendererSource()).manifest.buildNumber, '1')
})

test('S3 stages the new build while Pages keeps legacy assets, pinned versions and immutable bytes', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pulsesync-pages-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const input = path.join(root, 'input')
    const target = path.join(root, 'pages')
    const app = path.join(target, 'app', 'dev')
    const write = (filename, value) => {
        fs.mkdirSync(path.dirname(filename), { recursive: true })
        fs.writeFileSync(filename, value)
    }
    const manifest = prepareRendererManifest(ui('10', '2.8.0'), ui('1', '2.7.0'), ['2.7.0', '2.8.0'])
    write(path.join(input, 'desktop', 'manifest.json'), JSON.stringify(manifest))
    write(path.join(input, 'versions/10/index.html'), 'next')
    const plan = createRemoteRendererPublishPlan(input)
    assert.equal(plan.buildNumber, '10')
    assert.equal(plan.publicEntrypointPath, path.join(input, 'versions/10/index.html'))
    fs.mkdirSync(path.join(target, '.git'), { recursive: true })
    write(path.join(app, 'assets/icon.svg'), 'legacy')
    for (let i = 1; i < 10; i++) write(path.join(app, `versions/${i}/index.html`), 'old')
    const stage = () =>
        execFileSync(
            process.execPath,
            ['--import', 'tsx', 'scripts/renderer/stage-pages-repository.ts', '--source', input, '--target', target, '--channel', 'dev'],
            { stdio: 'pipe' },
        )
    stage()
    stage()
    assert.equal(fs.readFileSync(path.join(app, 'versions/1/index.html'), 'utf8'), 'old')
    assert.equal(fs.readFileSync(path.join(app, 'assets/icon.svg'), 'utf8'), 'legacy')
    assert.equal(fs.existsSync(path.join(app, 'versions/2')), false)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app, 'desktop/manifest.json'))), rendererForOrigin(manifest, pages))
    write(path.join(input, 'versions/10/index.html'), 'conflict')
    assert.throws(stage)
})

test('a later UI or documentation push includes a missed core on even one platform', () => {
    const state = {
        targets: Object.fromEntries(
            targetDists('all').map(dist => [
                dist,
                { sources: { host: source, bootstrapper: source, artifactWorker: source, pulsesyncNative: source, desktopCore: other } },
            ]),
        ),
        renderer: { sha: other },
    }
    state.targets['linux-x64'].sources.desktopCore = source
    const route = (renderer, history = state) =>
        routeDev(
            history,
            head,
            other,
            base => ({ desktopCore: base === source, renderer, host: false, bootstrapper: false, retention: false }),
            () => {},
        )
    assert.equal(route(true).desktop_core, true)
    assert.equal(route(false).desktop_core, true)
    state.targets['linux-x64'].sources.desktopCore = other
    assert.deepEqual(route(false), { desktop: false, desktop_core: false, renderer: false, bootstrapper: false, retention: false })
    assert.equal(route(false, null).desktop, true)
})

test('activation resumes after draft creation, one or all S3 writes and rejects conflicting manifests', () => {
    const plan = { run: '501', mode: 'new', tag: '3.1.1-dev.20', channel: 'dev', source }
    const marker = `<!-- pulsesync-release:501:${hash} -->`
    const draft = { tag_name: plan.tag, id: 123, body: marker, prerelease: true, target_commitish: source, draft: true }
    checkOwnership(plan, draft, marker)
    checkOwnership(plan, { ...draft, draft: false }, marker)
    assert.throws(() => checkOwnership(plan, { ...draft, body: 'other release' }, marker))
    assert.throws(() => checkOwnership(plan, { ...draft, target_commitish: other }, marker))
    const platforms = targetDists('all')
    for (const number of [0, 1, 3]) {
        platforms.forEach((dist, index) => {
            const before = { dist, metadataVersion: 500 }
            const after = { dist, metadataVersion: 501 }
            const digest = createHash('sha256').update(JSON.stringify(before)).digest('hex')
            assertBaseline(dist, index < number ? after : before, digest, after)
            assert.throws(() => assertBaseline(dist, { ...after, unexpected: true }, digest, after))
        })
    }
})

test('reuse-latest accepts only the captured release and exact GitHub manifest or its backup', () => {
    const plan = { mode: 'reuse-latest', tag: '3.1.1-beta', channel: 'beta', existingId: 1 }
    const release = { id: 1, draft: false, prerelease: false, tag_name: plan.tag }
    checkOwnership(plan, release, '')
    assert.throws(() => checkOwnership(plan, { ...release, id: 2 }, ''))
    assert.equal(assetStatus('manifest', 'old', 'new', 'old'), 'replace')
    assert.equal(assetStatus('manifest', undefined, 'new', 'old', 'old'), 'upload')
    assert.equal(assetStatus('manifest', 'new', 'new', 'old', 'old'), 'done')
    assert.throws(() => assetStatus('manifest', 'foreign', 'new', 'old'))
    assert.throws(() => assetStatus('manifest', undefined, 'new', 'old', 'foreign'))
    assert.throws(() => assetStatus('binary', 'foreign', 'new'))
})

test('every release target must match the pinned commit, run, channel and platform', () => {
    const op = { source, channel: 'dev', run: '123' }
    for (const dist of targetDists('all')) {
        const manifest = {
            desktopApi: '2.8.0',
            desktopVersion: '3.1.1-dev.1',
            sourceSha: source,
            metadataVersion: 123,
            channel: 'dev',
            targets: { [dist]: {} },
        }
        validateSource('manifest', manifest, op, dist)
        for (const patch of [{ sourceSha: other }, { metadataVersion: 456 }, { channel: 'beta' }, { targets: {} }]) {
            assert.throws(() => validateSource('manifest', { ...manifest, ...patch }, op, dist))
        }
    }
})

test('changed Rust inputs require a bump and reuse is bound to the exact source, channel, platform and binary', () => {
    const before = { host: '1.0.0', bootstrapper: '0.3.49' }
    const changedFiles = ['packages/bootstrapper/src/main.rs', 'src/main/core/startup.ts']
    assert.match(checkRuntimeVersions({ before, after: before, changedFiles }).errors[0], /Bootstrapper/)
    assert.deepEqual(checkRuntimeVersions({ before, after: { ...before, bootstrapper: '0.3.50' }, changedFiles }).errors, [])
    const dist = 'linux-x64'
    const proofs = { [dist]: { channel: 'dev', sourceSha: source, sha256: hash } }
    verifyBootstrapperReuse(proofs, source, 'dev', dist, hash)
    for (const args of [
        [other, 'dev', dist, hash],
        [source, 'beta', dist, hash],
        [source, 'dev', 'win32-x64', hash],
        [source, 'dev', dist, 'f'.repeat(64)],
    ]) {
        assert.throws(() => verifyBootstrapperReuse(proofs, ...args))
    }
})
