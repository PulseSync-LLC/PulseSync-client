import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import semver from 'semver'

import { retryNetworkOperation } from './network-retry.js'
import { type MacosSync, required } from './release-state.js'
import { resolveReleaseTag } from './release-tag.js'

export type GithubPlan = {
    mode: 'new' | 'tag' | 'reuse-latest' | 'append-macos'
    channel: string
    tag: string
    source: string
    run: string
    existingId?: number
    primaryRun?: string
    previous: Record<string, string>
}
type Release = { id: number; tag_name: string; draft: boolean; prerelease: boolean; body: string; target_commitish: string }
type Asset = { id: number; name: string; digest: string | null; state: string }

const repo = () => `repos/${required('GITHUB_REPOSITORY')}`
const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim()
const api = (...args: string[]) => gh('api', ...args)
const listed = <T>(endpoint: string, query: string): T[] => {
    const rows = api('--paginate', endpoint, '--jq', query)
    return rows ? rows.split('\n').map(line => JSON.parse(line) as T) : []
}

export function assertCurrentDevHead(source: string): void {
    if (api(`${repo()}/git/ref/heads/dev`, '--jq', '.object.sha') !== source) throw new Error('Superseded dev build. No channel switch permitted.')
}

function releaseForTag(tag: string): Release | undefined {
    if (!semver.valid(tag)) throw new Error(`Invalid release tag: ${tag}`)
    const version = tag.replace(/^v/u, '')
    const releases = listed<Release>(
        `${repo()}/releases?per_page=100`,
        `.[] | select(.tag_name == "${version}" or .tag_name == "v${version}") | {id, tag_name, draft, prerelease, body, target_commitish}`,
    )
    if (releases.length > 1 || (releases[0] && releases[0].tag_name !== tag)) throw new Error(`Conflicting release version: ${tag}`)
    return releases[0]
}

function checkTag(plan: GithubPlan, release?: Release): void {
    const version = plan.tag.replace(/^v/u, '')
    for (const tag of [version, `v${version}`]) {
        const name = `refs/tags/${tag}`
        const refs = JSON.parse(api(`${repo()}/git/matching-refs/tags/${encodeURIComponent(tag)}`)) as Array<{ ref: string }>
        const exists = refs.some(ref => ref.ref === name)
        if (!exists) {
            if (tag === plan.tag && (plan.mode !== 'new' || (release && !release.draft))) throw new Error(`Missing release tag: ${tag}`)
            continue
        }
        if (tag !== plan.tag || (!release && plan.mode === 'new')) throw new Error(`Conflicting tag: ${tag}`)
        if (plan.mode !== 'reuse-latest' && api(`${repo()}/commits/${encodeURIComponent(tag)}`, '--jq', '.sha') !== plan.source) {
            throw new Error(`Tag target changed: ${tag}`)
        }
    }
    if (plan.mode === 'append-macos' && plan.channel === 'beta' && api(`${repo()}/releases/latest`, '--jq', '.id') !== String(plan.existingId)) {
        throw new Error(`Primary beta release is no longer latest: ${plan.tag}`)
    }
}

export function resolveExistingId(tag: string, channel: string): number {
    const release = releaseForTag(tag)
    if (!release || release.draft || release.prerelease !== (channel === 'dev')) throw new Error(`Invalid release to update: ${tag}`)
    return release.id
}

export function macosSyncVersion(sync: MacosSync, channel: string): string {
    const parsed = resolveReleaseTag(sync.tag)
    if (
        parsed.channel !== channel ||
        !/^\d+$/u.test(sync.run) ||
        (channel === 'dev' && !/^\d+\.\d+\.\d+-dev\.\d+$/u.test(sync.tag)) ||
        (channel === 'beta' && sync.bootstrapper)
    ) {
        throw new Error(`Invalid primary ${channel} release`)
    }
    return parsed.version
}

export function resolveMacosRelease(sync: MacosSync, channel: string, expectedId?: number): number {
    macosSyncVersion(sync, channel)
    const release = releaseForTag(sync.tag)
    if (!release || !Number.isSafeInteger(release.id)) throw new Error(`Missing primary ${channel} release`)
    const plan: GithubPlan = {
        mode: sync.bootstrapper ? 'reuse-latest' : 'append-macos',
        channel,
        tag: sync.tag,
        source: sync.source,
        run: required('GITHUB_RUN_ID'),
        existingId: expectedId ?? release.id,
        primaryRun: sync.run,
        previous: {},
    }
    checkOwnership(plan, release, '')
    checkTag(plan, release)
    requirePrimaryManifests(assets(release.id))
    return release.id
}

