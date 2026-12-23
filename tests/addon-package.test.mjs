import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'

import AdmZip from 'adm-zip'

import { MAX_ADDON_ARCHIVE_BYTES } from '../src/main/core/addons/workerProtocol.ts'

test('addon worker produces equivalent export, binary upload and legacy ZIPs, preserving exclusions and empty folders', async t => {
    const parent = await fs.mkdtemp(join(tmpdir(), 'ps-addon-package-'))
    const addonPath = join(parent, 'addon')
    const worker = new Worker(new URL('../src/main/core/addons/addonWorker.ts', import.meta.url))
    t.after(async () => {
        await worker.terminate()
        await fs.rm(parent, { recursive: true, force: true })
    })
    async function pack(target) {
        worker.postMessage({ id: 1, request: { operation: 'package', addonPath, target } })
        return (await once(worker, 'message'))[0]
    }

    for (const folder of ['assets', 'empty', '.git', 'node_modules']) await fs.mkdir(join(addonPath, folder), { recursive: true })
    for (const ignored of ['.git/config', 'node_modules/code.js', 'pulsesync.settings.json', 'yarn.lock', 'cache.tsbuildinfo'])
        await fs.writeFile(join(addonPath, ignored), 'private')
    await fs.writeFile(join(addonPath, 'metadata.json'), '{}')
    const outputPath = join(parent, 'addon.pext')
    const file = join(addonPath, 'assets/data.bin')
    for (const size of [25, 4 * 1024 * 1024]) {
        const data = randomBytes(size)
        await fs.writeFile(file, data)
        const result = await pack({ format: 'file', outputPath })
        assert.equal(result.ok, true, result.message)
        assert.deepEqual(result.result.archive, {})
        const upload = await pack({ format: 'bytes' })
        assert.equal(upload.ok, true, upload.message)
        assert.ok(upload.result.archive.bytes instanceof ArrayBuffer)
        assert.equal(upload.result.archive.base64, undefined)
        const legacy = await pack({ format: 'base64' })
        for (const bytes of [
            await fs.readFile(outputPath),
            Buffer.from(upload.result.archive.bytes),
            Buffer.from(legacy.result.archive.base64, 'base64'),
        ]) {
            const zip = new AdmZip(bytes)
            assert.deepEqual(
                zip
                    .getEntries()
                    .map(entry => entry.entryName)
                    .sort(),
                ['assets/', 'assets/data.bin', 'empty/', 'metadata.json'],
            )
            assert.deepEqual(zip.readFile('assets/data.bin'), data)
        }
    }
    await fs.truncate(file, MAX_ADDON_ARCHIVE_BYTES + 1)
    assert.equal((await pack({ format: 'bytes' })).message, 'ARCHIVE_FILE_TOO_LARGE')
})
