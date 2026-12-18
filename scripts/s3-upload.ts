import 'dotenv/config'

import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateMultipartUploadCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
    UploadPartCommand,
} from '@aws-sdk/client-s3'
import chalk from 'chalk'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

import { fetchWithRetry, isTransientNetworkError, retryNetworkOperation } from './network-retry.js'
import { rendererEntries, type RendererManifest } from './renderer/manifest.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const S3_MULTIPART_MIN_PART_SIZE = 5 * 1024 * 1024
const S3_MULTIPART_DEFAULT_THRESHOLD = 16 * 1024 * 1024
const S3_MULTIPART_DEFAULT_PART_SIZE = 8 * 1024 * 1024
const S3_MULTIPART_DEFAULT_CONCURRENCY = 4
const S3_DEFAULT_MAX_ATTEMPTS = 8
const S3_RETRYABLE_ERROR_NAMES = new Set([
    'InternalError',
    'OperationAborted',
    'RequestTimeout',
    'RequestTimeoutException',
    'SlowDown',
    'Throttling',
    'ThrottlingException',
    'TooManyRequestsException',
])
const REMOTE_RENDERER_RETAIN_VERSIONS = 5

enum LogLevel {
    INFO = 'INFO',
    SUCCESS = 'SUCCESS',
    WARN = 'WARN',
    ERROR = 'ERROR',
}

type UploadHeaders = {
    CacheControl?: string
    ContentType?: string
}

type UploadFileOptions = {
    immutable?: boolean
    skipIfUnchanged?: boolean
    metadata?: Record<string, string>
}

export type RemoteRendererPublishPlan = {
    artifactSha256: string
    buildNumber: string
    filesBeforePointers: string[]
    manifestPath: string
    publicEntrypointPath: string
}

const CONTENT_TYPES_BY_EXTENSION: Record<string, string> = {
    '.css': 'text/css; charset=utf-8',
    '.deb': 'application/vnd.debian.binary-package',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.otf': 'font/otf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ttf': 'font/ttf',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.yml': 'text/yaml; charset=utf-8',
}

function log(level: LogLevel, message: string): void {
    const ts = new Date().toLocaleString()
    const tag = {
        [LogLevel.INFO]: chalk.blue('[INFO] '),
        [LogLevel.SUCCESS]: chalk.green('[SUCCESS]'),
        [LogLevel.WARN]: chalk.yellow('[WARN] '),
        [LogLevel.ERROR]: chalk.red('[ERROR]'),
    }[level]
    const out = `${chalk.gray(ts)} ${tag} ${message}`
    if (level === LogLevel.ERROR) console.error(out)
    else console.log(out)
}

function getS3RetryOptions(label: string) {
    return {
        label,
        attempts: parsePositiveInteger(process.env.S3_MAX_ATTEMPTS, S3_DEFAULT_MAX_ATTEMPTS),
        baseDelayMs: 1_000,
        maxDelayMs: 30_000,
        shouldRetry: (error: unknown) => isTransientNetworkError(error) || (error instanceof Error && S3_RETRYABLE_ERROR_NAMES.has(error.name)),
    }
}

export function createS3Client(): S3Client {
    const bucket = process.env.S3_BUCKET
    if (!bucket) {
        log(LogLevel.ERROR, 'S3_BUCKET is not set in env')
        process.exit(1)
    }
    const client = new S3Client({
        region: process.env.S3_REGION,
        credentials: {
            accessKeyId: process.env.S3_ACCESS_KEY_ID!,
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
        },
        endpoint: process.env.S3_ENDPOINT,
        forcePathStyle: true,
        maxAttempts: 1,
    })
    client.middlewareStack.add(
        (next, context) => async args => {
            const input = args.input as { Body?: unknown; Key?: string; PartNumber?: number; Prefix?: string }
            // Streaming PUT retries recreate the stream in uploadFileToS3.
            if (input.Body instanceof fs.ReadStream) return next(args)

            const target = input.Key ?? input.Prefix
            const part = input.PartNumber === undefined ? '' : ` part=${input.PartNumber}`
            const label = `S3 ${context.commandName}${part}${target ? ` ${target}` : ''}`
            return retryNetworkOperation(() => next(args), getS3RetryOptions(label))
        },
        { name: 'publishS3Retry', step: 'initialize' },
    )
    return client
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(value ?? '', 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function getMultipartUploadConfig() {
    const threshold = parsePositiveInteger(process.env.S3_MULTIPART_THRESHOLD, S3_MULTIPART_DEFAULT_THRESHOLD)
    const requestedPartSize = parsePositiveInteger(process.env.S3_MULTIPART_PART_SIZE, S3_MULTIPART_DEFAULT_PART_SIZE)
    const partSize = Math.max(requestedPartSize, S3_MULTIPART_MIN_PART_SIZE)
    const concurrency = Math.max(1, parsePositiveInteger(process.env.S3_MULTIPART_CONCURRENCY, S3_MULTIPART_DEFAULT_CONCURRENCY))

    return { threshold, partSize, concurrency }
}

async function readFileChunk(filePath: string, start: number, length: number): Promise<Buffer> {
    const handle = await fs.promises.open(filePath, 'r')
    try {
        const buffer = Buffer.allocUnsafe(length)
        const { bytesRead } = await handle.read(buffer, 0, length, start)
        return bytesRead === length ? buffer : buffer.subarray(0, bytesRead)
    } finally {
        await handle.close()
    }
}

function walkFiles(dir: string): string[] {
    return fs.readdirSync(dir).flatMap(name => {
        const full = path.join(dir, name)
        return fs.statSync(full).isDirectory() ? walkFiles(full) : [full]
    })
}

function isLegacyUpdaterArtifact(filePath: string): boolean {
    const fileName = path.basename(filePath).toLowerCase()
    return fileName === 'download.json' || fileName.startsWith('latest') || fileName.endsWith('.blockmap')
}

function isLegacyUpdateBridgeMetadata(filePath: string): boolean {
    const fileName = path.basename(filePath).toLowerCase()
    return fileName === 'download.json' || fileName === 'latest.yml' || fileName === 'latest-linux.yml'
}

export async function hashFileSha256(filePath: string): Promise<string> {
    return await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256')
        const stream = fs.createReadStream(filePath)
        stream.on('data', chunk => hash.update(chunk))
        stream.on('error', reject)
        stream.on('end', () => resolve(hash.digest('hex')))
    })
}

