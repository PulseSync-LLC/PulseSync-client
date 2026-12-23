import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { type Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import AdmZip from 'adm-zip'
import axios from 'axios'
import semver from 'semver'

import { OBS_WIDGET_RELEASE_URL } from '../constants/urls'

import type { DesktopObsWidgetStatus } from '@common/desktopApi/contract'

const VERSION_FILE = '.pulsesync-version'
const MAX_BYTES = 32 * 1024 * 1024
type WidgetAsset = { name: string; browser_download_url: string; size: number; digest?: string }

async function hasFile(dir: string, name: string): Promise<boolean> {
    const file = await fs.lstat(path.join(dir, name))
    return file.isFile() && file.size > 0
}

async function widgetVersion(dir: string): Promise<string | null> {
    try {
        return (await fs.readFile(path.join(dir, VERSION_FILE), 'utf8')).trim()
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
}

export async function widgetStatus(dir: string): Promise<DesktopObsWidgetStatus> {
    try {
        if (!(await fs.lstat(dir)).isDirectory()) return 'incomplete'
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
        throw error
    }
    try {
        // Releases installed by older clients have no local version marker.
        const version = await widgetVersion(dir)
        if (version !== null && !semver.valid(version)) return 'incomplete'
        if (!(await hasFile(dir, 'preview.html')) || !(await hasFile(dir, 'api.js'))) return 'incomplete'
        const designs = path.join(dir, 'designs')
        for (const entry of await fs.readdir(designs, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue
            const theme = path.join(designs, entry.name)
            const complete = await Promise.all(['index.html', 'main.js', 'style.css'].map(file => hasFile(theme, file).catch(() => false)))
            if (complete.every(Boolean)) return 'installed'
        }
    } catch {
        return 'incomplete'
    }
    return 'incomplete'
}

export async function recoverWidget(dir: string) {
    // A previous process may have stopped between the two directory renames.
    const backup = dir + '.previous'
    const status = await widgetStatus(dir)
    if (status === 'installed') return
    const saved = await widgetStatus(backup)
    if (saved === 'missing') return
    if (status === 'missing') {
        await fs.rename(backup, dir)
    } else if (saved === 'installed') {
        // Keep a recreated, partial directory separate until the known-good backup is back in place.
        const work = await fs.mkdtemp(dir + '.recovery-')
        const partial = path.join(work, 'partial')
        await fs.rename(dir, partial)
        try {
            await fs.rename(backup, dir)
        } catch (error) {
            await fs.rename(partial, dir)
            throw error
        }
        await fs.rm(work, { force: true, recursive: true })
    }
}

export async function installWidget(dir: string, progress: (value: number) => void, warn: (error: unknown) => void) {
    await recoverWidget(dir)
    const release = await axios.get<{ tag_name: string; assets: WidgetAsset[] }>(OBS_WIDGET_RELEASE_URL, { timeout: 15_000 })
    const version = semver.valid(release.data.tag_name)
    const asset = release.data.assets?.find(item => item.name.endsWith('.zip'))
    if (!version || !asset?.browser_download_url || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_BYTES)
        throw new Error('Invalid OBS widget release')

    await fs.mkdir(path.dirname(dir), { recursive: true })
    const work = await fs.mkdtemp(dir + '.install-')
    const staged = path.join(work, 'staged')
    const archive = path.join(work, 'widget.zip')
    const backup = dir + '.previous'
    try {
        const { data } = await axios.get<Readable>(asset.browser_download_url, { responseType: 'stream', timeout: 30_000 })
        let received = 0
        const hash = createHash('sha256')
        const meter = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
                received += chunk.length
                if (received > asset.size) return callback(new Error('Oversized widget archive'))
                hash.update(chunk)
                progress(Math.round((received / asset.size) * 100))
                callback(null, chunk)
            },
        })
        await pipeline(data, meter, createWriteStream(archive, { flags: 'wx' }))
        if (received !== asset.size || (asset.digest && asset.digest !== 'sha256:' + hash.digest('hex'))) throw new Error('Invalid widget archive')

        const zip = new AdmZip(archive)
        if (zip.getEntries().reduce((sum, entry) => sum + entry.header.size, 0) > MAX_BYTES) throw new Error('Oversized unpacked widget')
        zip.extractAllTo(staged, true)
        await fs.writeFile(path.join(staged, VERSION_FILE), version, { flag: 'wx' })
        if ((await widgetStatus(staged)) !== 'installed' || (await widgetVersion(staged)) !== version) throw new Error('Incomplete OBS widget')

        const existing = (await widgetStatus(dir)) !== 'missing'
        if (existing) {
            // Never discard an earlier backup to make room for a new one.
            if ((await widgetStatus(backup)) !== 'missing') throw new Error('Pending OBS widget backup')
            await fs.rename(dir, backup)
        }
        try {
            await fs.rename(staged, dir)
        } catch (error) {
            if (existing) await fs.rename(backup, dir)
            throw error
        }
        if (existing) await fs.rm(backup, { force: true, recursive: true }).catch(warn)
    } finally {
        await fs.rm(work, { force: true, recursive: true }).catch(warn)
    }
}
