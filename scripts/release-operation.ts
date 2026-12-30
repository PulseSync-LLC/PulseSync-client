import 'dotenv/config'

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import semver from 'semver'

import { DESKTOP_API_VERSION } from '../src/common/desktopApi/version.js'
import { assertCurrentDevHead, type GithubPlan, macosSyncVersion, resolveExistingId, resolveMacosRelease, stageGithub } from './release-github.js'
import { restoreBundle, saveBundle, type StagedBundle } from './release-staging.js'
import {
    assertMacosPrimary,
    type ChannelState,
    confirmRelease,
    manifestName,
    readObject,
    required,
    sourceSha,
    stateKey,
    targetDists,
} from './release-state.js'
import { prepareRendererManifest, rendererForOrigin, type RendererManifest, requireRendererSupport } from './renderer/manifest.js'
import { publishDirectoryToS3, publishToS3 } from './s3-upload.js'

const root = 'prepared'
const desktop = path.join(root, 's3')
const github = path.join(root, 'github')
const renderer = path.join(root, 'renderer')
const pages = 'out/github-pages-repository'
const operationFile = path.join(root, 'operation.json')
const rendererFile = path.join(renderer, 'desktop/manifest.json')
const desktopPattern = /^desktop-update-(?:hybrid-)?(?:linux-x64|win32-x64|darwin-universal)\.json$/u

