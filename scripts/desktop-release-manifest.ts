import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import AdmZip from 'adm-zip'
import semver from 'semver'

import { DESKTOP_API_VERSION } from '../src/common/desktopApi/version.js'
import { componentContainerName, readRuntimeComponentMetadata } from './component-layout.js'
import { fetchWithRetry } from './network-retry.js'
import { sourceSha as releaseSourceSha } from './release-state.js'
import { readPublishedDesktopManifest } from './s3-upload.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const DEFAULT_RENDERER_BASE_URL = 'https://pulsesync.dev/app'

function defaultRendererManifestUrl(channel: string): string {
    const rendererChannel = channel.trim().toLowerCase() === 'beta' ? 'beta' : 'dev'
    return `${DEFAULT_RENDERER_BASE_URL}/${rendererChannel}/desktop/manifest.json`
}

function readBootstrapperVersion(): string {
    const cargoToml = fs.readFileSync(path.join(projectRoot, 'packages', 'bootstrapper', 'Cargo.toml'), 'utf8')
    const version = /^version\s*=\s*"([^"]+)"/mu.exec(cargoToml)?.[1]
    if (!version) throw new Error('Bootstrapper package version is missing')
    return version
}

type BootstrapperArtifact = {
    sha256: string
    signature?: string
    signatureAlgorithm?: 'ed25519'
    size?: number
    url: string
}

type VersionedArtifact = {
    version: string
    bundleVersion?: string
    revision?: number
    diskName?: string
    required: boolean
    contentSha256?: string
    files?: VersionedFile[]
    requiresHost?: string
    electronAbi?: string
    artifact: BootstrapperArtifact
}

type VersionedFile = {
    path: string
    sha256: string
    size: number
    executable: boolean
    artifact: BootstrapperArtifact
    patches: DeltaArtifact[]
}

type DeltaArtifact = {
    provider: 'bsdiff'
    fromSha256: string
    resultSha256: string
    resultSize: number
    artifact: BootstrapperArtifact
}

type BootstrapperUpdateManifest = {
    sourceSha: string
    channel: string
    deprecatedVersions?: string[] | null
    minClientVersion?: string | null
    desktopVersion: string
    bundleVersion?: string
    metadataVersion: number
    desktopApi: string
    rendererManifestUrl: string
    schemaVersion: 3 | 4 | 5
    targets: Record<
        string,
        {
            layout: 'versioned-components' | 'macos-bundle' | 'macos-hybrid'
            host: VersionedArtifact
            components: Record<string, VersionedArtifact>
            bootstrapper?: VersionedArtifact
        }
    >
}

export type PublishedBootstrapperOptions = {
    channel: string
    dist: string
    previousManifestUrl: string
}

type EmitDesktopReleaseManifestOptions = {
    baseUrl: string
    channel: string
    dist: string
    packagedAppRootDir: string
    releaseDir: string
    rendererManifestUrl?: string
    coreVersion: string
    hostVersion: string
    metadataVersion?: string | number
    previousManifestUrl?: string
}

export type EmitDesktopCoreUpdateManifestOptions = {
    baseUrl: string
    channel: string
    coreModuleDir: string
    coreVersion: string
    dist: string
    metadataVersion: string | number
    previousManifestUrl: string
    releaseDir: string
    rendererManifestUrl?: string
}

export type EmitRuntimeComponentUpdateManifestOptions = {
    baseUrl: string
    channel: string
    componentModuleDir: string
    componentName: string
    dist: string
    expectedVersion?: string
    metadataVersion: string | number
    previousManifestUrl: string
    releaseDir: string
    rendererManifestUrl?: string
}

export type EmitBootstrapperUpdateManifestOptions = {
    baseUrl: string
    bootstrapperExecutable: string
    channel: string
    dist: string
    metadataVersion: string | number
    previousManifestUrl: string
    releaseDir: string
}

type ParsedDist = {
    arch: string
    platform: NodeJS.Platform
}

export function getDesktopReleaseManifestName(dist: string): string {
    return `desktop-update-${dist}.json`
}

export function getDesktopHybridReleaseManifestName(dist: string): string {
    return `desktop-update-hybrid-${dist}.json`
}

function resolveInsideProject(targetPath: string): string {
    const resolvedPath = path.resolve(projectRoot, targetPath)
    const relativePath = path.relative(projectRoot, resolvedPath)
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        throw new Error(`Path must stay inside the project: ${targetPath}`)
    }
    return resolvedPath
}

function parseDist(dist: string): ParsedDist {
    const match = /^(aix|darwin|freebsd|linux|openbsd|sunos|win32)-([a-z0-9_ -]+)$/iu.exec(dist)
    if (!match) {
        throw new Error(`Invalid desktop release dist: ${dist}`)
    }

    return {
        platform: match[1] as NodeJS.Platform,
        arch: match[2].toLowerCase(),
    }
}

function readArgValue(args: string[], name: string): string | null {
    const index = args.indexOf(name)
    if (index === -1) return null
    return args[index + 1] ?? null
}

function normalizeBaseUrl(baseUrl: string): string {
    const normalized = baseUrl.trim().replace(/\/+$/u, '')
    if (!/^https?:\/\//iu.test(normalized)) {
        throw new Error(`Desktop release manifest base URL must be http(s): ${baseUrl}`)
    }
    return normalized
}

function directoryHasFiles(directoryPath: string): boolean {
    if (!fs.existsSync(directoryPath) || !fs.statSync(directoryPath).isDirectory()) {
        return false
    }

    return fs.readdirSync(directoryPath, { withFileTypes: true }).some(entry => {
        const entryPath = path.join(directoryPath, entry.name)
        return entry.isFile() || (entry.isDirectory() && directoryHasFiles(entryPath))
    })
}