function requirePrimaryManifests(published: Map<string, Asset>): void {
    for (const dist of ['win32-x64', 'linux-x64']) {
        if (published.get(`desktop-update-${dist}.json`)?.state !== 'uploaded') throw new Error(`Missing primary manifest for ${dist}`)
    }
}

export function checkOwnership(plan: GithubPlan, release: Release | undefined, marker: string): void {
    if (release && release.tag_name !== plan.tag) throw new Error('Release tag changed')
    if (plan.mode === 'append-macos') {
        const owner = release?.body?.match(/<!-- pulsesync-release:(\d+):[a-f0-9]{64} -->\s*$/u)?.[1]
        if (
            resolveReleaseTag(plan.tag).channel !== plan.channel ||
            !release ||
            release.draft ||
            release.prerelease !== (plan.channel === 'dev') ||
            release.id !== plan.existingId ||
            release.target_commitish !== plan.source ||
            !owner ||
            owner !== plan.primaryRun ||
            Object.keys(plan.previous).length
        ) {
            throw new Error(`Cannot append macOS to a foreign or changed ${plan.channel} release: ${plan.tag}`)
        }
    } else if (plan.mode === 'reuse-latest') {
        if (!release || release.draft || release.id !== plan.existingId || release.prerelease !== (plan.channel === 'dev')) {
            throw new Error(`Existing release changed: ${plan.tag}`)
        }
    } else if (
        release &&
        (!release.body?.includes(marker) || release.target_commitish !== plan.source || release.prerelease !== (plan.channel === 'dev'))
    ) {
        throw new Error(`Cannot resume a foreign release or draft: ${plan.tag}`)
    }
}

function assets(id: number): Map<string, Asset> {
    return new Map(listed<Asset>(`${repo()}/releases/${id}/assets?per_page=100`, '.[] | {id, name, digest, state}').map(asset => [asset.name, asset]))
}

