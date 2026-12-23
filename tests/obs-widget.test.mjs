import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'

import AdmZip from 'adm-zip'
import axios from 'axios'

import { installWidget, recoverWidget, widgetStatus } from '../src/main/core/obsWidget/installWidget.ts'

const widget = new AdmZip()
for (const file of ['preview.html', 'api.js', 'designs/test/index.html', 'designs/test/main.js', 'designs/test/style.css'])
    widget.addFile(file, Buffer.from(file))
const valid = widget.toBuffer()
const partial = new AdmZip()
partial.addFile('preview.html', Buffer.from('preview'))

async function fixture(t) {
    const parent = await fs.mkdtemp(join(tmpdir(), 'ps-widget-'))
    t.after(() => fs.rm(parent, { recursive: true, force: true }))
    const dir = join(parent, 'obs-widget')
    const get = t.mock.method(axios, 'get')
    const progress = []
    const install = async (archive = valid, version = 'v1.0.4', problem = '') => {
        const asset = {
            name: 'obs.zip',
            size: archive.length,
            browser_download_url: 'https://example.invalid/widget.zip',
            digest: 'sha256:' + createHash('sha256').update(archive).digest('hex'),
        }
        get.mock.mockImplementation(async url => {
            if (url !== asset.browser_download_url) return { data: { tag_name: version, assets: [asset] } }
            if (problem === '404') throw new Error('HTTP 404')
            const stream = Readable.from(
                (async function* () {
                    yield archive.subarray(0, 5)
                    if (problem === 'abort') throw new Error('stream interrupted')
                    if (problem !== 'short') yield archive.subarray(5)
                })(),
            )
            return { data: stream }
        })
        await installWidget(dir, value => progress.push(value), assert.fail)
    }
    return { dir, parent, install, progress }
}

test('failed OBS requests, invalid releases and corrupt ZIPs never become installed on restart', async t => {
    const { parent, dir, install, progress } = await fixture(t)
    for (const args of [
        [valid, '1.0.4', '404'],
        [valid, '1.0.4', 'abort'],
        [valid, '1.0.4', 'short'],
        [Buffer.from('bad')],
        [partial.toBuffer()],
        [valid, 'bad'],
    ]) {
        await assert.rejects(install(...args))
        await recoverWidget(dir)
        assert.equal(await widgetStatus(dir), 'missing')
        assert.deepEqual(await fs.readdir(parent), [])
    }
    await fs.mkdir(dir)
    assert.equal(await widgetStatus(dir), 'incomplete')
    await install()
    assert.equal(await widgetStatus(dir), 'installed')
    assert.equal(await fs.readFile(join(dir, '.pulsesync-version'), 'utf8'), '1.0.4')
    assert.equal(progress.at(-1), 100)
    assert.deepEqual(await fs.readdir(parent), ['obs-widget'])
})

test('old OBS installations survive bad updates and interrupted directory swaps', async t => {
    const { dir, install } = await fixture(t)
    widget.extractAllTo(dir)
    assert.equal(await widgetStatus(dir), 'installed')
    await assert.rejects(install(partial.toBuffer()))
    assert.equal(await fs.readFile(join(dir, 'api.js'), 'utf8'), 'api.js')
    await fs.rename(dir, dir + '.previous')
    await recoverWidget(dir)
    assert.equal(await widgetStatus(dir), 'installed')
    await fs.writeFile(join(dir, '.pulsesync-version'), 'bad')
    assert.equal(await widgetStatus(dir), 'incomplete')
    await install()
    await fs.truncate(join(dir, 'designs/test/index.html'))
    assert.equal(await widgetStatus(dir), 'incomplete')
})

test('recovery keeps the last working widget when an interrupted swap left a partial destination', async t => {
    const { dir, install } = await fixture(t)
    widget.extractAllTo(dir + '.previous')
    await fs.mkdir(dir)
    await assert.rejects(install(valid, '1.0.4', '404'))
    assert.equal(await widgetStatus(dir), 'installed')
    assert.equal(await fs.readFile(join(dir, 'api.js'), 'utf8'), 'api.js')
})

test('OBS install and removal reject conflicts in both directions without releasing another operation', async t => {
    const { dir } = await fixture(t)
    const { registerHooks } = await import('node:module')
    const hooks = registerHooks({ resolve: (specifier, context, next) => next(specifier === 'original-fs' ? 'node:fs' : specifier, context) })
    t.after(() => hooks.deregister())
    const listeners = new Map()
    const sent = []
    const ipcMain = { on: (event, listener) => listeners.set(event, listener), handle() {} }
    t.mock.module('electron', { exports: { ipcMain, shell: {} } })
    t.mock.module('../src/main/shared/logger.ts', { exports: { default: { main: { warn() {}, info() {}, error() {} } } } })
    t.mock.module('../src/main/shared/i18n.ts', { exports: { t: key => key } })
    t.mock.module('../src/main/core/mod/download.helpers.ts', { exports: { sendToRenderer: (_, event) => sent.push(event) } })
    const { default: main } = await import('../src/common/types/mainEvents.ts')
    const { default: renderer } = await import('../src/common/types/rendererEvents.ts')
    const { obsWidgetManager } = await import('../src/main/core/obsWidget/obsWidgetManager.ts')
    obsWidgetManager({}, { getPath: () => dir })
    const remove = listeners.get(main.REMOVE_OBS_WIDGET)
    const download = listeners.get(main.DOWNLOAD_OBS_WIDGET)
    const removing = remove()
    await download()
    await download()
    await removing
    assert.deepEqual(sent.splice(0), [renderer.DOWNLOAD_OBS_WIDGET_FAILURE, renderer.DOWNLOAD_OBS_WIDGET_FAILURE, renderer.REMOVE_OBS_WIDGET_SUCCESS])
    axios.get.mock.mockImplementation(async () => {
        throw new Error('HTTP 404')
    })
    const installing = download()
    await remove()
    await remove()
    await installing
    assert.deepEqual(sent, [renderer.REMOVE_OBS_WIDGET_FAILURE, renderer.REMOVE_OBS_WIDGET_FAILURE, renderer.DOWNLOAD_OBS_WIDGET_FAILURE])
})