function writeDirectoryZip(sourceDir: string, targetPath: string, archiveRoot: string): void {
    if (!directoryHasFiles(sourceDir)) {
        throw new Error(`Cannot create ${path.basename(targetPath)}: ${sourceDir} has no files`)
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    fs.rmSync(targetPath, { force: true })

    const zip = new AdmZip()
    zip.addLocalFolder(sourceDir, archiveRoot)
    zip.writeZip(targetPath)
}

function zipEntryUnixMode(entry: AdmZip.IZipEntry): number {
    return (entry.header.attr >>> 16) & 0o7777
}

function hostArchiveExecutablePath(platform: NodeJS.Platform): string | null {
    if (platform === 'darwin') {
        return 'host/MacOS/PulseSync'
    }
    if (platform === 'linux') {
        return 'host/pulsesync'
    }
    return null
}

function assertArchiveExecutableMode(archivePath: string, entryName: string): void {
    const zip = new AdmZip(archivePath)
    const entry = zip.getEntry(entryName)
    if (!entry) {
        throw new Error(`Archive ${path.basename(archivePath)} is missing executable entry: ${entryName}`)
    }

    const mode = zipEntryUnixMode(entry)
    if ((mode & 0o111) === 0) {
        throw new Error(`Archive ${path.basename(archivePath)} entry ${entryName} is not executable: ${mode.toString(8)}`)
    }
}

async function sha256File(filePath: string): Promise<string> {
    return await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256')
        const stream = fs.createReadStream(filePath)
        stream.on('data', chunk => hash.update(chunk))
        stream.on('error', reject)
        stream.on('end', () => resolve(hash.digest('hex')))
    })
}

async function createVersionedArtifactDescriptor(filePath: string, baseUrl: string, immutablePath: string): Promise<BootstrapperArtifact> {
    const stat = await fs.promises.stat(filePath)
    const sha256 = await sha256File(filePath)
    return {
        url: `${baseUrl}/${immutablePath.replace(/\\/g, '/')}/${sha256.slice(0, 16)}/${path.basename(filePath)}`,
        sha256,
        size: stat.size,
    }
}

async function materializePublishedArtifact(artifact: BootstrapperArtifact, targetPath: string, label: string): Promise<void> {
    if (fs.existsSync(targetPath)) {
        const stat = fs.statSync(targetPath)
        if ((artifact.size === undefined || artifact.size === stat.size) && (await sha256File(targetPath)) === artifact.sha256) return
    }

    const response = await fetchWithRetry(artifact.url, { cache: 'no-store' }, { label: `published ${label}` })
    if (!response.ok) throw new Error(`Cannot reuse published ${label} (${response.status}): ${artifact.url}`)
    if (!response.body) throw new Error(`Cannot reuse published ${label}: empty response body`)

    const temporaryPath = `${targetPath}.published-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
    try {
        await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporaryPath))
        const stat = fs.statSync(temporaryPath)
        const sha256 = await sha256File(temporaryPath)
        if (sha256 !== artifact.sha256 || (artifact.size !== undefined && stat.size !== artifact.size)) {
            throw new Error(`Published ${label} does not match its manifest descriptor`)
        }
        fs.rmSync(targetPath, { force: true })
        fs.renameSync(temporaryPath, targetPath)
    } finally {
        fs.rmSync(temporaryPath, { force: true })
    }
}

function deltaToolPath(): string {
    const executable = process.platform === 'win32' ? 'pulsesync-bootstrapper.exe' : 'pulsesync-bootstrapper'
    const candidates = [
        path.join(projectRoot, 'packages', 'bootstrapper', 'target', 'release', executable),
        path.join(projectRoot, 'packages', 'bootstrapper', 'target', 'debug', executable),
    ]
    const found = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
    if (!found) throw new Error('A built Rust bootstrapper is required to generate desktop deltas')
    return found
}

async function readPreviousManifest(url: string | undefined): Promise<BootstrapperUpdateManifest | null> {
    if (!url) return null
    const payload = await readPublishedDesktopManifest(url, 'previous desktop manifest')
    if (payload === null) return null
    if (typeof payload !== 'object' || payload === null) throw new Error(`Previous desktop manifest is invalid: ${url}`)
    if (!('schemaVersion' in payload) || ![3, 4, 5].includes(payload.schemaVersion as number)) {
        throw new Error(`Unsupported previous desktop manifest schema: ${url}`)
    }
    const manifest = payload as BootstrapperUpdateManifest
    if (
        !Number.isSafeInteger(manifest.metadataVersion) ||
        typeof manifest.targets !== 'object' ||
        manifest.targets === null ||
        Array.isArray(manifest.targets)
    ) {
        throw new Error(`Previous desktop manifest is invalid: ${url}`)
    }
    return manifest
}

function getPublishedBootstrapper(manifest: BootstrapperUpdateManifest | null, channel: string, dist: string): VersionedArtifact | undefined {
    if (!manifest) return undefined
    if (manifest.channel !== channel) {
        throw new Error(`Published desktop manifest channel mismatch: expected ${channel}, got ${manifest.channel}`)
    }
    const target = manifest.targets[dist]
    const expectedLayout = parseDist(dist).platform === 'darwin' ? 'macos-hybrid' : 'versioned-components'
    if (!target || target.layout !== expectedLayout) {
        throw new Error(`Published manifest does not contain a ${expectedLayout} target for ${dist}`)
    }
    const bootstrapper = target.bootstrapper
    if (!bootstrapper) return undefined
    if (
        typeof bootstrapper.version !== 'string' ||
        !bootstrapper.version.trim() ||
        typeof bootstrapper.artifact?.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/iu.test(bootstrapper.artifact.sha256) ||
        typeof bootstrapper.artifact.url !== 'string' ||
        !/^https?:\/\//iu.test(bootstrapper.artifact.url) ||
        (bootstrapper.artifact.size !== undefined && (!Number.isSafeInteger(bootstrapper.artifact.size) || bootstrapper.artifact.size <= 0))
    ) {
        throw new Error(`Published bootstrapper descriptor is invalid for ${dist}`)
    }
    return bootstrapper
}

export function verifyBootstrapperReuse(
    proofs: Record<string, { sourceSha: string; channel: string; sha256: string }>,
    sourceSha: string,
    channel: string,
    dist: string,
    sha256: string,
): void {
    const verified = proofs[dist]
    if (verified?.sourceSha !== sourceSha || verified?.channel !== channel || verified?.sha256 !== sha256) {
        throw new Error(`Bootstrapper inputs were not verified against this published binary for ${dist}`)
    }
}

export async function reusePublishedBootstrapper(executablePath: string, options: PublishedBootstrapperOptions): Promise<boolean> {
    const targetPath = resolveInsideProject(executablePath)
    if (!options.previousManifestUrl.trim()) throw new Error('A published desktop manifest URL is required to reuse bootstrapper')
    const manifest = await readPreviousManifest(options.previousManifestUrl)
    const published = getPublishedBootstrapper(manifest, options.channel, options.dist)
    const version = readBootstrapperVersion()
    if (!published || published.version !== version) return false
    if (process.env.GITHUB_ACTIONS === 'true') {
        verifyBootstrapperReuse(
            JSON.parse(process.env.PULSESYNC_VERIFIED_BOOTSTRAPPERS || '{}'),
            releaseSourceSha(),
            options.channel,
            options.dist,
            published.artifact.sha256,
        )
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    await materializePublishedArtifact(
        { ...published.artifact, sha256: published.artifact.sha256.toLowerCase() },
        targetPath,
        `bootstrapper ${version} (${options.dist})`,
    )
    if (parseDist(options.dist).platform !== 'win32') fs.chmodSync(targetPath, 0o755)
    console.log(`Reused published bootstrapper ${version} for ${options.dist}; source changes require a bootstrapper version bump`)
    return true
}

async function createBootstrapperArtifactDescriptor(
    artifactPath: string,
    baseUrl: string,
    version: string,
    dist: string,
    published: VersionedArtifact | undefined,
): Promise<BootstrapperArtifact> {
    const artifact = await createVersionedArtifactDescriptor(artifactPath, baseUrl, path.join('components', 'bootstrapper', version, dist))
    if (!published || published.version !== version) return artifact
    if (
        published.artifact.sha256.toLowerCase() !== artifact.sha256 ||
        (published.artifact.size !== undefined && published.artifact.size !== artifact.size)
    ) {
        throw new Error(
            `Bootstrapper ${version} (${dist}) changed without a version bump: published SHA-256 ${published.artifact.sha256}, built SHA-256 ${artifact.sha256}. Bump packages/bootstrapper/Cargo.toml and Cargo.lock before publishing changed bootstrapper bytes`,
        )
    }
    return published.artifact
}

async function downloadDeltaSource(url: string, targetPath: string): Promise<void> {
    const response = await fetchWithRetry(url, { cache: 'no-store' }, { label: 'delta source artifact' })
    if (!response.ok) throw new Error(`Cannot download delta source (${response.status}): ${url}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    fs.writeFileSync(targetPath, bytes)
}