type Manifest = {
    metadataVersion: number
    desktopVersion: string
    desktopApi: string
    channel: string
    sourceSha: string
    targets: Record<string, { components: Record<string, { version: string }> }>
}
type Operation = {
    run: string
    source: string
    channel: string
    component: string
    targets: string[]
    version?: string
    github?: GithubPlan
    renderer?: { channel: string; previous: RendererManifest | null }
    baselines: Record<string, string>
    states: Record<string, { before: ChannelState | null; after: ChannelState }>
    hashes: Record<string, string>
    bundle?: StagedBundle
    syncHead?: string
}
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const fingerprint = (value: unknown) => sha256(JSON.stringify(value))
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T
const runScript = (file: string, ...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', file, ...args], { stdio: 'inherit' })

function listing(directory: string): string[] {
    return fs
        .readdirSync(directory, { recursive: true, encoding: 'utf8' })
        .map(name => path.join(directory, name))
        .filter(file => {
            const stat = fs.lstatSync(file)
            if (stat.isSymbolicLink()) throw new Error('Links are forbidden in release assets')
            return stat.isFile()
        })
        .sort()
}

async function inventory(): Promise<Record<string, string>> {
    const hashes: Record<string, string> = {}
    for (const file of listing(root)) {
        if (file === operationFile) continue
        const hash = createHash('sha256')
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
        hashes[file] = hash.digest('hex')
    }
    return hashes
}

export function assertBaseline(name: string, current: unknown, before: string, after: unknown): void {
    if (fingerprint(current) !== before && !isDeepStrictEqual(current, after)) throw new Error(`Unexpected publication state: ${name}`)
}

export function validateSource(name: string, manifest: Manifest, op: Pick<Operation, 'source' | 'channel' | 'run'>, dist: string): void {
    if (
        manifest.sourceSha !== op.source ||
        manifest.channel !== op.channel ||
        String(manifest.metadataVersion) !== op.run ||
        !semver.valid(manifest.desktopVersion) ||
        !semver.valid(manifest.desktopApi) ||
        !manifest.targets?.[dist] ||
        Object.keys(manifest.targets).length !== 1
    )
        throw new Error(`Manifest does not belong to this operation: ${name}`)
}

async function prepareDesktop(op: Operation, state: ChannelState, apis: string[]): Promise<void> {
    const expected = op.targets.map(manifestName)
    if (!op.component && op.targets.includes('darwin-universal')) expected.push('desktop-update-darwin-universal.json')
    const names = fs.readdirSync(desktop).filter(name => name.startsWith('desktop-update-'))
    if (!isDeepStrictEqual(names.sort(), expected.sort())) throw new Error('Unplanned or missing desktop manifests')
    const tag = process.env.TAG
    const ghManifests = tag ? listing(github).filter(file => desktopPattern.test(path.basename(file))) : []
    if (tag && !isDeepStrictEqual(ghManifests.map(file => path.basename(file)).sort(), expected)) throw new Error('GitHub platform mismatch')
    const version = process.env.BUILD_VERSION
    let desktopVersion = ''
    for (const name of names) {
        const dist = name.replace(/^desktop-update-(?:hybrid-)?/u, '').replace(/\.json$/u, '')
        const manifest = read<Manifest>(path.join(desktop, name))
        validateSource(name, manifest, op, dist)
        if (!op.component || op.component === 'desktopCore') {
            if (
                (version && manifest.desktopVersion !== version) ||
                (desktopVersion && desktopVersion !== manifest.desktopVersion) ||
                manifest.desktopApi !== DESKTOP_API_VERSION
            )
                throw new Error(`Desktop version/API mismatch: ${name}`)
            desktopVersion = manifest.desktopVersion
        }
        if (tag) {
            const ghManifest = read<Manifest>(ghManifests.find(file => path.basename(file) === name)!)
            validateSource(name, ghManifest, op, dist)
            if (ghManifest.desktopVersion !== manifest.desktopVersion || ghManifest.desktopApi !== manifest.desktopApi)
                throw new Error(`GitHub and S3 disagree: ${name}`)
        }
        const current = await readObject<Manifest>(`builds/app/${op.channel}/${name}`)
        if (current && (current.channel !== op.channel || current.metadataVersion >= manifest.metadataVersion))
            throw new Error(`Invalid or newer desktop baseline: ${name}`)
        op.baselines[name] = fingerprint(current)
        if (name !== manifestName(dist)) continue
        const baseline = read<Manifest | null>(path.join(desktop, `baseline-${dist}.json`))
        if (!isDeepStrictEqual(baseline, current)) throw new Error(`S3 changed during build: ${name}`)
        if (current) apis.push(current.desktopApi)
        apis.push(manifest.desktopApi)
        const sources = op.component
            ? { ...state.targets[dist]?.sources, [op.component]: op.source }
            : Object.fromEntries(['host', 'bootstrapper', ...Object.keys(manifest.targets[dist].components)].map(name => [name, op.source]))
        state.targets[dist] = { metadataVersion: manifest.metadataVersion, sources }
    }
    op.version = op.component ? required('COMPONENT_VERSION') : desktopVersion
    // Auxiliary components use integer versions (currently "1").
    if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/u.test(op.version) && !semver.valid(op.version)) throw new Error('Invalid artifact version')
    if (op.channel === 'beta' && (!tag || process.env.RELEASE_MODE !== 'append-macos')) delete state.macosSync
    if (tag) {
        const mode = required('RELEASE_MODE') as GithubPlan['mode']
        if (!['new', 'tag', 'reuse-latest', 'append-macos'].includes(mode)) throw new Error(`Invalid release mode: ${mode}`)
        const plan: GithubPlan = { mode, source: op.source, channel: op.channel, tag, run: op.run, previous: {} }
        const automaticDev = process.env.AUTOMATIC === 'true' && op.channel === 'dev'
        const betaAppend = op.channel === 'beta' && mode === 'append-macos'
        const betaPrimary = op.channel === 'beta' && mode === 'tag' && !op.component
        const macOnly = isDeepStrictEqual(op.targets, ['darwin-universal'])
        if (mode === 'append-macos' && ((!automaticDev && !betaAppend) || !macOnly || op.component)) throw new Error('Invalid macOS append request')
        if ((betaAppend || betaPrimary) && (required('GITHUB_REF') !== `refs/tags/${tag}` || required('GITHUB_SHA') !== op.source))
            throw new Error('Release tag does not match the beta checkout')
        if ((automaticDev && macOnly) || betaAppend) {
            const sync = state.macosSync
            if (
                !sync ||
                sync.source !== op.source ||
                sync.tag !== tag ||
                macosSyncVersion(sync, op.channel) !== version ||
                (betaAppend && sync.run !== required('MACOS_PRIMARY_RUN')) ||
                (sync.bootstrapper ? mode !== 'reuse-latest' || op.component !== 'bootstrapper' : mode !== 'append-macos')
            ) {
                throw new Error('macOS does not match the confirmed primary release')
            }
            const releaseId = Number(required('MACOS_RELEASE_ID'))
            if (!Number.isSafeInteger(releaseId) || releaseId <= 0) throw new Error('Invalid primary release ID')
            plan.existingId = resolveMacosRelease(sync, op.channel, releaseId)
            plan.primaryRun = sync.run
            op.syncHead = required('GITHUB_SHA')
            delete state.macosSync
        } else if ((automaticDev || betaPrimary) && isDeepStrictEqual(op.targets, targetDists('windows+linux'))) {
            state.macosSync = { source: op.source, tag, run: op.run, bootstrapper: op.component === 'bootstrapper' }
            if (betaPrimary && macosSyncVersion(state.macosSync, op.channel) !== op.version) throw new Error('Unexpected beta version')
        } else if (op.channel === 'dev') {
            delete state.macosSync
        }
        if (mode === 'reuse-latest') {
            if (op.component !== 'bootstrapper') throw new Error('Only bootstrapper can update an existing release')
            plan.existingId ??= resolveExistingId(tag, op.channel)
            for (const name of expected) plan.previous[name] = sha256(fs.readFileSync(path.join('current-release-manifests', name)))
        }
        op.github = plan
    }
}