function isDesktopReleaseManifestFile(filePath: string): boolean {
    return /^desktop-update-[a-z0-9_-]+\.json$/iu.test(path.basename(filePath))
}

function getContentType(filePath: string): string | undefined {
    return CONTENT_TYPES_BY_EXTENSION[path.extname(filePath).toLowerCase()]
}

function getRemoteRendererUploadHeaders(relativePath: string, filePath: string): UploadHeaders {
    const normalizedPath = relativePath.replace(/\\/g, '/')
    const contentType = getContentType(filePath)
    const cacheControl =
        normalizedPath === 'desktop/manifest.json'
            ? 'no-store, no-cache, must-revalidate, max-age=0'
            : normalizedPath.startsWith('versions/')
              ? 'public, max-age=31536000, immutable'
              : 'public, max-age=3600'

    return {
        ...(contentType ? { ContentType: contentType } : {}),
        CacheControl: cacheControl,
    }
}

function getRemoteRendererPointerUploadHeaders(filePath: string): UploadHeaders {
    return {
        ...(getContentType(filePath) ? { ContentType: getContentType(filePath) } : {}),
        CacheControl: 'no-store, no-cache, must-revalidate, max-age=0',
    }
}

function getDesktopUpdateUploadHeaders(filePath: string): UploadHeaders | undefined {
    if (!isDesktopReleaseManifestFile(filePath) && !isLegacyUpdateBridgeMetadata(filePath)) {
        return undefined
    }

    return {
        ...(getContentType(filePath) ? { ContentType: getContentType(filePath) } : {}),
        CacheControl: 'no-store, no-cache, must-revalidate, max-age=0',
    }
}