function digest(asset: Asset): string {
    if (asset.digest?.startsWith('sha256:')) return asset.digest.slice(7)
    // Historical manifests can predate GitHub's asset digests.
    if (!asset.name.startsWith('desktop-update-')) throw new Error(`No digest for GitHub asset ${asset.name}`)
    const data = execFileSync('gh', ['api', `${repo()}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream'], {
        maxBuffer: 32 * 1024 * 1024,
    })
    return createHash('sha256').update(data).digest('hex')
}

export function assetStatus(
    name: string,
    current: string | undefined,
    expected: string,
    previous?: string,
    backup?: string,
): 'done' | 'replace' | 'upload' {
    if (backup && backup !== previous) throw new Error(`Unexpected backup asset: ${name}`)
    if (current === expected) return 'done'
    if (current && previous && current === previous && !backup) return 'replace'
    if (current || (previous && !backup)) throw new Error(`Conflicting GitHub asset: ${name}`)
    return 'upload'
}

function releaseNotes(plan: GithubPlan): string {
    if (plan.mode === 'tag' && plan.channel === 'beta') {
        const notes = readFileSync(new URL('../PATCHNOTES.md', import.meta.url), 'utf8').trim()
        if (!notes) throw new Error('PATCHNOTES.md is empty')
        return notes
    }
    if (plan.mode === 'tag' || (!Object.keys(plan.previous).length && !process.env.COMPONENT)) {
        return api(`${repo()}/releases/generate-notes`, '-f', `tag_name=${plan.tag}`, '-f', `target_commitish=${plan.source}`, '--jq', '.body')
    }
    return ''
}

export async function stageGithub(
    plan: GithubPlan,
    operation: string,
    files: Map<string, { file: string; hash: string }>,
): Promise<() => Promise<void>> {
    const marker = `<!-- pulsesync-release:${plan.run}:${operation} -->`
    const appendMac = plan.mode === 'append-macos'
    if (appendMac) {
        const { version } = resolveReleaseTag(plan.tag)
        for (const name of files.keys()) {
            if (!/-darwin-universal(?:\.zip|\.json)?$/u.test(name) && name !== `pulsesync-app-${version}-x64-arm64.dmg`) {
                throw new Error(`Unexpected macOS asset: ${name}`)
            }
        }
    }
    const deferred = (name: string) => (appendMac ? name.startsWith('desktop-update-') : Object.hasOwn(plan.previous, name))
    let release = releaseForTag(plan.tag)
    checkOwnership(plan, release, marker)
    checkTag(plan, release)
    if (!release) {
        const notes = releaseNotes(plan)
        release = JSON.parse(
            api(
                `${repo()}/releases`,
                '-f',
                `tag_name=${plan.tag}`,
                '-f',
                `name=${plan.tag}`,
                '-f',
                `target_commitish=${plan.source}`,
                '-F',
                'draft=true',
                '-F',
                `prerelease=${plan.channel === 'dev'}`,
                '-f',
                'make_latest=false',
                '-f',
                `body=${notes}\n\n${marker}`,
            ),
        ) as Release
        checkOwnership(plan, release, marker)
    }
    const id = release.id
    const backupName = (name: string) => `${name}.before-${plan.run}`
    const validate = () => {
        const remote = assets(id)
        if (plan.primaryRun) {
            requirePrimaryManifests(remote)
        } else if (plan.mode !== 'reuse-latest') {
            for (const name of remote.keys()) if (!files.has(name)) throw new Error(`Unexpected asset in release: ${name}`)
        }
        for (const [name, { hash }] of files) {
            const current = remote.get(name)
            const backup = remote.get(backupName(name))
            const status = assetStatus(name, current && digest(current), hash, plan.previous[name], backup && digest(backup))
            if (!appendMac && plan.mode !== 'reuse-latest' && !release.draft && status !== 'done')
                throw new Error(`Published release is incomplete: ${name}`)
        }
        return remote
    }
    let remote = validate()
    const upload = async (manifests: boolean) => {
        for (const [name, { file, hash }] of files) {
            if (deferred(name) !== manifests) continue
            const current = remote.get(name)
            if (current && digest(current) === hash) continue
            if (current) {
                // Rename just the manifest whose captured baseline still matches. This also
                // leaves proof of ownership if the runner dies before its replacement uploads.
                api('--method', 'PATCH', `${repo()}/releases/assets/${current.id}`, '-f', `name=${backupName(name)}`)
            }
            await retryNetworkOperation(
                async () => {
                    try {
                        gh('release', 'upload', plan.tag, '--repo', required('GITHUB_REPOSITORY'), path.resolve(file))
                    } catch (error) {
                        const uploaded = assets(id).get(name)
                        if (uploaded && digest(uploaded) === hash) return
                        const status = /\bHTTP\s+(\d{3})\b/iu.exec(String(error))?.[1]
                        if (status && error instanceof Error) Object.assign(error, { status: Number(status) })
                        throw error
                    }
                },
                { label: `Upload release asset ${name}` },
            )
        }
        remote = validate()
        for (const [name, { hash }] of files) {
            if (deferred(name) !== manifests) continue
            const uploaded = remote.get(name)
            if (!uploaded || digest(uploaded) !== hash) throw new Error(`Missing or changed GitHub asset: ${name}`)
        }
    }
    await upload(false)
    return async () => {
        const latest = releaseForTag(plan.tag)
        checkOwnership(plan, latest, marker)
        if (!latest || latest.id !== id) throw new Error('GitHub release identity changed')
        checkTag(plan, latest)
        remote = validate()
        for (const [name, { hash }] of files) {
            if (deferred(name)) continue
            const uploaded = remote.get(name)
            if (!uploaded || digest(uploaded) !== hash) throw new Error(`GitHub asset disappeared before publication: ${name}`)
        }
        if (plan.mode === 'reuse-latest' || appendMac) {
            await upload(true)
        } else if (latest.draft) {
            api(
                '--method',
                'PATCH',
                `${repo()}/releases/${id}`,
                '-F',
                'draft=false',
                '-f',
                `make_latest=${plan.mode === 'tag' && plan.channel === 'beta'}`,
            )
        }
        const published = releaseForTag(plan.tag)
        if (!published || published.id !== id || published.draft) throw new Error('GitHub publication not confirmed')
        checkOwnership(plan, published, marker)
        checkTag(plan, published)
    }
}
