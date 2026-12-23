import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import * as tar from 'tar'

import { retryNetworkOperation } from './network-retry.js'
import { required } from './release-state.js'
import { createS3Client, hashFileSha256, uploadFileToS3 } from './s3-upload.js'

export type StagedBundle = { sha256: string; bytes: number; channel?: 'dev' }
type Inputs = { run: string; hashes: Record<string, string> }

export const stagingPrefix = 'release-staging/client/'
export const devStagingPrefix = `${stagingPrefix}dev/`

function location(op: Inputs, sha256: string, channel: StagedBundle['channel']) {
    if (!/^\d+$/u.test(op.run) || !/^[a-f0-9]{64}$/u.test(sha256)) throw new Error('Invalid staging identity')
    const prefix = channel === 'dev' ? devStagingPrefix : stagingPrefix
    return { Bucket: required('S3_BUCKET'), Key: `${prefix}${op.run}/${sha256}.tar.gz` }
}

// Keep the first path for each digest. The sealed operation records every destination.
function filesByDigest(hashes: Inputs['hashes']) {
    const unique = new Map<string, string>()
    for (const [file, hash] of Object.entries(hashes)) {
        if (!/^prepared\/(?:github|s3|renderer)\//u.test(file) || path.posix.normalize(file) !== file || file.includes('\\')) {
            throw new Error('Invalid prepared file path')
        }
        if (!unique.has(hash)) unique.set(hash, file)
    }
    if (!unique.size) throw new Error('Empty staging inventory')
    return unique
}

async function withStagingFile<T>(action: (file: string) => Promise<T>): Promise<T> {
    const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'client-release-'))
    try {
        return await action(path.join(dir, 'bundle'))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

export async function saveBundle(op: Inputs & { channel: string }): Promise<StagedBundle> {
    const unique = filesByDigest(op.hashes)
    const channel = op.channel === 'dev' ? 'dev' : undefined
    return withStagingFile(async file => {
        const archive = tar.create({ portable: true, gzip: { level: 1 }, strict: true }, [...unique.values()])
        await pipeline(archive, fs.createWriteStream(file, { mode: 0o600 }))
        const sha256 = await hashFileSha256(file)
        const { Key, Bucket } = location(op, sha256, channel)
        const bytes = fs.statSync(file).size
        const client = createS3Client()
        try {
            await uploadFileToS3(
                client,
                Bucket,
                Key,
                file,
                { CacheControl: 'private, no-store', ContentType: 'application/octet-stream' },
                {
                    skipIfUnchanged: true,
                    immutable: true,
                },
            )
            const uploaded = await client.send(new HeadObjectCommand({ Bucket, Key }))
            if (uploaded.ContentLength !== bytes || uploaded.Metadata?.sha256 !== sha256) throw new Error('Staging upload mismatch')
        } finally {
            client.destroy()
        }
        console.log(`Sealed ${unique.size} unique files from ${Object.keys(op.hashes).length} paths, ${bytes} archived bytes`)
        return { sha256, bytes, channel }
    })
}

export async function restoreBundle(op: Inputs, bundle: StagedBundle) {
    const { sha256, bytes, channel } = bundle
    const address = location(op, sha256, channel)
    const unique = filesByDigest(op.hashes)
    const expected = new Set(unique.values())
    await withStagingFile(async file => {
        const client = createS3Client()
        try {
            await retryNetworkOperation(
                async () => {
                    const result = await client.send(new GetObjectCommand(address))
                    if (!(result.Body instanceof Readable) || result.ContentLength !== bytes) throw new Error('Invalid staging download')
                    await pipeline(result.Body, fs.createWriteStream(file, { mode: 0o600 }))
                },
                { label: 'Restore staged client release' },
            )
        } finally {
            client.destroy()
        }
        // Use the digest sealed in GitHub, independent of the object metadata in S3.
        if ((await hashFileSha256(file)) !== sha256) throw new Error('Staging archive hash mismatch')
        await tar.extract({
            file,
            strict: true,
            preserveOwner: false,
            filter: (name, entry) => entry.type === 'File' && expected.delete(name),
        })
        if (expected.size) throw new Error('Missing archived release files')
        for (const [destination, hash] of Object.entries(op.hashes)) {
            const source = unique.get(hash)!
            if (destination === source) continue
            fs.mkdirSync(path.dirname(destination), { recursive: true })
            fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL)
        }
    })
}