function getLatestAliasUploadHeaders(filePath: string): UploadHeaders {
    return {
        ...(getContentType(filePath) ? { ContentType: getContentType(filePath) } : {}),
        CacheControl: 'no-store, no-cache, must-revalidate, max-age=0',
    }
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function normalizeLinuxPackageArch(arch: string): string {
    const normalizedArch = arch.toLowerCase()
    if (normalizedArch === 'amd64' || normalizedArch === 'x86_64') return 'x64'
    if (normalizedArch === 'aarch64') return 'arm64'
    return normalizedArch
}

async function immutablePublishPath(filePath: string, prefix: string): Promise<string> {
    const sha256 = await hashFileSha256(filePath)
    return `${prefix}/${sha256.slice(0, 16)}/${path.basename(filePath)}`
}

export async function resolveStructuredPublishPath(filePath: string, version?: string): Promise<string> {
    const fileName = path.basename(filePath)
    if (isDesktopReleaseManifestFile(filePath)) {
        return fileName
    }
    if (!version) {
        return fileName
    }

    const escapedVersion = escapeRegExp(version)
    const hostMatch = /^pulsesync-host-(.+)-((?:win32|linux)-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (hostMatch) {
        const [, hostVersion, dist] = hostMatch
        return await immutablePublishPath(filePath, `hosts/${hostVersion}/${dist}`)
    }

    const hostFileMatch = /^pulsesync-host-file-(.+)-([a-f0-9]{16})-((?:win32|linux)-[a-z0-9_-]+)\.bin$/iu.exec(fileName)
    if (hostFileMatch) {
        const [, hostVersion, , dist] = hostFileMatch
        return await immutablePublishPath(filePath, `hosts/${hostVersion}/${dist}/files`)
    }

    const hostPatchMatch = /^pulsesync-host-patch-bsdiff-(.+)-([a-f0-9]{16})-([a-f0-9]{16})-((?:win32|linux)-[a-z0-9_-]+)\.patch$/iu.exec(fileName)
    if (hostPatchMatch) {
        const [, hostVersion, fromSha, , dist] = hostPatchMatch
        return await immutablePublishPath(filePath, `hosts/${hostVersion}/${dist}/patches/bsdiff/${fromSha}`)
    }

    const macosHostMatch = /^pulsesync-host-bundle-(.+)-(darwin-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (macosHostMatch) {
        const [, bundleVersion, dist] = macosHostMatch
        return await immutablePublishPath(filePath, `bundles/${bundleVersion}/${dist}`)
    }

    const bootstrapperMatch = /^pulsesync-bootstrapper-(.+)-((?:win32|darwin|linux)-[a-z0-9_-]+)(?:\.exe)?$/iu.exec(fileName)
    if (bootstrapperMatch) {
        const [, bootstrapperVersion, dist] = bootstrapperMatch
        return await immutablePublishPath(filePath, `components/bootstrapper/${bootstrapperVersion}/${dist}`)
    }

    const componentFileMatch = /^pulsesync-component-file-([a-z0-9_]+)-(.+)-([a-f0-9]{16})-((?:win32|darwin|linux)-[a-z0-9_-]+)\.bin$/iu.exec(
        fileName,
    )
    if (componentFileMatch) {
        const [, moduleName, componentVersion, , dist] = componentFileMatch
        return await immutablePublishPath(filePath, `components/${moduleName}/${componentVersion}/${dist}/files`)
    }

    const componentPatchMatch =
        /^pulsesync-component-patch-bsdiff-([a-z0-9_]+)-(.+)-([a-f0-9]{16})-([a-f0-9]{16})-((?:win32|darwin|linux)-[a-z0-9_-]+)\.patch$/iu.exec(
            fileName,
        )
    if (componentPatchMatch) {
        const [, moduleName, componentVersion, fromSha, , dist] = componentPatchMatch
        return await immutablePublishPath(filePath, `components/${moduleName}/${componentVersion}/${dist}/patches/bsdiff/${fromSha}`)
    }

    const componentMatch = /^pulsesync-component-([a-z0-9_]+)-(.+)-((?:win32|darwin|linux)-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (componentMatch) {
        const [, moduleName, componentVersion, dist] = componentMatch
        return await immutablePublishPath(filePath, `components/${moduleName}/${componentVersion}/${dist}`)
    }

    const moduleMatch = new RegExp(`^pulsesync-module-([a-z0-9_-]+)-${escapedVersion}-([a-z0-9_-]+)\\.zip$`, 'iu').exec(fileName)
    if (moduleMatch) {
        const [, moduleName, dist] = moduleMatch
        const sha256 = await hashFileSha256(filePath)
        const componentVersion = moduleName === 'desktopCore' ? version : sha256.slice(0, 16)
        return `components/${moduleName}/${componentVersion}/${dist}/${sha256.slice(0, 16)}/${fileName}`
    }

    const setupMatch = new RegExp(`^pulsesync-app-${escapedVersion}-([a-z0-9_-]+)\\.exe(?:\\.blockmap)?$`, 'iu').exec(fileName)
    if (setupMatch) {
        const arch = setupMatch[1].toLowerCase()
        return await immutablePublishPath(filePath, `setups/${version}/win32-${arch}`)
    }

    const macSetupMatch = new RegExp(`^pulsesync-app-${escapedVersion}-([a-z0-9_-]+)\\.dmg$`, 'iu').exec(fileName)
    if (macSetupMatch) {
        const arch = macSetupMatch[1].toLowerCase()
        return await immutablePublishPath(filePath, `setups/${version}/darwin-${arch}`)
    }

    const linuxSetupMatch = new RegExp(`^pulsesync-app-${escapedVersion}-([a-z0-9_-]+)\\.deb$`, 'iu').exec(fileName)
    if (linuxSetupMatch) {
        const arch = normalizeLinuxPackageArch(linuxSetupMatch[1])
        return await immutablePublishPath(filePath, `setups/${version}/linux-${arch}`)
    }

    return fileName
}

function resolveLatestAliasPublishPath(filePath: string, version?: string): string | null {
    if (!version) {
        return null
    }

    const fileName = path.basename(filePath)
    const escapedVersion = escapeRegExp(version)
    const setupMatch = new RegExp(`^pulsesync-app-${escapedVersion}-([a-z0-9_-]+)\\.exe$`, 'iu').exec(fileName)
    if (setupMatch) {
        const arch = setupMatch[1].toLowerCase()
        return `latest/win32-${arch}/PulseSyncSetup.exe`
    }

    const macSetupMatch = new RegExp(`^pulsesync-app-${escapedVersion}-([a-z0-9_-]+)\\.dmg$`, 'iu').exec(fileName)
    if (macSetupMatch) {
        const arch = macSetupMatch[1].toLowerCase()
        return `latest/darwin-${arch}/PulseSync.dmg`
    }

    const linuxSetupMatch = new RegExp(`^pulsesync-app-${escapedVersion}-([a-z0-9_-]+)\\.deb$`, 'iu').exec(fileName)
    if (linuxSetupMatch) {
        const arch = normalizeLinuxPackageArch(linuxSetupMatch[1])
        return `latest/linux-${arch}/PulseSync.deb`
    }

    return null
}

const STRUCTURED_DIST_RE = /^(win32|darwin|linux)-([a-z0-9_-]+)$/iu

type ArtifactPlatform = 'win32' | 'darwin' | 'linux'

type VersionedArtifactDescriptor = {
    version: string
    arch: string
    platform: ArtifactPlatform
    suffix: string
    family: string
}

function parseArtifactDist(dist: string): { platform: ArtifactPlatform; arch: string } | null {
    const match = STRUCTURED_DIST_RE.exec(dist)
    if (!match) return null

    return {
        platform: match[1].toLowerCase() as ArtifactPlatform,
        arch: match[2].toLowerCase(),
    }
}

function structuredArtifactDescriptor(version: string, dist: string, suffix: string, familyKind: string): VersionedArtifactDescriptor | null {
    const parsedDist = parseArtifactDist(dist)
    if (!parsedDist) return null

    return {
        version,
        arch: parsedDist.arch,
        platform: parsedDist.platform,
        suffix,
        family: `${parsedDist.platform}:${parsedDist.arch}:${familyKind}`,
    }
}

function parseStructuredArtifactDescriptor(fileName: string): VersionedArtifactDescriptor | null {
    const setupMatch = /^pulsesync-app-(.+)-([a-z0-9_-]+)\.exe$/iu.exec(fileName)
    if (setupMatch) {
        const [, version, arch] = setupMatch
        return structuredArtifactDescriptor(version, `win32-${arch}`, 'exe', 'setup')
    }

    const macSetupMatch = /^pulsesync-app-(.+)-([a-z0-9_-]+)\.dmg$/iu.exec(fileName)
    if (macSetupMatch) {
        const [, version, arch] = macSetupMatch
        return structuredArtifactDescriptor(version, `darwin-${arch}`, 'dmg', 'setup')
    }

    const linuxSetupMatch = /^pulsesync-app-(.+)-([a-z0-9_-]+)\.deb$/iu.exec(fileName)
    if (linuxSetupMatch) {
        const [, version, arch] = linuxSetupMatch
        return structuredArtifactDescriptor(version, `linux-${normalizeLinuxPackageArch(arch)}`, 'deb', 'setup')
    }

    const aurMatch = /^pulsesync-app-(.+)-linux-x64\.tar\.gz$/iu.exec(fileName)
    if (aurMatch) {
        return structuredArtifactDescriptor(aurMatch[1], 'linux-x64', 'tar.gz', 'aur')
    }

    const hostMatch = /^pulsesync-host-(.+)-((?:win32|linux)-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (hostMatch) {
        const [, version, dist] = hostMatch
        return structuredArtifactDescriptor(version, dist, 'zip', 'host')
    }

    const hostFileMatch = /^pulsesync-host-file-(.+)-([a-f0-9]{16})-((?:win32|linux)-[a-z0-9_-]+)\.bin$/iu.exec(fileName)
    if (hostFileMatch) {
        const [, version, , dist] = hostFileMatch
        return structuredArtifactDescriptor(version, dist, 'bin', 'host-file')
    }

    const hostPatchMatch = /^pulsesync-host-patch-bsdiff-(.+)-([a-f0-9]{16})-([a-f0-9]{16})-((?:win32|linux)-[a-z0-9_-]+)\.patch$/iu.exec(fileName)
    if (hostPatchMatch) {
        const [, version, , , dist] = hostPatchMatch
        return structuredArtifactDescriptor(version, dist, 'patch', 'host-patch')
    }

    const macosHostMatch = /^pulsesync-host-bundle-(.+)-(darwin-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (macosHostMatch) {
        const [, version, dist] = macosHostMatch
        return structuredArtifactDescriptor(version, dist, 'zip', 'macos-host')
    }

    const bootstrapperMatch = /^pulsesync-bootstrapper-(.+)-((?:win32|darwin|linux)-[a-z0-9_-]+)(?:\.exe)?$/iu.exec(fileName)
    if (bootstrapperMatch) {
        const [, version, dist] = bootstrapperMatch
        return structuredArtifactDescriptor(version, dist, path.extname(fileName).toLowerCase() === '.exe' ? 'exe' : 'binary', 'bootstrapper')
    }

    const componentFileMatch = /^pulsesync-component-file-([a-z0-9_]+)-(.+)-([a-f0-9]{16})-((?:win32|darwin|linux)-[a-z0-9_-]+)\.bin$/iu.exec(
        fileName,
    )
    if (componentFileMatch) {
        const [, componentName, version, , dist] = componentFileMatch
        return structuredArtifactDescriptor(version, dist, 'bin', `component-file:${componentName.toLowerCase()}`)
    }

    const componentPatchMatch =
        /^pulsesync-component-patch-bsdiff-([a-z0-9_]+)-(.+)-([a-f0-9]{16})-([a-f0-9]{16})-((?:win32|darwin|linux)-[a-z0-9_-]+)\.patch$/iu.exec(
            fileName,
        )
    if (componentPatchMatch) {
        const [, componentName, version, , , dist] = componentPatchMatch
        return structuredArtifactDescriptor(version, dist, 'patch', `component-patch:${componentName.toLowerCase()}`)
    }

    const moduleMatch = /^pulsesync-module-([a-z0-9_-]+)-(.+)-((?:win32|darwin|linux)-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (moduleMatch) {
        const [, moduleName, version, dist] = moduleMatch
        return structuredArtifactDescriptor(version, dist, 'zip', `module:${moduleName.toLowerCase()}`)
    }

    const componentMatch = /^pulsesync-component-([a-z0-9_]+)-(.+)-((?:win32|darwin|linux)-[a-z0-9_-]+)\.zip$/iu.exec(fileName)
    if (componentMatch) {
        const [, componentName, version, dist] = componentMatch
        return structuredArtifactDescriptor(version, dist, 'zip', `component:${componentName.toLowerCase()}`)
    }

    return null
}

export function isMissingS3Object(error: unknown): boolean {
    const value = error as { $metadata?: { httpStatusCode?: number }; name?: string }
    return value.$metadata?.httpStatusCode === 404 || value.name === 'NotFound' || value.name === 'NoSuchKey'
}

async function hasMatchingS3Object(
    client: S3Client,
    bucket: string,
    key: string,
    size: number,
    sha256: string,
    headers: UploadHeaders,
    metadata: Record<string, string> = {},
): Promise<boolean> {
    try {
        const object = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        return (
            object.ContentLength === size &&
            object.Metadata?.sha256?.toLowerCase() === sha256 &&
            Object.entries(metadata).every(([name, value]) => object.Metadata?.[name] === value) &&
            (headers.CacheControl === undefined || object.CacheControl === headers.CacheControl) &&
            (headers.ContentType === undefined || object.ContentType === headers.ContentType)
        )
    } catch (error) {
        if (isMissingS3Object(error)) return false
        throw error
    }
}

export async function uploadFileToS3(
    client: S3Client,
    bucket: string,
    key: string,
    filePath: string,
    headers?: UploadHeaders,
    options?: UploadFileOptions,
): Promise<void> {
    const { size } = await fs.promises.stat(filePath)
    const { threshold, partSize, concurrency } = getMultipartUploadConfig()
    const defaultUploadHeaders = isDesktopReleaseManifestFile(filePath)
        ? {
              CacheControl: 'no-store, no-cache, must-revalidate, max-age=0',
              ContentType: 'application/json; charset=utf-8',
          }
        : /\/(?:versions|hosts|components|setups)\//u.test(`/${key}`)
          ? {
                CacheControl: 'public, max-age=31536000, immutable',
            }
          : {}
    const uploadHeaders = {
        ...defaultUploadHeaders,
        ...headers,
    }
    const sha256 = options?.skipIfUnchanged ? await hashFileSha256(filePath) : null
    if (sha256 && (await hasMatchingS3Object(client, bucket, key, size, sha256, uploadHeaders, options?.metadata))) {
        log(LogLevel.INFO, `Skipped unchanged ${key}`)
        return
    }
    if (options?.immutable) {
        try {
            const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
            if (existing.ContentLength === size && existing.Metadata?.sha256 === sha256) return
            throw new Error(`Refusing to overwrite immutable S3 content: ${key}`)
        } catch (error) {
            if (!isMissingS3Object(error)) throw error
        }
    }
    const metadata = sha256 ? { Metadata: { ...options?.metadata, sha256 } } : {}

    if (size < threshold) {
        await retryNetworkOperation(
            async () => {
                const body = fs.createReadStream(filePath)
                try {
                    await client.send(
                        new PutObjectCommand({
                            Bucket: bucket,
                            Key: key,
                            Body: body,
                            ContentLength: size,
                            ...(options?.immutable ? { IfNoneMatch: '*' } : {}),
                            ...uploadHeaders,
                            ...metadata,
                        }),
                    )
                } finally {
                    body.destroy()
                }
            },
            getS3RetryOptions(`S3 PutObjectCommand ${key}`),
        )
        log(LogLevel.INFO, `Uploaded ${key} (${Math.ceil(size / 1024)} KiB, single-part)`)
        return
    }

    const createResponse = await client.send(
        new CreateMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            ...uploadHeaders,
            ...metadata,
        }),
    )

    const uploadId = createResponse.UploadId
    if (!uploadId) {
        throw new Error(`Failed to start multipart upload for ${key}: missing UploadId`)
    }

    const partCount = Math.ceil(size / partSize)
    const completedParts = Array.from<{ ETag: string; PartNumber: number }>({ length: partCount })
    let nextPartNumber = 1
    let uploadedBytes = 0
    let finishedParts = 0

    log(
        LogLevel.INFO,
        `Uploading ${key} via multipart (${(size / 1024 / 1024).toFixed(1)} MiB, ${partCount} parts x ${(partSize / 1024 / 1024).toFixed(1)} MiB, concurrency ${concurrency})`,
    )

    let uploadFailed = false
    const uploadWorker = async () => {
        while (!uploadFailed) {
            const partNumber = nextPartNumber++
            if (partNumber > partCount) return

            try {
                const start = (partNumber - 1) * partSize
                const contentLength = Math.min(size - start, partSize)
                const body = await readFileChunk(filePath, start, contentLength)

                const uploadPartResponse = await client.send(
                    new UploadPartCommand({
                        Bucket: bucket,
                        Key: key,
                        UploadId: uploadId,
                        PartNumber: partNumber,
                        Body: body,
                        ContentLength: contentLength,
                    }),
                )

                if (!uploadPartResponse.ETag) {
                    throw new Error(`Failed to upload part ${partNumber} for ${key}: missing ETag`)
                }

                completedParts[partNumber - 1] = {
                    ETag: uploadPartResponse.ETag,
                    PartNumber: partNumber,
                }
                uploadedBytes += contentLength
                finishedParts += 1

                log(LogLevel.INFO, `Uploaded part ${partNumber}/${partCount} for ${key} (${Math.round((uploadedBytes / size) * 100)}%)`)
            } catch (error) {
                uploadFailed = true
                log(LogLevel.ERROR, `S3 UploadPart ${partNumber}/${partCount} failed for ${key}: ${String(error)}`)
                throw error
            }
        }
    }

    const workers = Array.from({ length: Math.min(concurrency, partCount) }, () => uploadWorker())
    let operation = 'UploadPart'
    try {
        await Promise.all(workers)

        operation = 'CompleteMultipartUpload'
        await client.send(
            new CompleteMultipartUploadCommand({
                Bucket: bucket,
                Key: key,
                UploadId: uploadId,
                ...(options?.immutable ? { IfNoneMatch: '*' } : {}),
                MultipartUpload: {
                    Parts: completedParts,
                },
            }),
        )
    } catch (error) {
        await Promise.allSettled(workers)
        if (
            operation === 'CompleteMultipartUpload' &&
            sha256 &&
            (isTransientNetworkError(error) || (error instanceof Error && error.name === 'NoSuchUpload'))
        ) {
            // The server may have completed the upload before the response was lost.
            const matches = await hasMatchingS3Object(client, bucket, key, size, sha256, uploadHeaders, options?.metadata).catch(() => false)
            if (matches) {
                log(LogLevel.INFO, `Verified completed multipart upload for ${key}`)
                return
            }
        }
        if (operation === 'CompleteMultipartUpload') log(LogLevel.ERROR, `S3 ${operation} failed for ${key}: ${String(error)}`)
        try {
            await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }))
        } catch (abortError) {
            log(LogLevel.WARN, `S3 AbortMultipartUpload failed for ${key}: ${String(abortError)}`)
        }
        throw error
    }

    log(LogLevel.INFO, `Uploaded ${key} (${finishedParts} parts, multipart)`)
}

async function copyUploadedFileInS3(
    client: S3Client,
    bucket: string,
    sourceKey: string,
    targetKey: string,
    filePath: string,
    headers: UploadHeaders,
    metadata: Record<string, string> = {},
): Promise<void> {
    const { size } = await fs.promises.stat(filePath)
    const sha256 = await hashFileSha256(filePath)
    if (await hasMatchingS3Object(client, bucket, targetKey, size, sha256, headers, metadata)) {
        log(LogLevel.INFO, `Skipped unchanged ${targetKey}`)
        return
    }

    const copySource = `${encodeURIComponent(bucket)}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`
    try {
        await client.send(
            new CopyObjectCommand({
                Bucket: bucket,
                Key: targetKey,
                CopySource: copySource,
                MetadataDirective: 'REPLACE',
                Metadata: { ...metadata, sha256 },
                ...headers,
            }),
        )
        log(LogLevel.INFO, `Copied ${sourceKey} -> ${targetKey} (${Math.ceil(size / 1024)} KiB, server-side)`)
    } catch {
        log(LogLevel.WARN, `Server-side copy failed for ${targetKey}; falling back to upload`)
        await uploadFileToS3(client, bucket, targetKey, filePath, headers, { skipIfUnchanged: true, metadata })
    }
    if (!(await hasMatchingS3Object(client, bucket, targetKey, size, sha256, headers, metadata))) {
        throw new Error(`Copied S3 object failed size, SHA-256 metadata or header verification: ${targetKey}`)
    }
}

async function readStoredText(client: S3Client, bucket: string, key: string): Promise<string> {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    if (!response.Body) {
        throw new Error(`S3 object has no body: ${key}`)
    }
    return await response.Body.transformToString('utf8')
}

function parsePublishedDesktopManifest(text: string): Record<string, unknown> {
    const payload: unknown = JSON.parse(text)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        throw new Error('Published desktop manifest must be a JSON object')
    }
    return payload as Record<string, unknown>
}

export async function readPublishedDesktopManifest(url: string, label = 'published desktop manifest'): Promise<Record<string, unknown> | null> {
    const response = await fetchWithRetry(url, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } }, { label })
    if (response.status === 404) return null
    if (response.ok) return parsePublishedDesktopManifest(await response.text())
    if (response.status !== 403) throw new Error(`Cannot read published desktop manifest (${response.status}): ${url}`)
    await response.body?.cancel()

    // Public S3 reads can return AccessDenied for a missing key. Only a signed read can confirm first publication.
    const baseUrl = process.env.S3_URL?.trim()
    if (!baseUrl) throw new Error('S3_URL is required to verify a forbidden published desktop manifest')
    const base = new URL(`${baseUrl.replace(/\/+$/u, '')}/`)
    const manifest = new URL(url)
    const key = decodeURIComponent(manifest.pathname.slice(base.pathname.length))
    if (
        manifest.origin !== base.origin ||
        !manifest.pathname.startsWith(base.pathname) ||
        !/^builds\/app\/[a-z0-9][a-z0-9-]*\/desktop-update-[a-z0-9_-]+\.json$/iu.test(key)
    ) {
        throw new Error(`Published desktop manifest is outside the configured S3 release path: ${url}`)
    }
    for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
        if (!process.env[name]?.trim()) throw new Error(`${name} is required to verify a forbidden published desktop manifest`)
    }

    const client = createS3Client()
    try {
        return parsePublishedDesktopManifest(await readStoredText(client, process.env.S3_BUCKET!, key))
    } catch (error) {
        if (!isMissingS3Object(error)) {
            throw new Error(`Cannot read published desktop manifest through authenticated S3: ${key}`, { cause: error })
        }
        log(LogLevel.INFO, `No published desktop manifest at ${key}; confirmed through authenticated S3`)
        return null
    } finally {
        client.destroy()
    }
}