function deltaRatioLimit(): number {
    const parsed = Number(process.env.DESKTOP_DELTA_MAX_RATIO ?? '0.7')
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 1) {
        throw new Error('DESKTOP_DELTA_MAX_RATIO must be greater than 0 and lower than 1')
    }
    return parsed
}

async function createBsdiffPatch(
    releaseDir: string,
    baseUrl: string,
    dist: string,
    patchPrefix: string,
    patchImmutablePath: string,
    current: ModuleFile,
    previous: VersionedFile | undefined,
    bootstrapperExecutable?: string,
): Promise<DeltaArtifact[]> {
    if (!previous || previous.sha256 === current.sha256 || !previous.artifact.url) return []
    const sourcePath = path.join(releaseDir, `.delta-source-${previous.sha256.slice(0, 16)}-${process.pid}.tmp`)
    const patchPath = path.join(releaseDir, `${patchPrefix}-${previous.sha256.slice(0, 16)}-${current.sha256.slice(0, 16)}-${dist}.patch`)
    try {
        await downloadDeltaSource(previous.artifact.url, sourcePath)
        if ((await sha256File(sourcePath)) !== previous.sha256) throw new Error('Downloaded delta source hash does not match previous manifest')
        execFileSync(
            bootstrapperExecutable ?? deltaToolPath(),
            ['make-delta', '--provider', 'bsdiff', '--source', sourcePath, '--target', current.artifactPath, '--output', patchPath, '--json'],
            { stdio: 'pipe' },
        )
        const patchSize = fs.statSync(patchPath).size
        if (patchSize >= current.size * deltaRatioLimit()) {
            fs.rmSync(patchPath, { force: true })
            return []
        }
        return [
            {
                provider: 'bsdiff',
                fromSha256: previous.sha256,
                resultSha256: current.sha256,
                resultSize: current.size,
                artifact: await createVersionedArtifactDescriptor(
                    patchPath,
                    baseUrl,
                    path.join(patchImmutablePath, 'patches', 'bsdiff', previous.sha256.slice(0, 16)),
                ),
            },
        ]
    } finally {
        fs.rmSync(sourcePath, { force: true })
    }
}

function createHostArchive(releaseDir: string, packagedAppRootDir: string, version: string, dist: string): string {
    const { platform } = parseDist(dist)
    const hostDir = path.join(packagedAppRootDir, 'host')
    const archivePath = path.join(releaseDir, `pulsesync-host-${version}-${dist}.zip`)
    writeDirectoryZip(hostDir, archivePath, path.basename(hostDir))
    const executableEntry = hostArchiveExecutablePath(platform)
    if (executableEntry) {
        assertArchiveExecutableMode(archivePath, executableEntry)
    }
    return archivePath
}

function createMacHostBundleArchive(releaseDir: string, packagedRootDir: string, version: string, dist: string): string {
    const appBundle = path.join(packagedRootDir, 'PulseSync.app')
    if (!fs.existsSync(appBundle) || !fs.statSync(appBundle).isDirectory()) {
        throw new Error(`Cannot create macOS host artifact: ${appBundle} is not a directory`)
    }
    const executable = path.join(appBundle, 'Contents', 'MacOS', 'PulseSync')
    const infoPlist = path.join(appBundle, 'Contents', 'Info.plist')
    const bootstrapper = path.join(appBundle, 'Contents', 'Resources', 'bootstrapper', 'pulsesync-bootstrapper')
    for (const required of [executable, infoPlist, bootstrapper]) {
        if (!fs.existsSync(required) || !fs.statSync(required).isFile()) {
            throw new Error(`Cannot create macOS host artifact; required file is missing: ${required}`)
        }
    }
    const archivePath = path.join(releaseDir, `pulsesync-host-bundle-${version}-${dist}.zip`)
    fs.mkdirSync(releaseDir, { recursive: true })
    fs.rmSync(archivePath, { force: true })
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appBundle, archivePath], { stdio: 'pipe' })
    return archivePath
}

