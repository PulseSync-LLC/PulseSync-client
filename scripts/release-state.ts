import { execFileSync } from 'node:child_process'

import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'

import { createS3Client, isMissingS3Object } from './s3-upload.js'

export const platforms: Record<string, string> = {
    'ubuntu-latest': 'linux-x64',
    'windows-2025': 'win32-x64',
    'macos-26': 'darwin-universal',
}

export function targetRunners(os: string): string[] {
    if (os === 'all') return Object.keys(platforms)
    if (os === 'windows+linux') return ['windows-2025', 'ubuntu-latest']
    if (os === 'windows+macos') return ['windows-2025', 'macos-26']
    if (!Object.hasOwn(platforms, os)) throw new Error(`Unexpected build OS: ${os}`)
    return [os]
}

export function targetDists(os: string): string[] {
    return targetRunners(os).map(runner => platforms[runner])
}

export function manifestName(dist: string): string {
    return `desktop-update-${dist.startsWith('darwin-') ? 'hybrid-' : ''}${dist}.json`
}

export function sourceSha(): string {
    const sha = execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], { encoding: 'utf8' }).trim()
    if (!/^[a-f0-9]{40}$/u.test(sha) || (process.env.SOURCE_SHA && process.env.SOURCE_SHA !== sha))
        throw new Error('Checkout does not match SOURCE_SHA')
    return sha
}

export function required(name: string): string {
    const value = process.env[name]?.trim()
    if (!value) throw new Error(`${name} is required`)
    return value
}

export function stateKey(channel: string): string {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(channel)) throw new Error(`Invalid channel: ${channel}`)
    return `release-state/client/${channel}/confirmed.json`
}

// Recorded with the primary publication and preserved across renderer-only pushes.
export type MacosSync = { tag: string; source: string; run: string; bootstrapper: boolean }

export type ChannelState = {
    operation: string
    targets: Record<string, { metadataVersion: number; sources: Record<string, string> }>
    renderer?: { sha: string; buildNumber: string }
    macosSync?: MacosSync
}

export async function readObject<T>(key: string): Promise<T | null> {
    const client = createS3Client()
    try {
        const response = await client.send(new GetObjectCommand({ Bucket: required('S3_BUCKET'), Key: key }))
        if (!response.Body) throw new Error(`S3 object has no body: ${key}`)
        return JSON.parse(await response.Body.transformToString('utf8')) as T
    } catch (error) {
        if (isMissingS3Object(error)) return null
        throw error
    } finally {
        client.destroy()
    }
}

export async function assertMacosPrimary(channel: string, state: ChannelState, version: string): Promise<void> {
    const sync = state.macosSync
    if (!sync) throw new Error(`No confirmed ${channel} release awaiting macOS`)
    for (const dist of targetDists('windows+linux')) {
        const manifest = await readObject<{ channel: string; desktopVersion: string; sourceSha: string; metadataVersion: number }>(
            `builds/app/${channel}/${manifestName(dist)}`,
        )
        if (
            !manifest ||
            manifest.channel !== channel ||
            manifest.desktopVersion !== version ||
            manifest.sourceSha !== sync.source ||
            String(manifest.metadataVersion) !== sync.run ||
            state.targets[dist]?.metadataVersion !== manifest.metadataVersion
        ) {
            throw new Error(`Primary ${channel} release changed for ${dist}`)
        }
    }
}

export async function confirmRelease(channel: string, state: ChannelState): Promise<void> {
    const client = createS3Client()
    try {
        await client.send(
            new PutObjectCommand({
                Bucket: required('S3_BUCKET'),
                Key: stateKey(channel),
                Body: JSON.stringify(state),
                ContentType: 'application/json',
                CacheControl: 'no-store',
            }),
        )
    } finally {
        client.destroy()
    }
}