async function archiveStoredDesktopManifest(client: S3Client, bucket: string, currentKey: string, archiveRoot: string): Promise<void> {
    let body: string
    try {
        body = await readStoredText(client, bucket, currentKey)
    } catch (error) {
        if (isMissingS3Object(error)) return
        throw error
    }

    const manifest = JSON.parse(body) as { metadataVersion?: unknown }
    if (!Number.isSafeInteger(manifest.metadataVersion) || Number(manifest.metadataVersion) <= 0) {
        throw new Error(`Published desktop manifest has an invalid metadataVersion: ${currentKey}`)
    }

    const archiveKey = `${archiveRoot}/${String(manifest.metadataVersion)}/${path.basename(currentKey)}`
    const size = Buffer.byteLength(body)
    const sha256 = crypto.createHash('sha256').update(body).digest('hex')
    const headers: UploadHeaders = {
        CacheControl: 'public, max-age=31536000, immutable',
        ContentType: 'application/json; charset=utf-8',
    }
    if (await hasMatchingS3Object(client, bucket, archiveKey, size, sha256, headers)) {
        log(LogLevel.INFO, `Skipped unchanged ${archiveKey}`)
        return
    }

    await client.send(
        new PutObjectCommand({
            Bucket: bucket,
            Key: archiveKey,
            Body: body,
            ...headers,
            Metadata: { sha256 },
        }),
    )
    log(LogLevel.INFO, `Archived current manifest as ${archiveKey}`)
}

