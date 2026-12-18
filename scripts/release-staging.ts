import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import * as tar from 'tar'

import { retryNetworkOperation } from './network-retry.js'
import { required } from './release-state.js'
import { createS3Client, uploadFileToS3 } from './s3-upload.js'

export type StagedBundle = { nonce: string; tag: string; bytes: number }
type Inputs = { run: string; source: string; hashes: Record<string, string> }

const stagingPrefix = 'release-staging/client'

function encryptionKey() {
    const key = Buffer.from(required('CLIENT_STAGING_KEY'), 'base64')
    if (key.length !== 32) throw new Error('Invalid client staging key')
    return key
}

function location(op: Inputs, nonce: string) {
    if (!/^\d+$/u.test(op.run) || !/^[a-f0-9]{24}$/u.test(nonce)) throw new Error('Invalid staging identity')
    return { Bucket: required('S3_BUCKET'), Key: `${stagingPrefix}/${op.run}/${nonce}.tar.gz.enc` }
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

export async function saveBundle(op: Inputs): Promise<StagedBundle> {
    const nonce = randomBytes(12).toString('hex')
    const { Key, Bucket } = location(op, nonce)
    const unique = filesByDigest(op.hashes)
    const cipher = createCipheriv('aes-256-gcm', encryptionKey(), Buffer.from(nonce, 'hex'))
    cipher.setAAD(Buffer.from(`${Key}:${op.source}`))
    return withStagingFile(async file => {
        const archive = tar.create({ portable: true, gzip: { level: 1 }, strict: true }, [...unique.values()])
        await pipeline(archive, cipher, fs.createWriteStream(file, { mode: 0o600 }))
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
            if (uploaded.ContentLength !== bytes) throw new Error('Staging upload size mismatch')
        } finally {
            client.destroy()
        }
        console.log(`Sealed ${unique.size} unique files from ${Object.keys(op.hashes).length} paths, ${bytes} encrypted bytes`)
        return { nonce, tag: cipher.getAuthTag().toString('hex'), bytes }
    })
}

export async function restoreBundle(op: Inputs, bundle: StagedBundle) {
    const { nonce, tag, bytes } = bundle
    if (!/^[a-f0-9]{32}$/u.test(tag)) throw new Error('Invalid staging authentication tag')
    const address = location(op, nonce)
    const unique = filesByDigest(op.hashes)
    const expected = new Set(unique.values())
    await withStagingFile(async file => {
        const client = createS3Client()
        try {
            await retryNetworkOperation(
                async () => {
                    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(nonce, 'hex'))
                    decipher.setAAD(Buffer.from(`${address.Key}:${op.source}`))
                    decipher.setAuthTag(Buffer.from(tag, 'hex'))
                    const result = await client.send(new GetObjectCommand(address))
                    if (!(result.Body instanceof Readable) || result.ContentLength !== bytes) throw new Error('Invalid staging download')
                    await pipeline(result.Body, decipher, fs.createWriteStream(file, { mode: 0o600 }))
                },
                { label: 'Restore encrypted client release' },
            )
        } finally {
            client.destroy()
        }
        // GCM authenticates at EOF. Never extract a partial or unauthenticated stream.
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