function assertModuleName(moduleName: string): void {
    if (!/^[a-z0-9][a-z0-9_-]*$/iu.test(moduleName)) {
        throw new Error(`Invalid module artifact name: ${moduleName}`)
    }
}

type ModuleFile = {
    artifactPath: string
    executable: boolean
    relativePath: string
    sha256: string
    size: number
}

type ModuleArchive = {
    archivePath: string
    contentSha256: string
    diskName: string
    files: ModuleFile[]
    revision: number
    version: string
}

type ComponentArtifactIdentity = Pick<ModuleArchive, 'contentSha256' | 'diskName' | 'revision' | 'version'>

function canReusePublishedComponentArtifact(
    previous: VersionedArtifact | undefined,
    current: ComponentArtifactIdentity,
): previous is VersionedArtifact {
    return (
        previous?.version === current.version &&
        previous.revision === current.revision &&
        previous.diskName === current.diskName &&
        previous.contentSha256 === current.contentSha256
    )
}

function createFileInventory(sourceDir: string, releaseDir: string, artifactPrefix: string, version: string, dist: string): ModuleFile[] {
    const files: ModuleFile[] = []
    const visit = (directory: string): void => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
            const sourcePath = path.join(directory, entry.name)
            if (entry.isDirectory()) {
                visit(sourcePath)
                continue
            }
            if (!entry.isFile()) throw new Error(`Component file inventory does not support links: ${sourcePath}`)
            const relativePath = path.relative(sourceDir, sourcePath).replace(/\\/gu, '/')
            const content = fs.readFileSync(sourcePath)
            const sha256 = crypto.createHash('sha256').update(content).digest('hex')
            const artifactPath = path.join(releaseDir, `${artifactPrefix}-${version}-${sha256.slice(0, 16)}-${dist}.bin`)
            fs.copyFileSync(sourcePath, artifactPath)
            const stat = fs.statSync(sourcePath)
            files.push({
                artifactPath,
                executable: (stat.mode & 0o111) !== 0,
                relativePath,
                sha256,
                size: stat.size,
            })
        }
    }
    visit(sourceDir)
    return files
}

function hashDirectory(directory: string): string {
    const hash = crypto.createHash('sha256')
    const files: Array<{ nativeRelative: string; normalizedRelative: string; path: string }> = []
    const visit = (current: string): void => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const entryPath = path.join(current, entry.name)
            if (entry.isDirectory()) {
                visit(entryPath)
                continue
            }
            const nativeRelative = path.relative(directory, entryPath)
            files.push({ nativeRelative, normalizedRelative: nativeRelative.replace(/\\/gu, '/'), path: entryPath })
        }
    }
    visit(directory)
    files.sort((left, right) => (left.nativeRelative < right.nativeRelative ? -1 : left.nativeRelative > right.nativeRelative ? 1 : 0))
    for (const file of files) {
        hash.update(file.normalizedRelative)
        hash.update('\0')
        hash.update(fs.readFileSync(file.path))
        hash.update('\0')
    }
    return hash.digest('hex')
}

function createModuleArchives(
    releaseDir: string,
    packagedAppRootDir: string,
    coreVersion: string,
    dist: string,
    includeFileInventories: boolean,
    allowlist?: ReadonlySet<string>,
): Record<string, ModuleArchive> {
    const modulesDir = path.join(packagedAppRootDir, 'modules')
    if (!fs.existsSync(modulesDir) || !fs.statSync(modulesDir).isDirectory()) {
        throw new Error(`Cannot create module artifacts: ${modulesDir} is not a directory`)
    }

    const metadata = readRuntimeComponentMetadata(projectRoot)
    if (metadata.desktopCore.version !== coreVersion) {
        throw new Error(`Expected desktop core ${coreVersion}, got ${metadata.desktopCore.version}`)
    }
    const archives: Record<string, ModuleArchive> = {}
    for (const component of Object.values(metadata).sort((left, right) => left.name.localeCompare(right.name))) {
        if (allowlist && !allowlist.has(component.name)) continue
        const moduleName = component.name
        const moduleVersion = component.version
        assertModuleName(moduleName)
        const sourceDir = path.join(modulesDir, componentContainerName(component), component.diskName)
        if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
            throw new Error(`Component payload is missing: ${sourceDir}`)
        }
        const archivePath = path.join(releaseDir, `pulsesync-component-${moduleName}-${moduleVersion}-${dist}.zip`)
        writeDirectoryZip(sourceDir, archivePath, component.diskName)
        archives[moduleName] = {
            archivePath,
            contentSha256: hashDirectory(sourceDir),
            diskName: component.diskName,
            files: includeFileInventories
                ? createFileInventory(sourceDir, releaseDir, `pulsesync-component-file-${moduleName}`, moduleVersion, dist)
                : [],
            revision: component.revision,
            version: moduleVersion,
        }
    }

    if (!Object.keys(archives).length) {
        throw new Error(`Cannot create module artifacts: ${modulesDir} has no module directories`)
    }
    return archives
}

function bootstrapperExecutableName(platform: NodeJS.Platform): string {
    return platform === 'win32' ? 'pulsesync-bootstrapper.exe' : 'pulsesync-bootstrapper'
}

function createBootstrapperArtifact(releaseDir: string, packagedAppRootDir: string, version: string, dist: string): string {
    const { platform } = parseDist(dist)
    const sourcePath =
        platform === 'darwin'
            ? path.join(packagedAppRootDir, 'PulseSync.app', 'Contents', 'Resources', 'bootstrapper', bootstrapperExecutableName(platform))
            : path.join(packagedAppRootDir, 'bootstrapper', bootstrapperExecutableName(platform))
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
        throw new Error(`Cannot create bootstrapper artifact: ${sourcePath} is not a file`)
    }

    const extension = platform === 'win32' ? '.exe' : ''
    const artifactPath = path.join(releaseDir, `pulsesync-bootstrapper-${version}-${dist}${extension}`)
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true })
    fs.rmSync(artifactPath, { force: true })
    fs.copyFileSync(sourcePath, artifactPath)
    if (platform !== 'win32') fs.chmodSync(artifactPath, 0o755)
    return artifactPath
}

function removeStaleBootstrapperArchive(releaseDir: string, version: string, dist: string): void {
    fs.rmSync(path.join(releaseDir, `pulsesync-bootstrapper-${version}-${dist}.zip`), { force: true })
}