async function preflightDesktopManifests(
    client: S3Client,
    bucket: string,
    branchPrefix: string,
    branch: string,
    files: string[],
    requireBaseline: boolean,
): Promise<void> {
    const manifests = new Map<string, { incoming: unknown; current: unknown | null; filePath: string }>()
    for (const filePath of files.filter(isDesktopReleaseManifestFile)) {
        const name = path.basename(filePath)
        const incoming = JSON.parse(fs.readFileSync(filePath, 'utf8'))
        if (!Number.isSafeInteger(incoming?.metadataVersion) || incoming.metadataVersion <= 0 || incoming.channel !== branch) {
            throw new Error(`Desktop manifest has an invalid metadataVersion or channel: ${filePath}`)
        }
        let current = null
        try {
            current = JSON.parse(await readStoredText(client, bucket, `${branchPrefix}/${name}`))
            if (!Number.isSafeInteger(current?.metadataVersion) || current.metadataVersion <= 0) {
                throw new Error(`Published desktop manifest has an invalid metadataVersion: ${name}`)
            }
        } catch (error) {
            if (!isMissingS3Object(error)) throw error
        }
        if (current !== null) {
            if (incoming.metadataVersion < current.metadataVersion) {
                throw new Error(`Desktop manifest is older than the published metadataVersion (${current.metadataVersion}): ${name}`)
            }
            if (incoming.metadataVersion === current.metadataVersion && JSON.stringify(incoming) !== JSON.stringify(current)) {
                throw new Error(`Desktop manifest conflicts with the published metadataVersion (${current.metadataVersion}): ${name}`)
            }
        }
        manifests.set(name, { incoming, current, filePath })
    }
    if (requireBaseline && manifests.size === 0) throw new Error('No desktop manifests found for baseline validation')

    // Validate every platform before uploading artifacts or changing any mutable pointer.
    // A partial publication may already contain some of these exact incoming manifests.
    for (const [name, { filePath }] of manifests) {
        const dist = name.replace(/^desktop-update-(?:hybrid-)?/u, '').replace(/\.json$/u, '')
        const baselinePath = path.join(path.dirname(filePath), `baseline-${dist}.json`)
        if (!requireBaseline && !fs.existsSync(baselinePath)) continue
        const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
        const canonicalName = dist.startsWith('darwin-') ? `desktop-update-hybrid-${dist}.json` : name
        const canonical = manifests.get(canonicalName)
        if (!canonical) throw new Error(`Missing desktop manifest for baseline validation: ${canonicalName}`)
        if (
            JSON.stringify(canonical.current) !== JSON.stringify(canonical.incoming) &&
            JSON.stringify(canonical.current) !== JSON.stringify(baseline)
        ) {
            throw new Error(`S3 baseline changed during build: ${canonicalName}; rebuild before publishing`)
        }
    }
}

