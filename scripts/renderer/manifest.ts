import semver from 'semver'

export type RendererEntry = {
    artifactSha256: string
    buildNumber: string
    requiresDesktopApi: string
    url: string
    localizationUrl?: string
    sourceSha?: string
    startupOverlay?: true
}

export type RendererManifest = RendererEntry & { versions?: RendererEntry[] }

export function rendererEntries(manifest: RendererManifest): RendererEntry[] {
    const { versions, ...legacy } = manifest
    if (versions !== undefined && (!Array.isArray(versions) || !versions.length)) throw new Error('Empty renderer catalog')
    const result = [...(versions ?? []), legacy]
    for (const entry of result) {
        if (
            !/^(?:0|[1-9]\d*)$/u.test(entry.buildNumber) ||
            !/^[a-f0-9]{64}$/u.test(entry.artifactSha256) ||
            !entry.requiresDesktopApi ||
            !semver.validRange(entry.requiresDesktopApi) ||
            !entry.url
        ) {
            throw new Error('Invalid renderer catalog entry')
        }
    }
    return result
}

export function rendererForOrigin(manifest: RendererManifest, base: string): RendererManifest {
    const entryForOrigin = (entry: RendererEntry): RendererEntry => {
        const versionBase = `${base}/versions/${entry.buildNumber}`
        const url = `${versionBase}/index.html`
        if (new URL(entry.url).protocol !== 'https:' || new URL(entry.url).pathname !== new URL(url).pathname) {
            throw new Error(`Unexpected renderer channel or version: ${entry.url}`)
        }
        return { ...entry, url, ...(entry.localizationUrl ? { localizationUrl: `${versionBase}/locales` } : {}) }
    }
    const entries = rendererEntries(manifest)
    const legacy = entryForOrigin(entries.pop()!)
    return entries.length ? { ...legacy, versions: entries.map(entryForOrigin) } : legacy
}

export function requireRendererSupport(manifest: RendererManifest, desktopApis: string[]): void {
    const entries = rendererEntries(manifest)
    for (const api of new Set(desktopApis)) {
        if (!semver.valid(api) || !entries.some(entry => semver.satisfies(api, entry.requiresDesktopApi, { includePrerelease: true }))) {
            throw new Error(`No compatible renderer for Desktop API ${api}`)
        }
    }
}

export function prepareRendererManifest(next: RendererEntry, previous: RendererManifest | null, desktopApis: string[]): RendererManifest {
    const entries = previous ? rendererEntries(previous) : []
    if (entries.length && BigInt(next.buildNumber) <= BigInt(entries[0].buildNumber)) throw new Error('Renderer build number must increase')
    // Keep the most recent build for each API range, plus the immediately preceding
    // build for rollback. Old desktop versions only read the top-level entry.
    const versions = [next]
    for (const entry of entries) {
        if (versions.some(version => version.buildNumber === entry.buildNumber)) continue
        if (versions.length === 1 || !versions.some(version => version.requiresDesktopApi === entry.requiresDesktopApi)) versions.push(entry)
    }
    const legacy = previous && !semver.subset(previous.requiresDesktopApi, next.requiresDesktopApi) ? entries.at(-1)! : next
    const manifest = { ...legacy, versions }
    requireRendererSupport(manifest, desktopApis)
    return manifest
}
