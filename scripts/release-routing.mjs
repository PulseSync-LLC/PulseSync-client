import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import semver from 'semver'
import { parse } from 'yaml'

import { classifyCommonPush } from './classify-common-changes.mjs'
import { classifyCorePackagePush } from './classify-core-package-changes.mjs'
import { classifyDependencyPush } from './classify-dependency-changes.mjs'
import { manifestName, readObject, required, sourceSha, stateKey, targetDists } from './release-state.js'
import { verifyRuntimeVersions } from './verify-runtime-versions.mjs'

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
            matching('desktop').length > 0 ||
            common.desktop ||
            !!deps.desktop ||
            (!!matching('core_package').length && classifyCorePackagePush(base).desktop),
        desktopCore: matching('desktop_core').length > 0 || common.desktop_core,
        bootstrapper: matching('bootstrapper').length > 0,
        renderer: matching('renderer').length > 0 || common.renderer || !!deps.renderer,
        retention: matching('retention').length > 0,
    }
}

// A component can be newer than the rest of the same target. In particular a renderer-only
// publication must never advance the desktopCore baseline of a failed or superseded run.
export function routeDev(state, head, before, classify = classifyRelease, ancestor = base => git('merge-base', '--is-ancestor', base, head)) {
    const cache = new Map()
    const since = base => {
        if (!commit.test(base)) throw new Error('No confirmed source SHA')
        if (!cache.has(base)) {
            ancestor(base)
            cache.set(base, classify(base, head))
        }
        return cache.get(base)
    }
    try {
        if (!state?.targets || !state.renderer?.sha) throw new Error('No confirmed release for this channel')
        const targets = targetDists('all').map(dist => state.targets[dist].sources)
        const changed = (name, group = name) => targets.some(sources => since(sources[name])[group])
        const bootstrapper = changed('bootstrapper')
        const desktop_core = changed('desktopCore')
        const desktop = changed('host') || changed('artifactWorker', 'host') || changed('pulsesyncNative', 'host') || (bootstrapper && desktop_core)
        const renderer = since(state.renderer.sha).renderer
        return { desktop, desktop_core, bootstrapper, renderer, retention: since(before).retention }
    } catch (error) {
        console.warn(`Release history is incomplete, checking all targets: ${error.message}`)
        return { desktop: true, desktop_core: true, bootstrapper: true, renderer: true, retention: true }
    }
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

async function verify(channel, state, head) {
    const proofs = {}
    const checks = new Map()
    for (const dist of targetDists(process.env.BUILD_OS || 'all')) {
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

async function main() {
    const channel = required('CHANNEL')
    const state = await readObject(stateKey(channel))
    const head = sourceSha()
    if (process.argv[2] === 'dev') {
        const route = routeDev(state, head, process.env.BEFORE_SHA)
        output(route)
        if (!route.desktop) return
    }
    await verify(channel, state, head)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch(error => {
        console.error(error)
        process.exitCode = 1
    })
}
