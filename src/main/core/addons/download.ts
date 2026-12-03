import { type Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import axios from 'axios'
import fs from 'original-fs'

import { MAX_ADDON_ARCHIVE_BYTES } from './workerProtocol'

export async function downloadAddonArchive(url: string, targetPath: string, timeout?: number): Promise<void> {
    const response = await axios.get<Readable>(url, { responseType: 'stream', timeout })
    let received = 0
    if (Number(response.headers['content-length']) > MAX_ADDON_ARCHIVE_BYTES) {
        response.data.destroy()
        throw new Error('Addon archive is too large')
    }
    const limit = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length
            callback(received > MAX_ADDON_ARCHIVE_BYTES ? new Error('Addon archive is too large') : null, chunk)
        },
    })
    await pipeline(response.data, limit, fs.createWriteStream(targetPath, { flags: 'wx' }))
}
