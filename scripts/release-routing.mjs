import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import semver from 'semver'
import { parse } from 'yaml'

import { classifyCommonPush } from './classify-common-changes.mjs'
import { classifyCorePackagePush } from './classify-core-package-changes.mjs'
import { classifyDependencyPush } from './classify-dependency-changes.mjs'
import { resolveMacosRelease } from './release-github.js'
import { manifestName, readObject, required, sourceSha, stateKey, targetDists, targetRunners } from './release-state.js'
import { verifyDesktopApiVersion } from './verify-desktop-api-version.mjs'
import { isBootstrapperInput, isHostInput, verifyRuntimeVersions } from './verify-runtime-versions.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).trim()
const commit = /^[a-f0-9]{40}$/u

function output(values) {
    for (const [name, value] of Object.entries(values)) {
        console.log(`${name}=${value}`)
        fs.appendFileSync(required('GITHUB_OUTPUT'), `${name}=${value}\n`)
    }
}

export function classifyRelease(base, head) {
    const paths = parse(fs.readFileSync('.github/release-paths.yml', 'utf8'))
    const changed = git('diff', '--name-only', '--no-renames', '-z', base, head, '--').split('\0').filter(Boolean)
    const matching = group => changed.filter(file => paths[group].some(glob => path.posix.matchesGlob(file, glob)))
    const common = classifyCommonPush(matching('common'), base)
    const deps = matching('dependencies').length ? classifyDependencyPush(base) : {}
    return {
        host:
            changed.some(isHostInput) ||
            matching('desktop').length > 0 ||
            common.desktop ||
            !!deps.desktop ||
            (!!matching('core_package').length && classifyCorePackagePush(base).desktop),
        desktopCore: matching('desktop_core').length > 0 || common.desktop_core,
        bootstrapper: changed.some(isBootstrapperInput) || matching('bootstrapper').length > 0,
        renderer: matching('renderer').length > 0 || common.renderer || !!deps.renderer,
        retention: matching('retention').length > 0,
    }
}

function compareSources(head, classify = classifyRelease, ancestor = base => git('merge-base', '--is-ancestor', base, head)) {
    const cache = new Map()
    return base => {
        if (!commit.test(base)) throw new Error('No confirmed source SHA')
        if (!cache.has(base)) {
            ancestor(base)
            cache.set(base, classify(base, head))
        }
        return cache.get(base)
    }
}

// Use each component's confirmed SHA. A renderer publication never advances a
// desktop baseline, and missing history only invalidates the affected platforms.
function routeTargets(state, before, since, buildOs, reasons) {
    try {
        if (!state?.targets || !state.renderer?.sha) throw new Error('No confirmed release for this channel')
        const targets = targetDists(buildOs).map(dist => state.targets[dist]?.sources)
        const changed = (name, group = name) => {
            const result = targets.some(sources => since(sources?.[name])[group])
            if (result) reasons?.push(name)
            return result
        }
        const bootstrapper = changed('bootstrapper')
        const desktop_core = changed('desktopCore')
        const desktop = changed('host') || changed('artifactWorker', 'host') || changed('pulsesyncNative', 'host') || (bootstrapper && desktop_core)
        const renderer = since(state.renderer.sha).renderer
        return { desktop, desktop_core, bootstrapper, renderer, retention: since(before).retention }
    } catch (error) {
        reasons?.push('incomplete history')
        console.warn(`Release history is incomplete, checking ${buildOs}: ${error.message}`)
        return { desktop: true, desktop_core: true, bootstrapper: true, renderer: true, retention: true }
    }
}

export function routeDev(state, head, before, classify, ancestor) {
    return routeTargets(state, before, compareSources(head, classify, ancestor), 'all')
}

const pending = result => result.desktop || result.desktop_core || result.bootstrapper