export async function publishToS3(
    branch: string,
    dir: string,
    version?: string,
    opts?: { prefix?: string; legacyUpdateBridge?: boolean; requireBaseline?: boolean; keepRecentVersions?: null; phase?: 'stage' | 'activate' },
): Promise<void> {
    const bucket = process.env.S3_BUCKET
    if (!bucket) {
        log(LogLevel.ERROR, 'S3_BUCKET is not set in env')
        process.exit(1)
    }
    const prefix = (opts?.prefix || 'builds/app').replace(/^\/+|\/+$/g, '')
    const legacyUpdateBridge = opts?.legacyUpdateBridge === true
    const client = createS3Client()

    const files = fs
        .readdirSync(dir)
        .map(name => path.join(dir, name))
        .filter(filePath => fs.statSync(filePath).isFile())
        .filter(fp => path.basename(fp) !== 'builder-debug.yml' && !/^baseline-[a-z0-9_-]+\.json$/iu.test(path.basename(fp)))
        .filter(fp => !isLegacyUpdaterArtifact(fp) || (legacyUpdateBridge && isLegacyUpdateBridgeMetadata(fp)))
        .filter(fp =>
            version
                ? isDesktopReleaseManifestFile(fp) ||
                  (legacyUpdateBridge && isLegacyUpdateBridgeMetadata(fp)) ||
                  parseStructuredArtifactDescriptor(path.basename(fp)) !== null
                : true,
        )

    const isMutableUpdatePointer = (filePath: string) => isDesktopReleaseManifestFile(filePath) || isLegacyUpdateBridgeMetadata(filePath)
    const artifacts = files.filter(filePath => !isMutableUpdatePointer(filePath))
    const pointers = files.filter(isMutableUpdatePointer)

    await preflightDesktopManifests(client, bucket, `${prefix}/${branch}`, branch, files, opts?.requireBaseline === true)

    log(LogLevel.INFO, `Publishing ${files.length} files to s3://${bucket}/${prefix}/${branch}/`)

    const artifactKeys = new Map<string, string>()
    for (const filePath of artifacts) {
        const key = `${prefix}/${branch}/${await resolveStructuredPublishPath(filePath, version)}`
        artifactKeys.set(filePath, key)
        if (opts?.phase !== 'activate')
            await uploadFileToS3(client, bucket, key, filePath, undefined, {
                skipIfUnchanged: true,
                immutable: opts?.phase === 'stage' || /\/[a-f0-9]{16}\//u.test(key),
            })
        const { size } = await fs.promises.stat(filePath)
        const sha256 = await hashFileSha256(filePath)
        if (!(await hasMatchingS3Object(client, bucket, key, size, sha256, {}))) {
            throw new Error(`Uploaded S3 artifact failed size or SHA-256 metadata verification: ${key}`)
        }
    }

    if (opts?.phase === 'stage') return
    for (const [filePath, key] of artifactKeys) {
        const latestAliasPath = resolveLatestAliasPublishPath(filePath, version)
        if (latestAliasPath) {
            await copyUploadedFileInS3(
                client,
                bucket,
                key,
                `${prefix}/${branch}/${latestAliasPath}`,
                filePath,
                getLatestAliasUploadHeaders(filePath),
                { 'download-key': key },
            )
        }
        if (legacyUpdateBridge && version) {
            const escapedVersion = escapeRegExp(version)
            if (new RegExp(`^pulsesync-app-${escapedVersion}-[a-z0-9_-]+\\.(?:exe|deb)$`, 'iu').test(path.basename(filePath))) {
                await copyUploadedFileInS3(client, bucket, key, `${prefix}/${branch}/${path.basename(filePath)}`, filePath, {
                    CacheControl: 'public, max-age=31536000, immutable',
                })
            }
        }
    }

    for (const filePath of pointers) {
        const key = `${prefix}/${branch}/${await resolveStructuredPublishPath(filePath, version)}`
        if (isDesktopReleaseManifestFile(filePath)) {
            await archiveStoredDesktopManifest(client, bucket, key, `${prefix}/${branch}/manifests`)
            const manifest = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { metadataVersion?: unknown }
            if (!Number.isSafeInteger(manifest.metadataVersion) || Number(manifest.metadataVersion) <= 0) {
                throw new Error(`Desktop manifest has an invalid metadataVersion: ${filePath}`)
            }
            const archiveKey = `${prefix}/${branch}/manifests/${String(manifest.metadataVersion)}/${path.basename(filePath)}`
            await uploadFileToS3(
                client,
                bucket,
                archiveKey,
                filePath,
                {
                    CacheControl: 'public, max-age=31536000, immutable',
                    ContentType: 'application/json; charset=utf-8',
                },
                { skipIfUnchanged: true },
            )
        }
        await uploadFileToS3(client, bucket, key, filePath, getDesktopUpdateUploadHeaders(filePath), {
            skipIfUnchanged: false,
        })
    }

    log(LogLevel.SUCCESS, 'Publish to S3 completed')
}

