import 'dotenv/config'

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import semver from 'semver'
import { build as viteBuild } from 'vite'

import { signRuntimeBinaries } from './code-signing.js'
import { componentContainerName, readRuntimeComponentMetadata, requireDesktopCoreDist } from './component-layout.js'
import { emitRuntimeComponentUpdateManifest, getDesktopHybridReleaseManifestName, getDesktopReleaseManifestName } from './desktop-release-manifest.js'
import { fetchWithRetry } from './network-retry.js'
import { publishToS3 } from './s3-upload.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const DEFAULT_REPOSITORY = 'PulseSync-LLC/PulseSync-client'
const DEFAULT_S3_URL = 'https://s3.pulsesync.dev'
const COMPONENTS = ['desktopCore', 'artifactWorker', 'pulsesyncNative', 'bootstrapper'] as const
type RuntimeComponentName = (typeof COMPONENTS)[number]

function argValue(args: string[], flag: string): string | null {
    const index = args.indexOf(flag)
    return index === -1 ? null : args[index + 1] || null
}

function requiredArg(args: string[], flag: string): string {
    const value = argValue(args, flag)
    if (!value) throw new Error(`${flag} is required`)
    return value
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; quiet?: boolean } = {}): void {
    const result = spawnSync(command, args, {
        cwd: options.cwd || projectRoot,
        env: { ...process.env, ...options.env },
        stdio: options.quiet ? 'pipe' : 'inherit',
        windowsHide: true,
    })
    if (result.status !== 0) {
        const detail = options.quiet
            ? Buffer.concat([result.stdout || Buffer.alloc(0), result.stderr || Buffer.alloc(0)])
                  .toString('utf8')
                  .trim()
            : ''
        throw new Error(`${command} failed with exit code ${result.status ?? 'unknown'}${detail ? `: ${detail}` : ''}`)
    }
}

function commandOutput(command: string, args: string[]): string {
    const result = spawnSync(command, args, {
        cwd: projectRoot,
        encoding: 'utf8',
        env: process.env,
        windowsHide: true,
    })
    if (result.status !== 0) {
        throw new Error(`${command} failed with exit code ${result.status ?? 'unknown'}: ${(result.stderr || result.stdout).trim()}`)
    }
    return result.stdout.trim()
}

function tsxArgs(script: string, args: string[]): string[] {
    return [path.join(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), script, ...args]
}

function getDist(): string {
    return process.platform === 'darwin' ? 'darwin-universal' : `${process.platform}-${process.arch}`
}

function manifestName(dist: string): string {
    return dist.startsWith('darwin-') ? getDesktopHybridReleaseManifestName(dist) : getDesktopReleaseManifestName(dist)
}

async function readManifest(url: string): Promise<any> {
    const separator = url.includes('?') ? '&' : '?'
    const response = await fetchWithRetry(
        `${url}${separator}_=${Date.now()}`,
        { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } },
        { label: 'runtime component manifest' },
    )
    if (!response.ok) throw new Error(`Cannot read published manifest (${response.status}): ${url}`)
    const value = (await response.json()) as any
    if (!value || typeof value !== 'object' || !value.targets || typeof value.targets !== 'object') {
        throw new Error(`Published manifest is invalid: ${url}`)
    }
    return value
}

function copyFileIntoModule(source: string, moduleDir: string, fileName = path.basename(source)): void {
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error(`Built component file is missing: ${source}`)
    fs.mkdirSync(moduleDir, { recursive: true })
    fs.copyFileSync(source, path.join(moduleDir, fileName))
}

async function buildArtifactWorker(moduleDir: string): Promise<void> {
    await viteBuild({
        configFile: path.join(projectRoot, 'vite.worker.config.ts'),
        mode: 'production',
    })
    copyFileIntoModule(path.join(projectRoot, '.vite', 'worker', 'artifactWorker.cjs'), moduleDir)
}