async function prepare(): Promise<void> {
    const channel = required('CHANNEL')
    const ui = process.env.RENDERER_CHANNEL
    const op: Operation = {
        source: sourceSha(),
        run: required('GITHUB_RUN_ID'),
        channel,
        component: process.env.COMPONENT || '',
        targets: process.env.BUILD_OS ? targetDists(process.env.BUILD_OS) : [],
        states: {},
        baselines: {},
        hashes: {},
    }
    if (!op.targets.length && !ui) throw new Error('Nothing to publish')
    if (ui && (!['dev', 'beta'].includes(ui) || (['dev', 'beta'].includes(channel) && channel !== ui)))
        throw new Error('Desktop and renderer channels disagree')
    for (const key of new Set([channel, ...(ui ? [ui] : [])])) {
        const before = await readObject<ChannelState>(stateKey(key))
        op.states[key] = { before, after: { ...structuredClone(before), operation: op.run, targets: structuredClone(before?.targets ?? {}) } }
    }
    const apis: string[] = []
    if (op.targets.length) await prepareDesktop(op, op.states[channel].after, apis)
    const rendererChannel = ui || (channel === 'beta' ? 'beta' : 'dev')
    if (ui || ['dev', 'beta'].includes(channel)) {
        const previous = await readObject<RendererManifest>(`app/${rendererChannel}/desktop/manifest.json`)
        for (const dist of targetDists('all')) {
            if (channel === rendererChannel && op.targets.includes(dist)) continue
            const other = await readObject<Manifest>(`builds/app/${rendererChannel}/${manifestName(dist)}`)
            if (other) apis.push(other.desktopApi)
        }
        if (ui) {
            const next = read<RendererManifest>(rendererFile)
            if (
                next.sourceSha !== op.source ||
                next.buildNumber !== (process.env.BUILD_NUMBER || op.run) ||
                next.requiresDesktopApi !== `^${DESKTOP_API_VERSION}` ||
                !apis.some(api => semver.satisfies(api, next.requiresDesktopApi, { includePrerelease: true }))
            )
                throw new Error('Renderer does not match the selected source, run or desktop APIs')
            const manifest = prepareRendererManifest(next, previous, apis)
            if (!isDeepStrictEqual(manifest, rendererForOrigin(manifest, `https://pulsesync.dev/app/${ui}`)))
                throw new Error('Unexpected backend renderer URL')
            fs.writeFileSync(rendererFile, `${JSON.stringify(manifest, null, 4)}\n`)
            op.renderer = { channel: ui, previous }
            op.states[ui].after.renderer = { sha: op.source, buildNumber: next.buildNumber }
        } else {
            if (!previous) throw new Error('Missing published renderer')
            requireRendererSupport(previous, apis)
        }
    }
    op.hashes = await inventory()
    if (op.version) {
        await preflight(op)
        // Only immutable Desktop files can be uploaded before taking the shared
        // writer lock. The renderer also has shared paths and stays serialized.
        await publishToS3(op.channel, desktop, op.version, { ...desktopOptions(op), phase: 'stage' })
        op.bundle = await saveBundle(op)
    }
    const body = JSON.stringify(op)
    fs.writeFileSync(operationFile, body)
    fs.appendFileSync(
        required('GITHUB_OUTPUT'),
        `digest=${sha256(body)}\nbundled=${Boolean(op.bundle)}\ndev_bundle=${op.bundle?.channel === 'dev'}\n`,
    )
}

function desktopOptions(op: Operation) {
    return { requireBaseline: true, legacyUpdateBridge: !op.component && ['dev', 'beta'].includes(op.channel) }
}

async function preflight(op: Operation): Promise<void> {
    for (const [channel, state] of Object.entries(op.states)) {
        assertBaseline(channel, await readObject(stateKey(channel)), fingerprint(state.before), state.after)
    }
    if (op.channel === 'beta' && op.github?.mode === 'append-macos') {
        const primary = op.states[op.channel].before
        if (!primary || !op.version) throw new Error('Missing primary beta release')
        await assertMacosPrimary(op.channel, primary, op.version)
    }
    for (const [name, before] of Object.entries(op.baselines)) {
        const current = await readObject(`builds/app/${op.channel}/${name}`)
        assertBaseline(name, current, before, read(path.join(desktop, name)))
    }
    if (op.renderer) {
        const { channel, previous } = op.renderer
        const current = await readObject(`app/${channel}/desktop/manifest.json`)
        assertBaseline('renderer', current, fingerprint(previous), read(rendererFile))
    }
    if (process.env.AUTOMATIC === 'true') assertCurrentDevHead(op.syncHead ?? op.source)
}