export function createRemoteRendererPublishPlan(dir: string): RemoteRendererPublishPlan {
    const rootDir = path.resolve(dir)
    if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
        throw new Error(`Publish directory does not exist: ${rootDir}`)
    }

    const manifestPath = path.join(rootDir, 'desktop', 'manifest.json')
    if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) {
        throw new Error(`Remote renderer manifest does not exist: ${manifestPath}`)
    }

    const manifest = rendererEntries(JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RendererManifest)[0]
    if (typeof manifest.buildNumber !== 'string' || !/^(?:0|[1-9]\d*)$/u.test(manifest.buildNumber)) {
        throw new Error(`Remote renderer manifest has an invalid buildNumber: ${String(manifest.buildNumber)}`)
    }
    if (typeof manifest.url !== 'string') {
        throw new Error('Remote renderer manifest has an invalid URL')
    }
    if (typeof manifest.artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(manifest.artifactSha256)) {
        throw new Error(`Remote renderer manifest has an invalid artifactSha256: ${String(manifest.artifactSha256)}`)
    }

    const rendererUrl = new URL(manifest.url)
    const expectedPathSuffix = `/versions/${manifest.buildNumber}/index.html`
    if (!rendererUrl.pathname.endsWith(expectedPathSuffix)) {
        throw new Error(`Remote renderer URL must end with ${expectedPathSuffix}: ${manifest.url}`)
    }

    const publicEntrypointPath = path.join(rootDir, 'versions', manifest.buildNumber, 'index.html')
    if (!fs.existsSync(publicEntrypointPath) || !fs.statSync(publicEntrypointPath).isFile()) {
        throw new Error(`Remote renderer public entrypoint does not exist: ${publicEntrypointPath}`)
    }

    const rootEntrypointPath = path.join(rootDir, 'index.html')
    const filesBeforePointers = walkFiles(rootDir)
        .filter(filePath => filePath !== manifestPath && filePath !== rootEntrypointPath)
        .sort((left, right) => left.localeCompare(right))

    return {
        artifactSha256: manifest.artifactSha256,
        buildNumber: manifest.buildNumber,
        filesBeforePointers,
        manifestPath,
        publicEntrypointPath,
    }
}