function buildPulsesyncNative(moduleDir: string): void {
    const nativeRoot = path.join(projectRoot, 'nativeModules', 'pulsesyncNative')
    const yarnCommand = process.platform === 'win32' ? 'yarn.cmd' : 'yarn'
    run(yarnCommand, ['build', ...(process.platform === 'darwin' ? ['--universal'] : [])], { cwd: nativeRoot })
    const binary = path.join(nativeRoot, 'build', 'Release', 'pulsesyncNative.node')
    if (process.platform === 'darwin') {
        for (const arch of ['x86_64', 'arm64']) {
            run('/usr/bin/lipo', [binary, '-verify_arch', arch])
        }
    }
    copyFileIntoModule(binary, moduleDir)
    signRuntimeBinaries(moduleDir)
}

function restoreFiles(snapshots: Map<string, Buffer>): void {
    for (const [file, contents] of snapshots) fs.writeFileSync(file, contents)
}

function buildDesktopCore(channel: string, metadataVersion: string, targetDist?: string): string {
    const trackedFiles = [path.join(projectRoot, 'packages', 'desktop-core', 'package.json'), path.join(projectRoot, 'src', 'common', 'appConfig.ts')]
    const snapshots = new Map(trackedFiles.map(file => [file, fs.readFileSync(file)]))
    try {
        run(
            process.execPath,
            tsxArgs('scripts/build.ts', ['--core', '--publish', channel, '--debug', ...(targetDist ? ['--dist', targetDist] : [])]),
            {
                env: { DESKTOP_METADATA_VERSION: metadataVersion },
            },
        )
    } finally {
        restoreFiles(snapshots)
    }
    return path.join(projectRoot, 'release', 'desktop-core')
}

function buildBootstrapper(channel: string, dist: string, metadataVersion: string): string {
    run(process.execPath, tsxArgs('scripts/bootstrapper/build.ts', ['publish', '--channel', channel, '--dist', dist]), {
        env: { DESKTOP_METADATA_VERSION: metadataVersion },
    })
    return path.join(projectRoot, 'release', 'bootstrapper')
}

async function buildAuxiliaryComponent(
    componentName: 'artifactWorker' | 'pulsesyncNative',
    channel: string,
    dist: string,
    metadataVersion: string,
    baseUrl: string,
): Promise<string> {
    const publishedManifestUrl = `${baseUrl}/${manifestName(dist)}`
    const previousManifest = await readManifest(publishedManifestUrl)
    const previousTarget = previousManifest.targets[dist]
    if (!previousTarget) throw new Error(`Published manifest has no target: ${dist}`)
    const previousComponent = previousTarget.components?.[componentName]
    const previousRevision = previousComponent?.revision
    if (!Number.isSafeInteger(previousRevision) || previousRevision <= 0) {
        throw new Error(`Published ${componentName} revision is invalid for ${dist}`)
    }
    process.env.PULSESYNC_COMPONENT_REVISIONS = JSON.stringify({ [componentName]: previousRevision + 1 })
    const component = readRuntimeComponentMetadata(projectRoot)[componentName]
    const outputRoot = path.join(projectRoot, 'out', 'runtime-component', dist, componentName)
    const moduleDir = path.join(outputRoot, componentContainerName(component), component.diskName)
    const releaseDir = path.join(projectRoot, 'release', 'runtime-component', dist)
    fs.rmSync(outputRoot, { force: true, recursive: true })
    fs.rmSync(releaseDir, { force: true, recursive: true })
    if (componentName === 'artifactWorker') await buildArtifactWorker(moduleDir)
    else buildPulsesyncNative(moduleDir)

    run(process.execPath, tsxArgs('scripts/bootstrapper/build.ts', ['build']))
    const generatedManifest = await emitRuntimeComponentUpdateManifest({
        baseUrl,
        channel,
        componentModuleDir: moduleDir,
        componentName,
        dist,
        metadataVersion,
        previousManifestUrl: publishedManifestUrl,
        releaseDir,
    })
    if (process.env.PULSESYNC_DEFER_S3_PUBLISH !== '1') {
        await publishToS3(channel, releaseDir, previousManifest.desktopVersion, { keepRecentVersions: null })
    }
    return path.dirname(generatedManifest)
}