function stagePages({ channel, previous }: NonNullable<Operation['renderer']>): void {
    const base = `https://static.pulsesync.dev/app/${channel}`
    const file = path.join(pages, 'app', channel, 'desktop/manifest.json')
    const current = fs.existsSync(file) ? read<RendererManifest>(file) : null
    const catalog = read<RendererManifest>(rendererFile)
    if (!isDeepStrictEqual(current, previous && rendererForOrigin(previous, base)) && !isDeepStrictEqual(current, rendererForOrigin(catalog, base))) {
        throw new Error('Pages renderer changed or does not match the S3 baseline')
    }
    runScript('scripts/renderer/stage-pages-repository.ts', '--channel', channel, '--source', renderer, '--target', pages)
}

function pushPages(run: string): void {
    const git = (...args: string[]) => execFileSync('git', ['-C', pages, ...args], { encoding: 'utf8' }).trim()
    git('config', 'user.name', 'github-actions[bot]')
    git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
    git('add', '--all')
    if (!git('diff', '--cached', '--name-only')) return
    const head = git('rev-parse', 'HEAD')
    git('checkout', '--orphan', 'pages-publish')
    git('add', '--all')
    git('commit', '-m', `chore: publish renderer ${run}`)
    git('push', `--force-with-lease=gh-pages:${head}`, 'origin', 'HEAD:gh-pages')
}

async function activate(): Promise<void> {
    const digest = required('OPERATION_DIGEST')
    if (sha256(fs.readFileSync(operationFile)) !== digest) throw new Error('Operation hash mismatch')
    const op = read<Operation>(operationFile)
    if (
        op.source !== sourceSha() ||
        op.run !== required('GITHUB_RUN_ID') ||
        op.channel !== required('CHANNEL') ||
        (op.syncHead && op.syncHead !== required('GITHUB_SHA'))
    ) {
        throw new Error('Operation identity changed')
    }
    if (op.bundle) {
        if (process.env.AUTOMATIC === 'true') assertCurrentDevHead(op.syncHead ?? op.source)
        const startedAt = performance.now()
        await restoreBundle(op, op.bundle)
        console.log(`Restored ${op.bundle.bytes} archived bytes in ${((performance.now() - startedAt) / 1000).toFixed(1)} s`)
    }
    if (!isDeepStrictEqual(op.hashes, await inventory())) throw new Error('Prepared artifact hashes changed')
    await preflight(op)
    if (op.renderer) stagePages(op.renderer)
    const s3StageStartedAt = performance.now()
    // On a retry, an unreferenced immutable file could have expired since preparation.
    if (op.version && (!op.bundle || Number(process.env.GITHUB_RUN_ATTEMPT) > 1)) {
        await publishToS3(op.channel, desktop, op.version, { ...desktopOptions(op), phase: 'stage' })
    }
    if (op.renderer) await publishDirectoryToS3(renderer, { prefix: `app/${op.renderer.channel}`, phase: 'stage' })
    console.log(`S3 artifact staging completed in ${((performance.now() - s3StageStartedAt) / 1000).toFixed(1)} s`)
    let finishGithub
    if (op.github) {
        const files = new Map(listing(github).map(file => [path.basename(file), { file, hash: op.hashes[file] }]))
        if (files.size !== listing(github).length || !files.size) throw new Error('Empty or ambiguous GitHub asset names')
        finishGithub = await stageGithub(op.github, digest, files)
    }
    // Serialize the short mutable phase. Recheck after the potentially long immutable uploads.
    await preflight(op)
    if (op.renderer) {
        const { channel } = op.renderer
        await publishDirectoryToS3(renderer, { prefix: `app/${channel}`, phase: 'activate' })
        pushPages(op.run)
        for (const domain of ['pulsesync.dev', 'static.pulsesync.dev']) {
            runScript(
                'scripts/renderer/remote-renderer.ts',
                'verify',
                '--channel',
                channel,
                '--out-dir',
                renderer,
                '--cdn-url',
                `https://${domain}/app/${channel}`,
            )
        }
    }
    if (op.version) await publishToS3(op.channel, desktop, op.version, { ...desktopOptions(op), phase: 'activate' })
    if (finishGithub) await finishGithub()
    for (const name of Object.keys(op.baselines)) {
        const current = await readObject(`builds/app/${op.channel}/${name}`)
        if (!isDeepStrictEqual(current, read(path.join(desktop, name)))) throw new Error(`S3 pointer not confirmed: ${name}`)
    }
    for (const [channel, { after }] of Object.entries(op.states)) await confirmRelease(channel, after)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const action = process.argv[2] === 'prepare' ? prepare : process.argv[2] === 'activate' ? activate : null
    if (!action) throw new Error('Expected prepare or activate')
    action().catch(error => {
        console.error(error)
        process.exitCode = 1
    })
}