function removeStaleNativeModulesArchive(releaseDir: string, version: string, dist: string): void {
    fs.rmSync(path.join(releaseDir, `pulsesync-native-modules-${version}-${dist}.zip`), { force: true })
}

function removeStaleInstallerAppArtifact(releaseDir: string, version: string): void {
    for (const entry of fs.readdirSync(releaseDir, { withFileTypes: true })) {
        if (!entry.isFile()) {
            continue
        }
        const lower = entry.name.toLowerCase()
        if (lower.startsWith(`pulsesync-app-${version.toLowerCase()}-`) && lower.endsWith('.blockmap')) {
            fs.rmSync(path.join(releaseDir, entry.name), { force: true })
        }
    }
}

export async function emitDesktopReleaseManifest(options: EmitDesktopReleaseManifestOptions): Promise<string> {
    const releaseDir = resolveInsideProject(options.releaseDir)
    const packagedAppRootDir = resolveInsideProject(options.packagedAppRootDir)
    const baseUrl = normalizeBaseUrl(options.baseUrl)
    const { platform } = parseDist(options.dist)
    const macosBundle = platform === 'darwin'
    const metadataVersion = Number(options.metadataVersion)
    if (!Number.isSafeInteger(metadataVersion) || metadataVersion <= 0) {
        throw new Error('metadataVersion must be an explicit positive integer')
    }
    const bundleVersion = String(metadataVersion)
    const previousManifestUrl =
        options.previousManifestUrl?.trim() ||
        `${baseUrl}/${macosBundle ? getDesktopHybridReleaseManifestName(options.dist) : getDesktopReleaseManifestName(options.dist)}?_=${Date.now()}`
    const previousManifest = await readPreviousManifest(previousManifestUrl)
    const publishedBootstrapper = getPublishedBootstrapper(previousManifest, options.channel, options.dist)
    if (previousManifest && metadataVersion <= previousManifest.metadataVersion) {
        throw new Error(`metadataVersion must be newer than the published manifest (${previousManifest.metadataVersion}), got ${metadataVersion}`)
    }
    // Persist the exact baseline used for component reuse and revision checks, including first publication.
    fs.mkdirSync(releaseDir, { recursive: true })
    fs.writeFileSync(path.join(releaseDir, `baseline-${options.dist}.json`), `${JSON.stringify(previousManifest)}\n`, 'utf8')
    const previousTarget = previousManifest?.targets[options.dist]
    const includeFileInventories = previousTarget !== undefined && process.env.PULSESYNC_DISABLE_FILE_INVENTORIES?.trim() !== '1'
    const targetHostVersion = options.hostVersion
    if (!semver.valid(targetHostVersion)) throw new Error(`Invalid host version: ${targetHostVersion}`)
    if (previousTarget && (!previousTarget.host?.version || !semver.valid(previousTarget.host.version))) {
        throw new Error(`Published host version is invalid for ${options.dist}`)
    }
    const sameHostVersion = previousTarget?.host.version === targetHostVersion
    const hostSourceDir = macosBundle ? null : path.join(packagedAppRootDir, 'host')
    const hostContentSha256 = hostSourceDir ? hashDirectory(hostSourceDir) : null
    if (sameHostVersion && hostContentSha256) {
        const previousHostContentSha256 = previousTarget?.host.contentSha256
        if (!previousHostContentSha256) {
            throw new Error(`Published host ${targetHostVersion} is missing contentSha256; bump the host version before publishing`)
        }
        if (previousHostContentSha256 !== hostContentSha256) {
            throw new Error(`Host content changed without a host version bump: ${targetHostVersion}`)
        }
    }
    const bootstrapperVersion = readBootstrapperVersion()
    const bootstrapperArtifactPath = createBootstrapperArtifact(releaseDir, packagedAppRootDir, bootstrapperVersion, options.dist)
    const bootstrapperArtifact = await createBootstrapperArtifactDescriptor(
        bootstrapperArtifactPath,
        baseUrl,
        bootstrapperVersion,
        options.dist,
        publishedBootstrapper,
    )
    const hostArtifactPath = macosBundle
        ? createMacHostBundleArchive(releaseDir, packagedAppRootDir, bundleVersion, options.dist)
        : createHostArchive(releaseDir, packagedAppRootDir, targetHostVersion, options.dist)
    const componentRootDir = macosBundle ? path.join(packagedAppRootDir, 'PulseSync.app', 'Contents') : packagedAppRootDir
    const moduleArchivePaths = createModuleArchives(
        releaseDir,
        componentRootDir,
        options.coreVersion,
        options.dist,
        includeFileInventories,
        undefined,
    )
    removeStaleBootstrapperArchive(releaseDir, bootstrapperVersion, options.dist)
    removeStaleNativeModulesArchive(releaseDir, options.coreVersion, options.dist)
    removeStaleInstallerAppArtifact(releaseDir, options.coreVersion)

    const publishedHostArtifact =
        hostSourceDir !== null && previousTarget && sameHostVersion && previousTarget.host.contentSha256 === hostContentSha256
            ? previousTarget.host.artifact
            : null
    if (publishedHostArtifact) {
        await materializePublishedArtifact(publishedHostArtifact, hostArtifactPath, `host ${targetHostVersion}`)
    }
    const hostArtifact = publishedHostArtifact
        ? publishedHostArtifact
        : await createVersionedArtifactDescriptor(
              hostArtifactPath,
              baseUrl,
              macosBundle ? path.join('bundles', bundleVersion, options.dist) : path.join('hosts', targetHostVersion, options.dist),
          )
    const hostInventory =
        hostSourceDir && includeFileInventories
            ? createFileInventory(hostSourceDir, releaseDir, 'pulsesync-host-file', targetHostVersion, options.dist)
            : []
    const hostFiles: VersionedFile[] = []
    for (const file of hostInventory) {
        const previousFile = previousTarget?.host.files?.find(previous => previous.path === file.relativePath)
        hostFiles.push({
            path: file.relativePath,
            sha256: file.sha256,
            size: file.size,
            executable: file.executable,
            artifact: await createVersionedArtifactDescriptor(
                file.artifactPath,
                baseUrl,
                path.join('hosts', targetHostVersion, options.dist, 'files'),
            ),
            patches: await createBsdiffPatch(
                releaseDir,
                baseUrl,
                options.dist,
                `pulsesync-host-patch-bsdiff-${targetHostVersion}`,
                path.join('hosts', targetHostVersion, options.dist),
                file,
                previousFile,
                bootstrapperArtifactPath,
            ),
        })
    }
    const electronAbi = fs.readFileSync(path.join(projectRoot, 'node_modules', 'electron', 'abi_version'), 'utf8').trim()
    if (!/^\d+$/u.test(electronAbi)) throw new Error(`Invalid Electron ABI: ${electronAbi}`)
    const components = Object.fromEntries(
        await Promise.all(
            Object.entries(moduleArchivePaths).map(async ([moduleName, moduleArchive]) => {
                const previousComponent = previousTarget?.components[moduleName]
                if (previousTarget && !sameHostVersion && moduleArchive.revision !== 1) {
                    throw new Error(`Component revision must start at 1 for a new host: ${moduleName}`)
                }
                if (sameHostVersion && previousComponent) {
                    if (
                        !Number.isSafeInteger(previousComponent.revision) ||
                        previousComponent.revision === undefined ||
                        previousComponent.revision <= 0
                    ) {
                        throw new Error(`Published component revision is invalid for ${moduleName}`)
                    }
                    const contentChanged =
                        previousComponent.version !== moduleArchive.version ||
                        previousComponent.diskName !== moduleArchive.diskName ||
                        previousComponent.contentSha256 !== moduleArchive.contentSha256
                    if (moduleArchive.revision < previousComponent.revision) {
                        throw new Error(`Component revision regressed for ${moduleName}`)
                    }
                    if (contentChanged && moduleArchive.revision <= previousComponent.revision) {
                        throw new Error(`Component revision must advance when ${moduleName} content changes`)
                    }
                }
                const reusedComponent = canReusePublishedComponentArtifact(previousComponent, moduleArchive)
                if (reusedComponent) {
                    await materializePublishedArtifact(previousComponent.artifact, moduleArchive.archivePath, `${moduleName} component`)
                }
                const artifact = reusedComponent
                    ? previousComponent.artifact
                    : await createVersionedArtifactDescriptor(
                          moduleArchive.archivePath,
                          baseUrl,
                          path.join('components', moduleName, moduleArchive.version, options.dist),
                      )
                const previousFiles = previousComponent?.files ?? []
                const files: VersionedFile[] = []
                for (const file of moduleArchive.files) {
                    const previousFile = previousFiles.find(previous => previous.path === file.relativePath)
                    files.push({
                        path: file.relativePath,
                        sha256: file.sha256,
                        size: file.size,
                        executable: file.executable,
                        artifact: await createVersionedArtifactDescriptor(
                            file.artifactPath,
                            baseUrl,
                            path.join('components', moduleName, moduleArchive.version, options.dist, 'files'),
                        ),
                        patches: await createBsdiffPatch(
                            releaseDir,
                            baseUrl,
                            options.dist,
                            `pulsesync-component-patch-bsdiff-${moduleName}-${moduleArchive.version}`,
                            path.join('components', moduleName, moduleArchive.version, options.dist),
                            file,
                            previousFile,
                            bootstrapperArtifactPath,
                        ),
                    })
                }
                return [
                    moduleName,
                    {
                        version: moduleArchive.version,
                        revision: moduleArchive.revision,
                        diskName: moduleArchive.diskName,
                        required: true,
                        contentSha256: moduleArchive.contentSha256,
                        ...(includeFileInventories ? { files } : {}),
                        requiresHost: '>=1.0.0 <2.0.0',
                        ...(moduleName === 'pulsesyncNative' ? { electronAbi } : {}),
                        artifact,
                    },
                ]
            }),
        ),
    )
    if (!components.desktopCore) {
        throw new Error('desktopCore component artifact is required')
    }
    const manifest: BootstrapperUpdateManifest = {
        sourceSha: releaseSourceSha(),
        deprecatedVersions: previousManifest?.deprecatedVersions,
        minClientVersion: previousManifest?.minClientVersion,
        schemaVersion: 3,
        metadataVersion,
        channel: options.channel,
        desktopVersion: options.coreVersion,
        bundleVersion,
        desktopApi: DESKTOP_API_VERSION,
        rendererManifestUrl: options.rendererManifestUrl?.trim() || defaultRendererManifestUrl(options.channel),
        targets: {
            [options.dist]: {
                layout: macosBundle ? 'macos-bundle' : 'versioned-components',
                host: {
                    version: targetHostVersion,
                    required: true,
                    ...(hostSourceDir
                        ? {
                              contentSha256: hostContentSha256!,
                              ...(includeFileInventories ? { files: hostFiles } : {}),
                              electronAbi,
                          }
                        : {}),
                    artifact: hostArtifact,
                },
                components: macosBundle ? {} : components,
                ...(!macosBundle && bootstrapperArtifact
                    ? { bootstrapper: { version: bootstrapperVersion, required: true, artifact: bootstrapperArtifact } }
                    : {}),
            },
        },
    }

    const manifestPath = path.join(releaseDir, getDesktopReleaseManifestName(options.dist))
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`, 'utf8')
    if (macosBundle) {
        if (!bootstrapperArtifact) throw new Error('macos-hybrid manifest requires a bootstrapper artifact')
        const hybridManifest: BootstrapperUpdateManifest = {
            sourceSha: manifest.sourceSha,
            deprecatedVersions: previousManifest?.deprecatedVersions,
            minClientVersion: previousManifest?.minClientVersion,
            schemaVersion: 5,
            metadataVersion,
            channel: options.channel,
            desktopVersion: options.coreVersion,
            desktopApi: DESKTOP_API_VERSION,
            rendererManifestUrl: options.rendererManifestUrl?.trim() || defaultRendererManifestUrl(options.channel),
            targets: {
                [options.dist]: {
                    layout: 'macos-hybrid',
                    host: {
                        version: targetHostVersion,
                        bundleVersion,
                        electronAbi,
                        required: true,
                        artifact: hostArtifact,
                    },
                    components,
                    bootstrapper: {
                        version: bootstrapperVersion,
                        required: true,
                        artifact: bootstrapperArtifact,
                    },
                },
            },
        }
        const hybridPath = path.join(releaseDir, getDesktopHybridReleaseManifestName(options.dist))
        fs.writeFileSync(hybridPath, `${JSON.stringify(hybridManifest, null, 4)}\n`, 'utf8')
    }
    return manifestPath
}

export async function emitRuntimeComponentUpdateManifest(options: EmitRuntimeComponentUpdateManifestOptions): Promise<string> {
    const releaseDir = resolveInsideProject(options.releaseDir)
    const componentModuleDir = resolveInsideProject(options.componentModuleDir)
    const baseUrl = normalizeBaseUrl(options.baseUrl)
    const { platform } = parseDist(options.dist)
    const metadataVersion = Number(options.metadataVersion)
    if (!Number.isSafeInteger(metadataVersion) || metadataVersion <= 0) {
        throw new Error('metadataVersion must be an explicit positive integer')
    }

    const previousManifest = await readPreviousManifest(options.previousManifestUrl)
    if (!previousManifest) throw new Error(`Published desktop manifest is required: ${options.previousManifestUrl}`)
    if (previousManifest.channel !== options.channel) {
        throw new Error(`Published desktop manifest channel mismatch: expected ${options.channel}, got ${previousManifest.channel}`)
    }
    if (metadataVersion <= previousManifest.metadataVersion) {
        throw new Error(`metadataVersion must be newer than the published manifest (${previousManifest.metadataVersion}), got ${metadataVersion}`)
    }

    const previousTarget = previousManifest.targets[options.dist]
    const expectedLayout = platform === 'darwin' ? 'macos-hybrid' : 'versioned-components'
    if (!previousTarget || previousTarget.layout !== expectedLayout) {
        throw new Error(`Published manifest does not contain a ${expectedLayout} target for ${options.dist}`)
    }
    const previousComponent = previousTarget.components[options.componentName]
    if (!previousComponent) throw new Error(`Published manifest does not contain ${options.componentName} for ${options.dist}`)

    const component = readRuntimeComponentMetadata(projectRoot)[options.componentName]
    if (!component) throw new Error(`Unknown runtime component: ${options.componentName}`)
    const electronAbi =
        component.name === 'pulsesyncNative'
            ? fs.readFileSync(path.join(projectRoot, 'node_modules', 'electron', 'abi_version'), 'utf8').trim()
            : null
    if (electronAbi && electronAbi !== previousTarget.host.electronAbi) {
        throw new Error(
            `pulsesyncNative Electron ABI ${electronAbi} does not match published host ABI ${previousTarget.host.electronAbi ?? 'missing'}`,
        )
    }
    if (options.expectedVersion && component.version !== options.expectedVersion) {
        throw new Error(`Expected ${options.componentName} ${options.expectedVersion}, got ${component.version}`)
    }
    if (!fs.existsSync(componentModuleDir) || !fs.statSync(componentModuleDir).isDirectory()) {
        throw new Error(`Runtime component module directory does not exist: ${componentModuleDir}`)
    }

    fs.mkdirSync(releaseDir, { recursive: true })
    const archivePath = path.join(releaseDir, `pulsesync-component-${component.name}-${component.version}-${options.dist}.zip`)
    writeDirectoryZip(componentModuleDir, archivePath, component.diskName)
    const contentSha256 = hashDirectory(componentModuleDir)
    const contentChanged =
        previousComponent.version !== component.version ||
        previousComponent.diskName !== component.diskName ||
        previousComponent.contentSha256 !== contentSha256
    if (component.revision < (previousComponent.revision ?? 0)) {
        throw new Error(`${component.name} revision regressed`)
    }
    if (contentChanged && component.revision <= (previousComponent.revision ?? 0)) {
        throw new Error(`${component.name} revision must advance when content changes`)
    }

    const currentComponent: ComponentArtifactIdentity = {
        contentSha256,
        diskName: component.diskName,
        revision: component.revision,
        version: component.version,
    }
    const reusedComponent = canReusePublishedComponentArtifact(previousComponent, currentComponent)
    if (reusedComponent) {
        await materializePublishedArtifact(previousComponent.artifact, archivePath, `${component.name} component`)
    }
    const artifact = reusedComponent
        ? previousComponent.artifact
        : await createVersionedArtifactDescriptor(archivePath, baseUrl, path.join('components', component.name, component.version, options.dist))
    const includeFileInventories = process.env.PULSESYNC_DISABLE_FILE_INVENTORIES?.trim() !== '1'
    const inventory = includeFileInventories
        ? createFileInventory(componentModuleDir, releaseDir, `pulsesync-component-file-${component.name}`, component.version, options.dist)
        : []
    const files: VersionedFile[] = []
    for (const file of inventory) {
        const previousFile = previousComponent.files?.find(candidate => candidate.path === file.relativePath)
        files.push({
            path: file.relativePath,
            sha256: file.sha256,
            size: file.size,
            executable: file.executable,
            artifact: await createVersionedArtifactDescriptor(
                file.artifactPath,
                baseUrl,
                path.join('components', component.name, component.version, options.dist, 'files'),
            ),
            patches: await createBsdiffPatch(
                releaseDir,
                baseUrl,
                options.dist,
                `pulsesync-component-patch-bsdiff-${component.name}-${component.version}`,
                path.join('components', component.name, component.version, options.dist),
                file,
                previousFile,
            ),
        })
    }

    const manifest: BootstrapperUpdateManifest = {
        ...previousManifest,
        sourceSha: releaseSourceSha(),
        metadataVersion,
        desktopVersion: component.name === 'desktopCore' ? component.version : previousManifest.desktopVersion,
        ...(platform === 'darwin' ? { bundleVersion: undefined } : { bundleVersion: String(metadataVersion) }),
        desktopApi: component.name === 'desktopCore' ? DESKTOP_API_VERSION : previousManifest.desktopApi,
        rendererManifestUrl: options.rendererManifestUrl?.trim() || defaultRendererManifestUrl(options.channel),
        targets: {
            ...previousManifest.targets,
            [options.dist]: {
                ...previousTarget,
                components: {
                    ...previousTarget.components,
                    [component.name]: {
                        ...previousComponent,
                        version: component.version,
                        revision: component.revision,
                        diskName: component.diskName,
                        required: true,
                        contentSha256,
                        ...(includeFileInventories ? { files } : {}),
                        requiresHost: previousComponent.requiresHost || '>=1.0.0 <2.0.0',
                        ...(electronAbi ? { electronAbi } : {}),
                        artifact,
                    },
                },
            },
        },
    }

    const manifestPath = path.join(
        releaseDir,
        platform === 'darwin' ? getDesktopHybridReleaseManifestName(options.dist) : getDesktopReleaseManifestName(options.dist),
    )
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`, 'utf8')
    return manifestPath
}