function selectedDescriptor(manifest: any, dist: string, component: RuntimeComponentName): any {
    const target = manifest.targets?.[dist]
    if (!target) throw new Error(`Generated manifest has no target: ${dist}`)
    const descriptor = component === 'bootstrapper' ? target.bootstrapper : target.components?.[component]
    if (!descriptor?.artifact?.url) throw new Error(`Generated manifest has no ${component} artifact for ${dist}`)
    return descriptor
}

function releaseAssetFromDescriptor(releaseDir: string, descriptor: any): string {
    const fileName = decodeURIComponent(new URL(descriptor.artifact.url).pathname.split('/').filter(Boolean).at(-1) || '')
    const candidate = path.join(releaseDir, fileName)
    if (!fileName || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
        throw new Error(`Generated component archive is missing: ${candidate}`)
    }
    return candidate
}

function publishGitHub(repository: string, tag: string, channel: string, targetRoot: string): void {
    const gh = process.platform === 'win32' ? 'gh.exe' : 'gh'
    const existingTags = JSON.parse(commandOutput(gh, ['api', `repos/${repository}/git/matching-refs/tags/`])) as Array<{ ref: string }>
    const normalizedTag = tag.replace(/^v/u, '')
    if (existingTags.some(item => [`refs/tags/${normalizedTag}`, `refs/tags/v${normalizedTag}`].includes(item.ref))) {
        throw new Error(`GitHub tag already exists: ${tag}`)
    }
    const targetCommit = process.env.GITHUB_SHA?.trim() || commandOutput('git', ['rev-parse', 'HEAD'])
    const createArgs = ['release', 'create', tag, '--repo', repository, '--title', tag, '--notes', '', '--latest=false', '--target', targetCommit]
    if (channel !== 'beta') createArgs.push('--prerelease')
    run(gh, [...createArgs, ...fs.readdirSync(targetRoot).map(name => path.join(targetRoot, name))])
}