async function pruneRemoteRendererVersions(client: S3Client, bucket: string, prefix: string, pinned: string[]): Promise<void> {
    const versionsPrefix = `${prefix}/versions/`
    const keysByVersion = new Map<string, string[]>()
    let continuationToken: string | undefined

    do {
        const response = await client.send(
            new ListObjectsV2Command({
                Bucket: bucket,
                Prefix: versionsPrefix,
                ContinuationToken: continuationToken,
            }),
        )
        for (const object of response.Contents ?? []) {
            const key = object.Key
            if (!key) continue
            const relativeKey = key.slice(versionsPrefix.length)
            const version = relativeKey.split('/', 1)[0]
            if (!/^(?:0|[1-9]\d*)$/u.test(version)) continue
            const versionKeys = keysByVersion.get(version)
            if (versionKeys) versionKeys.push(key)
            else keysByVersion.set(version, [key])
        }
        continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined
    } while (continuationToken)

    const versions = [...keysByVersion.keys()].sort((left, right) => (BigInt(left) > BigInt(right) ? -1 : BigInt(left) < BigInt(right) ? 1 : 0))
    const retainedVersions = new Set<string>(pinned)
    for (const version of versions) {
        if (retainedVersions.size >= REMOTE_RENDERER_RETAIN_VERSIONS) break
        retainedVersions.add(version)
    }

    const versionsToRemove = versions.filter(version => !retainedVersions.has(version))
    const keysToDelete = versionsToRemove.flatMap(version => keysByVersion.get(version) ?? [])
    for (let index = 0; index < keysToDelete.length; index += 1000) {
        const keys = keysToDelete.slice(index, index + 1000)
        const response = await client.send(
            new DeleteObjectsCommand({
                Bucket: bucket,
                Delete: {
                    Objects: keys.map(Key => ({ Key })),
                    Quiet: true,
                },
            }),
        )
        if (response.Errors?.length) {
            throw new Error(`Failed to prune remote renderer versions: ${response.Errors.map(error => `${error.Key}: ${error.Code}`).join(', ')}`)
        }
    }

    log(
        LogLevel.SUCCESS,
        `Remote renderer retention: kept ${versions.length - versionsToRemove.length} version(s), removed ${keysToDelete.length} object(s) from ${versionsToRemove.length} version(s)`,
    )
}

export async function publishDirectoryToS3(
    dir: string,
    opts?: { prefix?: string; phase?: 'stage' | 'activate' },
): Promise<RemoteRendererPublishPlan> {
    const bucket = process.env.S3_BUCKET
    if (!bucket) {
        log(LogLevel.ERROR, 'S3_BUCKET is not set in env')
        process.exit(1)
    }

    const rootDir = path.resolve(dir)
    const plan = createRemoteRendererPublishPlan(rootDir)

    const prefix = (opts?.prefix || process.env.S3_PREFIX || 'app').replace(/^\/+|\/+$/g, '')
    const client = createS3Client()

    log(
        LogLevel.INFO,
        `Publishing renderer build ${plan.buildNumber} (${plan.filesBeforePointers.length} immutable/shared files, then public alias, then manifest) to s3://${bucket}/${prefix}/`,
    )

    for (const filePath of plan.filesBeforePointers) {
        const relativePath = path.relative(rootDir, filePath).replace(/\\/g, '/')
        const key = `${prefix}/${relativePath}`
        const headers = getRemoteRendererUploadHeaders(relativePath, filePath)
        if (opts?.phase !== 'activate')
            await uploadFileToS3(client, bucket, key, filePath, headers, { skipIfUnchanged: true, immutable: relativePath.startsWith('versions/') })
        if (!(await hasMatchingS3Object(client, bucket, key, fs.statSync(filePath).size, await hashFileSha256(filePath), headers))) {
            throw new Error(`Uploaded renderer failed size or SHA-256 verification: ${key}`)
        }
    }
    if (opts?.phase === 'stage') return plan

    await uploadFileToS3(
        client,
        bucket,
        `${prefix}/index.html`,
        plan.publicEntrypointPath,
        getRemoteRendererPointerUploadHeaders(plan.publicEntrypointPath),
    )
    await uploadFileToS3(
        client,
        bucket,
        `${prefix}/desktop/manifest.json`,
        plan.manifestPath,
        getRemoteRendererPointerUploadHeaders(plan.manifestPath),
    )
    const catalog = JSON.parse(fs.readFileSync(plan.manifestPath, 'utf8')) as RendererManifest
    await pruneRemoteRendererVersions(
        client,
        bucket,
        prefix,
        rendererEntries(catalog).map(entry => entry.buildNumber),
    )

    log(LogLevel.SUCCESS, 'Publish directory to S3 completed')
    return plan
}

function readPkgVersion(): string {
    const pkgPath = path.resolve(__dirname, '../package.json')
    const raw = fs.readFileSync(pkgPath, 'utf-8')
    const pkg = JSON.parse(raw) as { version: string }
    return pkg.version
}

function argValue(flag: string): string | null {
    const i = process.argv.indexOf(flag)
    if (i === -1) return null
    return process.argv[i + 1] || null
}

async function cli(): Promise<void> {
    const branch = argValue('--branch') || argValue('-b')
    if (!branch) {
        log(
            LogLevel.ERROR,
            'Usage: tsx scripts/s3-upload.ts --branch <name> [--dir release] [--version x.y.z] [--prefix builds/app] [--legacy-update-bridge] [--require-baseline]',
        )
        process.exit(1)
    }
    const dir = argValue('--dir') || 'release'
    const version = argValue('--version') || readPkgVersion()
    const prefix = argValue('--prefix') || process.env.S3_PREFIX || 'builds/app'
    const legacyUpdateBridge = process.argv.includes('--legacy-update-bridge')
    log(LogLevel.INFO, `Branch: ${branch}`)
    log(LogLevel.INFO, `Dir: ${dir}`)
    log(LogLevel.INFO, `Version: ${version}`)
    log(LogLevel.INFO, `Prefix: ${prefix}`)
    await publishToS3(branch, dir, version, { prefix, legacyUpdateBridge, requireBaseline: process.argv.includes('--require-baseline') })
}

const isDirectRun = process.argv[1] != null && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectRun) {
    cli().catch(err => {
        log(LogLevel.ERROR, `Unexpected error: ${err.message || err}`)
        if (err && err.stack) {
            console.error(chalk.red(err.stack))
        }
        process.exit(1)
    })
}