export function planDev(state, head, before, decisions = new Map()) {
    const since = compareSources(head)
    const route = os => {
        const reasons = []
        const result = routeTargets(state, before, since, os, reasons)
        if (os !== 'windows+linux') decisions.set(os, reasons.join(', ') || 'up to date')
        return result
    }
    const runners = targetRunners('windows+linux')
    for (const os of runners) route(os)
    const current = route('windows+linux')
    const mac = route('macos-26')
    // A missing binding cannot safely be recovered by guessing the latest GitHub tag.
    // Re-establish one baseline if a legacy sync was missed or a bootstrapper update
    // arrives while the previous Desktop package for Mac is still missing.
    if (
        (!pending(current) && pending(mac) && !state?.macosSync) ||
        (current.bootstrapper && !current.desktop && state?.macosSync && !state.macosSync.bootstrapper)
    ) {
        current.desktop = true
        decisions.set('windows+linux', 'restore a shared dev release')
    }
    // Desktop Core is portable. Keep a single Linux job for a shared core-only release.
    const includeMac = !current.desktop && current.desktop_core && !mac.desktop && mac.desktop_core
    return {
        ...current,
        build_os: includeMac ? 'all' : 'windows+linux',
        matrix: JSON.stringify(pending(current) ? runners : []),
        sync_macos: !includeMac && (pending(current) || pending(mac) || Boolean(state?.macosSync)),
    }
}

async function resolveMacosSync(state, head) {
    const sync = state?.macosSync
    if (!sync || !commit.test(sync.source)) throw new Error('No confirmed dev release awaiting macOS')
    if (sync.source !== head) {
        // A renderer-only push may have superseded the dispatch. Build the original
        // tagged sources, and only while they are still valid for the current dev HEAD.
        const changes = compareSources(head)(sync.source)
        if (changes.host || changes.desktopCore || changes.bootstrapper) throw new Error('Newer desktop changes require a primary dev release')
    }
    for (const dist of targetDists('windows+linux')) {
        const manifest = await readObject(`builds/app/dev/${manifestName(dist)}`)
        if (
            !manifest ||
            manifest.channel !== 'dev' ||
            manifest.desktopVersion !== sync.tag ||
            manifest.sourceSha !== sync.source ||
            String(manifest.metadataVersion) !== sync.run ||
            state.targets[dist]?.metadataVersion !== manifest.metadataVersion
        ) {
            throw new Error(`Primary dev release changed for ${dist}`)
        }
    }
    const id = resolveMacosRelease(sync)
    output({ mac_source: sync.source, build_version: sync.tag, release_id: id, component: sync.bootstrapper ? 'bootstrapper' : '' })
    if (process.env.GITHUB_STEP_SUMMARY)
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `macOS · ${sync.tag} · ${sync.source} · GitHub release ${id} · primary run ${sync.run}\n`)
    return verify('dev', state, sync.source, 'macos-26')
}

function snapshotVersion(component, ref) {
    if (component === 'host') return JSON.parse(git('show', `${ref}:package.json`)).version
    return /^version\s*=\s*"([^"]+)"/mu.exec(git('show', `${ref}:packages/bootstrapper/Cargo.toml`))?.[1]
}

function baselineSha(source, component, published, version) {
    // Migrate old channels only from an exact, locally resolvable release tag whose
    // package version agrees with the published descriptor. Never guess from HEAD^.
    const candidates = source ? [source] : [`refs/tags/${version}`, `refs/tags/v${version}`]
    for (const ref of candidates) {
        if (source && !commit.test(ref)) return null
        try {
            const sha = git('rev-parse', '--verify', `${ref}^{commit}`)
            if (snapshotVersion(component, sha) === published.version) return sha
        } catch {
            /* Missing historical ref. A version bump is required below. */
        }
    }
    return null
}