export async function emitDesktopCoreUpdateManifest(options: EmitDesktopCoreUpdateManifestOptions): Promise<string> {
    return emitRuntimeComponentUpdateManifest({
        baseUrl: options.baseUrl,
        channel: options.channel,
        componentModuleDir: options.coreModuleDir,
        componentName: 'desktopCore',
        dist: options.dist,
        expectedVersion: options.coreVersion,
        metadataVersion: options.metadataVersion,
        previousManifestUrl: options.previousManifestUrl,
        releaseDir: options.releaseDir,
        rendererManifestUrl: options.rendererManifestUrl,
    })
}

export async function emitBootstrapperUpdateManifest(options: EmitBootstrapperUpdateManifestOptions): Promise<string> {
    const releaseDir = resolveInsideProject(options.releaseDir)
    const executable = resolveInsideProject(options.bootstrapperExecutable)
    const baseUrl = normalizeBaseUrl(options.baseUrl)
    const { platform } = parseDist(options.dist)
    const metadataVersion = Number(options.metadataVersion)
    if (!Number.isSafeInteger(metadataVersion) || metadataVersion <= 0) {
        throw new Error('metadataVersion must be an explicit positive integer')
    }
    const previousManifest = await readPreviousManifest(options.previousManifestUrl)
    if (!previousManifest) throw new Error(`Published desktop manifest is required: ${options.previousManifestUrl}`)
    if (previousManifest.channel !== options.channel) {
        throw new Error(`Published desktop manifest channel mismatch: expected ${options.channel}, got ${previousManifest.channel}`)
    }
    if (metadataVersion <= previousManifest.metadataVersion) {
        throw new Error(`metadataVersion must be newer than the published manifest (${previousManifest.metadataVersion}), got ${metadataVersion}`)
    }

    const previousTarget = previousManifest.targets[options.dist]
    const expectedLayout = platform === 'darwin' ? 'macos-hybrid' : 'versioned-components'
    if (!previousTarget || previousTarget.layout !== expectedLayout) {
        throw new Error(`Published manifest does not contain a ${expectedLayout} target for ${options.dist}`)
    }
    if (!previousTarget.bootstrapper) throw new Error(`Published manifest does not contain bootstrapper for ${options.dist}`)
    if (!fs.existsSync(executable) || !fs.statSync(executable).isFile()) {
        throw new Error(`Bootstrapper executable does not exist: ${executable}`)
    }

    const version = readBootstrapperVersion()
    fs.mkdirSync(releaseDir, { recursive: true })
    const extension = platform === 'win32' ? '.exe' : ''
    const artifactPath = path.join(releaseDir, `pulsesync-bootstrapper-${version}-${options.dist}${extension}`)
    fs.copyFileSync(executable, artifactPath)
    const artifact = await createBootstrapperArtifactDescriptor(
        artifactPath,
        baseUrl,
        version,
        options.dist,
        getPublishedBootstrapper(previousManifest, options.channel, options.dist),
    )

    const manifest: BootstrapperUpdateManifest = {
        ...previousManifest,
        sourceSha: releaseSourceSha(),
        metadataVersion,
        ...(platform === 'darwin' ? { bundleVersion: undefined } : { bundleVersion: String(metadataVersion) }),
        rendererManifestUrl: defaultRendererManifestUrl(options.channel),
        targets: {
            ...previousManifest.targets,
            [options.dist]: {
                ...previousTarget,
                bootstrapper: {
                    version,
                    required: true,
                    artifact,
                },
            },
        },
    }
    const manifestPath = path.join(
        releaseDir,
        platform === 'darwin' ? getDesktopHybridReleaseManifestName(options.dist) : getDesktopReleaseManifestName(options.dist),
    )
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`, 'utf8')
    return manifestPath
}

function resolveBaseUrl(args: string[], channel: string): string {
    const explicitBaseUrl = readArgValue(args, '--base-url')
    if (explicitBaseUrl) return explicitBaseUrl

    const s3Url = process.env.S3_URL?.trim()
    if (!s3Url) {
        throw new Error('--base-url is required when S3_URL is not set')
    }

    return `${s3Url.replace(/\/+$/u, '')}/builds/app/${channel}`
}

async function main(): Promise<void> {
    const args = process.argv.slice(2)
    const channel = readArgValue(args, '--channel')
    const dist = readArgValue(args, '--dist')
    const coreVersion = readArgValue(args, '--core-version')
    const hostVersion = readArgValue(args, '--host-version')
    const packagedAppRootDir = readArgValue(args, '--packaged-app-root-dir')

    if (!channel || !dist || !coreVersion || !hostVersion || !packagedAppRootDir) {
        throw new Error(
            'Usage: tsx scripts/desktop-release-manifest.ts --channel <name> --dist <platform-arch> --core-version <version> --host-version <version> --metadata-version <number> --packaged-app-root-dir <path> [--release-dir release] [--base-url https://...]',
        )
    }

    const manifestPath = await emitDesktopReleaseManifest({
        baseUrl: resolveBaseUrl(args, channel),
        channel,
        dist,
        packagedAppRootDir,
        releaseDir: readArgValue(args, '--release-dir') || 'release',
        rendererManifestUrl: readArgValue(args, '--renderer-manifest-url') || process.env.PULSESYNC_REMOTE_RENDERER_MANIFEST_URL,
        coreVersion,
        hostVersion,
        metadataVersion: readArgValue(args, '--metadata-version') || process.env.DESKTOP_METADATA_VERSION,
        previousManifestUrl: readArgValue(args, '--previous-manifest-url') || process.env.DESKTOP_PREVIOUS_MANIFEST_URL,
    })
    console.log(`PulseSync desktop release manifest generated: ${manifestPath}`)
}

const isDirectRun = process.argv[1] != null && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectRun) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
    })
}
