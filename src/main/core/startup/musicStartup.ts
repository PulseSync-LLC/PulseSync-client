import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { app } from 'electron'

// The mod reads this opt-in before the client is running. Keep it out of cloud settings.
const markerPath = () => path.join(app.getPath('userData'), 'runtime', 'start-with-music-v1')

export async function getStartWithMusic(): Promise<boolean> {
    if (process.platform !== 'win32') return false
    try {
        return (await readFile(markerPath(), 'utf8')) === '1'
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not read the music startup preference', error)
        return false
    }
}

export async function setStartWithMusic(enabled: unknown): Promise<void> {
    if (process.platform !== 'win32' || typeof enabled !== 'boolean') throw new Error('Invalid music startup preference')
    const marker = markerPath()
    if (!enabled) return rm(marker, { force: true })

    await mkdir(path.dirname(marker), { recursive: true })
    const temporary = `${marker}.${randomUUID()}.tmp`
    try {
        await writeFile(temporary, '1', { flag: 'wx' })
        await rename(temporary, marker)
    } finally {
        await rm(temporary, { force: true })
    }
}
