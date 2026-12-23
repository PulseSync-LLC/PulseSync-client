// node --experimental-test-module-mocks --import tsx --test tests/mod-install.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs, readFileSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const state = new Map()
const hash = data => createHash('sha256').update(data).digest('hex')
const fileHash = async file => hash(await fs.readFile(file))
let paths

// A synthetic ASAR containing one unpacked file and a non-executable JSON integrity record.
const headerFor = version =>
    JSON.stringify({ files: { 'file.bin': { unpacked: true, size: 1, integrity: { algorithm: 'SHA256', hash: hash(version) } } } })
function archive(version) {
    const header = Buffer.from(headerFor(version))
    const prefix = Buffer.alloc(16)
    prefix.writeUInt32LE(4, 0)
    prefix.writeUInt32LE(header.length + 8, 4)
    prefix.writeUInt32LE(header.length + 4, 8)
    prefix.writeUInt32LE(header.length, 12)
    return Buffer.concat([prefix, header])
}
const integrityRecord = version => JSON.stringify({ file: 'resources\\app.asar', value: hash(headerFor(version)) })
const addonPath = new URL('../nativeModules/pulsesyncNative/build/Release/pulsesyncNative.node', import.meta.url)
const native = existsSync(addonPath) ? createRequire(import.meta.url)(fileURLToPath(addonPath)) : null
const patch =
    native?.patchWindowsIntegrity ??
    ((exe, asar) => {
        const record = JSON.parse(readFileSync(exe, 'utf8'))
        record.value = hash(readFileSync(asar).subarray(16))
        writeFileSync(exe, JSON.stringify(record))
    })
const validate = async ({ asarPath, unpackedPath }) => {
    const header = JSON.parse((await fs.readFile(asarPath)).subarray(16).toString())
    if (header.files['file.bin'].integrity.hash !== (await fileHash(join(unpackedPath, 'file.bin')))) throw new Error('Unpacked mismatch')
    return true
}

registerHooks({ resolve: (specifier, context, next) => next(specifier === 'original-fs' ? 'node:fs' : specifier, context) })
mock.module('../src/main/shared/logger.ts', { exports: { default: { modManager: { warn() {} } } } })
mock.module('../src/main/shared/i18n.ts', { exports: { t: key => key } })
mock.module('../src/main/core/state.ts', { exports: { getState: () => state } })
mock.module('../src/main/core/nativeModules/index.ts', { exports: { nativePatchWindowsIntegrity: patch } })
mock.module('../src/main/core/utils/appUtils/index.ts', { exports: { AsarPatcher: null, isWindows: () => true, isMac: () => false } })
mock.module('../src/main/core/mod/integrity.ts', { exports: { readInstalledAsarChecksum: fileHash } })
mock.module('../src/main/core/mod/mod-files.ts', {
    exports: { resolveBasePaths: async () => paths, ensureBackup: async ({ modAsar, backupAsar }) => fs.copyFile(modAsar, backupAsar) },
})
mock.module('../src/main/core/mod/network/artifactWorkerClient.ts', { exports: { validateUnpackedArtifactInWorker: validate } })
mock.module('../src/main/core/mod/network/helpers.ts', { exports: { sha256File: fileHash } })

