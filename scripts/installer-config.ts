import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as yaml from 'js-yaml'

import type { Configuration } from 'electron-builder'

const year = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Europe/Moscow' }).format(new Date())
export const copyrightHolder = 'Матвиенко Артём Евгеньевич'
export const appCopyright = `Copyright (C) ${year} ${copyrightHolder}`

export function writeBuilderOverride(config: Configuration): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pulsesync-builder-'))
    // runCommandStep exits the process directly if electron-builder fails.
    process.once('exit', () => fs.rmSync(directory, { force: true, recursive: true }))

    let { nsis } = config
    if (process.platform === 'win32' && nsis?.license) {
        const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', nsis.license), 'utf8')
        const header = /^(\uFEFF?Copyright \(C\) )\d{4}(?= )/u
        if (!header.test(source)) throw new Error(`Missing copyright year in ${nsis.license}`)

        const license = path.join(directory, 'license_ru.txt')
        const text = source.replace(header, (_, prefix: string) => prefix + year)
        fs.writeFileSync(license, text, 'utf8')
        nsis = { ...nsis, license }
    }

    const configPath = path.join(directory, 'electron-builder.yml')
    fs.writeFileSync(configPath, yaml.dump({ ...config, copyright: appCopyright, nsis }), 'utf8')
    return configPath
}