async function main(): Promise<void> {
    const args = process.argv.slice(2)
    const component = requiredArg(args, '--component') as RuntimeComponentName
    const channel = requiredArg(args, '--channel').toLowerCase()
    const repository = argValue(args, '--repository') || DEFAULT_REPOSITORY
    const metadataVersion = argValue(args, '--metadata-version') || process.env.DESKTOP_METADATA_VERSION?.trim() || String(Date.now())
    const parsedMetadataVersion = Number(metadataVersion)
    if (!COMPONENTS.includes(component)) throw new Error(`Unsupported runtime component: ${component}`)
    if (args.includes('--dist') && component !== 'desktopCore') throw new Error('--dist is only supported for desktopCore')
    const targetDist = args.includes('--dist') ? requireDesktopCoreDist(argValue(args, '--dist')) : undefined
    const dist = targetDist ?? getDist()
    if (!['beta', 'dev'].includes(channel)) throw new Error(`Unsupported update channel: ${channel}`)
    if (!/^\d+$/u.test(metadataVersion) || !Number.isSafeInteger(parsedMetadataVersion) || parsedMetadataVersion <= 0) {
        throw new Error(`Invalid metadata version: ${metadataVersion}`)
    }
    const tag = requiredArg(args, '--github-tag')
    const version = tag.replace(/^v/u, '')
    const parsedVersion = semver.parse(version)
    const prerelease = parsedVersion?.prerelease ?? []
    const isNumberedChannelTag = prerelease.length === 2 && prerelease[0] === channel && typeof prerelease[1] === 'number'
    const isReusedBetaBootstrapperTag =
        args.includes('--reuse-latest') && component === 'bootstrapper' && channel === 'beta' && prerelease.length === 1 && prerelease[0] === 'beta'
    if (!parsedVersion || parsedVersion.version !== version || !(isNumberedChannelTag || isReusedBetaBootstrapperTag)) {
        throw new Error(`Expected an ordinary ${channel} release tag, got ${tag}`)
    }
    if (component === 'desktopCore') {
        if (process.env.BUILD_VERSION && process.env.BUILD_VERSION !== version) throw new Error('BUILD_VERSION must match the GitHub release tag')
        process.env.BUILD_VERSION = version
    }
    const deferS3 = process.env.PULSESYNC_DEFER_S3_PUBLISH === '1'
    process.env.PULSESYNC_DEFER_S3_PUBLISH = '1'
    run(
        process.execPath,
        tsxArgs(path.join(projectRoot, 'scripts', 'github-release-runtime.ts'), [
            'check-component-base',
            ...(args.includes('--reuse-latest') ? ['--reuse-latest'] : []),
            '--repository',
            repository,
            '--tag',
            tag,
            '--channel',
            channel,
            '--dist',
            dist,
        ]),
    )

    const baseUrl = `${(process.env.S3_URL?.trim() || DEFAULT_S3_URL).replace(/\/+$/u, '')}/builds/app/${channel}`
    const previousS3Manifest = await readManifest(`${baseUrl}/${manifestName(dist)}`)
    let releaseDir: string
    if (component === 'artifactWorker' || component === 'pulsesyncNative') {
        run('cargo', ['build', '--manifest-path', path.join(projectRoot, 'packages', 'bootstrapper', 'Cargo.toml')])
    }
    if (component === 'desktopCore') releaseDir = buildDesktopCore(channel, metadataVersion, targetDist)
    else if (component === 'bootstrapper') releaseDir = buildBootstrapper(channel, dist, metadataVersion)
    else releaseDir = await buildAuxiliaryComponent(component, channel, dist, metadataVersion, baseUrl)

    const generatedManifestFile = path.join(releaseDir, manifestName(dist))
    const generatedManifest = JSON.parse(fs.readFileSync(generatedManifestFile, 'utf8')) as any
    const descriptor = selectedDescriptor(generatedManifest, dist, component)
    const sourceAsset = releaseAssetFromDescriptor(releaseDir, descriptor)
    const githubTarget = path.join(projectRoot, 'out', 'component-github-release', dist)
    run(
        process.execPath,
        tsxArgs(path.join(projectRoot, 'scripts', 'github-release-runtime.ts'), [
            'prepare-component',
            ...(args.includes('--reuse-latest') ? ['--reuse-latest'] : []),
            '--source-manifest',
            generatedManifestFile,
            '--source-asset',
            sourceAsset,
            '--target',
            githubTarget,
            '--repository',
            repository,
            '--tag',
            tag,
            '--channel',
            channel,
            '--dist',
            dist,
            '--component',
            component,
        ]),
    )

    const s3Target = path.join(projectRoot, 'out', 'component-s3-release', dist)
    fs.rmSync(s3Target, { force: true, recursive: true })
    fs.cpSync(releaseDir, s3Target, { recursive: true })
    if (deferS3) fs.writeFileSync(path.join(s3Target, `baseline-${dist}.json`), `${JSON.stringify(previousS3Manifest)}\n`)
    if (args.includes('--publish-github')) publishGitHub(repository, tag, channel, githubTarget)
    if (!deferS3) await publishToS3(channel, s3Target, generatedManifest.desktopVersion, { keepRecentVersions: null })
    console.log(`Runtime component prepared: ${component} (${channel}/${dist})`)
    console.log(`GitHub tag: ${tag}`)
    console.log(`GitHub assets: ${githubTarget}`)
    if (!args.includes('--publish-github')) {
        console.log(
            `Upload manually: gh release create ${tag} --repo ${repository} ${channel === 'beta' ? '' : '--prerelease '}"${githubTarget}${path.sep}*"`,
        )
    }
}

main().catch(error => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
})