const { installModArtifacts, recoverInterruptedModInstall } = await import('../src/main/core/mod/installTransaction.ts')
const prepare = async (asar, unpacked) => {
    await fs.writeFile(asar, archive('B'))
    await fs.mkdir(unpacked)
    await fs.writeFile(join(unpacked, 'file.bin'), 'B')
    return { mod: { version: 'B', checksum: hash(archive('B')) }, musicVersion: 'B', replaceUnpacked: true }
}
async function fixture(t, fresh = false) {
    const root = await fs.mkdtemp(join(tmpdir(), 'pulsesync-transaction-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const music = join(root, 'resources')
    const modAsar = join(music, 'app.asar')
    const backupAsar = join(music, 'app.backup.asar')
    const unpacked = modAsar + '.unpacked'
    const exe = join(root, 'Яндекс Музыка.exe')
    const versionFile = join(music, 'version.bin')
    paths = { music, modAsar, defaultAsar: modAsar, backupAsar }
    state.clear()
    await fs.mkdir(music)
    await fs.writeFile(exe, integrityRecord('A'))
    await fs.writeFile(modAsar, archive('A'))
    if (!fresh) {
        state.set('mod', { version: 'A' })
        await fs.writeFile(backupAsar, 'original')
        await fs.mkdir(unpacked)
        await fs.writeFile(join(unpacked, 'file.bin'), 'A')
        await fs.writeFile(versionFile, 'A')
    }
    return async (version = 'A') => {
        const installed = !fresh || version === 'B'
        assert.deepEqual(await fs.readFile(modAsar), archive(version))
        assert.equal(await fs.readFile(exe, 'utf8'), integrityRecord(version))
        assert.equal(existsSync(unpacked), installed)
        assert.equal(existsSync(versionFile), installed)
        assert.equal(existsSync(backupAsar), installed)
        if (installed) {
            assert.equal(await fs.readFile(join(unpacked, 'file.bin'), 'utf8'), version)
            assert.equal(await fs.readFile(versionFile, 'utf8'), version)
            assert.deepEqual(await fs.readFile(backupAsar), fresh ? archive('A') : Buffer.from('original'))
        }
        assert.equal(state.get('mod')?.version, installed ? version : undefined)
        assert.equal(state.has('app.modInstallation'), false)
        assert.equal(
            (await fs.readdir(music)).some(name => name.startsWith('.pulsesync-')),
            false,
        )
    }
}

test('download, unpack and checksum failures leave music open and preserve the installed pair', async t => {
    const verify = await fixture(t)
    const closeMusic = t.mock.fn()
    for (const stage of ['asar', 'unpacked', 'checksum']) {
        await assert.rejects(
            installModArtifacts(
                paths,
                async (asar, unpacked) => {
                    if (stage === 'asar') throw new Error('Interrupted download')
                    const result = await prepare(asar, unpacked)
                    if (stage === 'unpacked') await fs.writeFile(join(unpacked, 'file.bin'), 'X')
                    else result.mod.checksum = hash('corrupted')
                    return result
                },
                closeMusic,
            ),
            /Interrupted download|Unpacked mismatch|integrityError/u,
        )
        await verify()
    }
    assert.equal(closeMusic.mock.callCount(), 0)
})

for (const fresh of [false, true]) {
    test('recovery resumes after every rename on ' + (fresh ? 'initial install' : 'update'), async t => {
        const verify = await fixture(t, fresh)
        const rename = fs.rename
        for (let stop = 1; stop <= (fresh ? 7 : 8); stop++) {
            let count = 0
            const interruption = t.mock.method(fs, 'rename', async (...args) => {
                if (count < stop) await rename(...args)
                if (++count >= stop) throw new Error('Interrupted replacement')
            })
            await assert.rejects(
                installModArtifacts(paths, prepare, async () => true),
                /Interrupted replacement/u,
            )
            interruption.mock.restore()
            assert.equal(state.get('app.modInstallation')?.phase, 'replacing')
            await recoverInterruptedModInstall()
            await recoverInterruptedModInstall()
            await verify()
        }
        assert.equal(await installModArtifacts(paths, prepare, async () => true), true)
        await verify('B')
    })
}

test('a failed metadata commit rolls back both files and metadata', async t => {
    const verify = await fixture(t)
    const save = state.set.bind(state)
    t.mock.method(state, 'set', (key, value) => {
        save(key, value)
        if (key === 'mod' && value.version === 'B') throw new Error('Metadata write failed')
    })
    await assert.rejects(
        installModArtifacts(paths, prepare, async () => true),
        /Metadata write failed/u,
    )
    await verify()
})

test('interrupted cleanup keeps the committed release and retries cleanup on startup', async t => {
    const verify = await fixture(t)
    const interruption = t.mock.method(fs, 'rm', async () => {
        throw new Error('Cleanup interrupted')
    })
    assert.equal(await installModArtifacts(paths, prepare, async () => true), true)
    interruption.mock.restore()
    assert.equal(state.get('app.modInstallation')?.phase, 'complete')
    await recoverInterruptedModInstall()
    await verify('B')
})