async function verify(channel, state, head, buildOs) {
    const proofs = {}
    const checks = new Map()
    for (const dist of targetDists(buildOs)) {
        const current = await readObject(`builds/app/${channel}/${manifestName(dist)}`)
        if (!current) continue
        if (current.channel !== channel || !current.targets?.[dist]) throw new Error(`Unexpected published manifest for ${channel}/${dist}`)
        for (const component of ['host', 'bootstrapper']) {
            if (process.env.COMPONENT === 'bootstrapper' && component === 'host') continue
            const published = current.targets[dist][component]
            if (!published && component === 'bootstrapper') continue
            const version = snapshotVersion(component, head)
            if (!semver.valid(published?.version) || !semver.valid(version) || semver.lt(version, published.version)) {
                throw new Error(`Invalid or regressed ${component} version for ${dist} (${published?.version} -> ${version})`)
            }
            if (semver.gt(version, published.version)) continue
            const confirmed = state?.targets?.[dist]
            const base = baselineSha(
                confirmed?.metadataVersion === current.metadataVersion ? confirmed.sources[component] : null,
                component,
                published,
                current.desktopVersion,
            )
            if (!base) throw new Error(`Cannot verify ${component} ${version} inputs for ${dist}. Restore the published source or bump the version.`)
            if (!checks.has(base)) checks.set(base, verifyRuntimeVersions(base, head, process.cwd(), true))
            const failures = checks.get(base).errors.filter(message => message.toLowerCase().startsWith(component))
            if (failures.length) throw new Error(failures.join('\n'))
            if (component === 'bootstrapper') {
                if (!/^[a-f0-9]{64}$/iu.test(published.artifact.sha256)) throw new Error(`Invalid bootstrapper SHA-256 for ${dist}`)
                proofs[dist] = { sourceSha: head, channel, sha256: published.artifact.sha256 }
            }
        }
    }
    output({ bootstrapper_proofs: JSON.stringify(proofs) })
}

// A push after a failed run can include unpublished API changes outside event.before..HEAD.
async function verifyPublishedApi(channel, state, head) {
    const bases = new Set()
    const ui = process.env.RENDERER_CHANNEL
    if (ui) {
        const rendererState = ui === channel ? state : await readObject(stateKey(ui))
        if (rendererState?.renderer) bases.add(rendererState.renderer.sha)
    }
    if (process.env.BUILD_OS && (!process.env.COMPONENT || process.env.COMPONENT === 'desktopCore')) {
        for (const dist of targetDists(process.env.BUILD_OS)) {
            const base = state?.targets?.[dist]?.sources?.desktopCore
            if (base) bases.add(base)
        }
    }
    for (const base of bases) {
        if (!commit.test(base)) throw new Error('Invalid published Desktop API source SHA')
        const { errors } = verifyDesktopApiVersion(base, head, process.cwd(), true)
        if (errors.length) throw new Error(`Published source ${base}: ${errors.join('\n')}`)
    }
}

async function main() {
    const channel = required('CHANNEL')
    const state = await readObject(stateKey(channel))
    const head = sourceSha()
    if (process.argv[2] === 'resolve-macos') {
        if (channel !== 'dev' || process.env.BUILD_OS !== 'macos-26' || head !== required('GITHUB_SHA')) throw new Error('Invalid macOS sync')
        return resolveMacosSync(state, head)
    }
    if (process.argv[2] === 'verify-api') return verifyPublishedApi(channel, state, head)
    if (process.argv[2] === 'dev') {
        const decisions = new Map()
        const route = planDev(state, head, process.env.BEFORE_SHA, decisions)
        output(route)
        if (process.env.GITHUB_STEP_SUMMARY) {
            const component = route.desktop ? 'Desktop' : route.desktop_core ? 'Desktop Core' : route.bootstrapper ? 'Bootstrapper' : ''
            const summary = [
                '### Dev release plan',
                component ? `- ${component} · ${targetDists(route.build_os).join(', ')}` : '- No primary desktop changes',
                `- Renderer · ${route.renderer ? 'publish' : 'unchanged'}`,
                ...(route.sync_macos ? ['- macOS · separate dev build after the primary jobs succeed'] : []),
                '',
                '| Runner | First matching inputs since confirmed publication |',
                '|---|---|',
                ...Array.from(decisions, ([os, reason]) => `| ${os} | ${reason} |`),
            ]
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n')
        }
        if (!route.desktop) return
        return verify(channel, state, head, route.build_os)
    }
    await verify(channel, state, head, process.env.BUILD_OS || 'all')
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch(error => {
        console.error(error)
        process.exitCode = 1
    })
}
