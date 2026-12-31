import os from 'node:os'

import * as electron from 'electron'

import { DESKTOP_CORE_VERSION } from '@common/desktopRuntime/version'

function getSystemArchitecture(): string {
    if (electron.app?.runningUnderARM64Translation) return 'arm64'

    const machine = os.machine().toLowerCase()
    if (machine === 'x86_64' || machine === 'amd64') return 'x64'
    if (machine === 'aarch64') return 'arm64'
    if (/^i[3-6]86$/.test(machine)) return 'x86'
    return machine || process.arch
}

function getSystemInfo(): string {
    const arch = getSystemArchitecture()
    const version = (process.getSystemVersion?.() ?? os.release()).match(/^\d+(?:\.\d+)*/)?.[0]
    const suffix = version ? ` ${version}` : ''

    if (process.platform === 'win32') {
        const win64 = arch === 'x64' || arch === 'arm64' ? 'Win64; ' : ''
        return `Windows NT${suffix}; ${win64}${arch}`
    }
    if (process.platform === 'darwin') return `Macintosh; Mac OS X${suffix.replaceAll('.', '_')}; ${arch}`
    return `${os.type()}${suffix}; ${arch}`
}

const systemInfo = getSystemInfo()

export const getPulseSyncUserAgent = (): string => {
    const chromeVersion = process.versions.chrome || '150.0.0.0'
    const electronVersion = process.versions.electron || '43.0.0'

    return `Mozilla/5.0 (${systemInfo}) AppleWebKit/537.36 (KHTML, like Gecko) PulseSync/${DESKTOP_CORE_VERSION} Chrome/${chromeVersion} Electron/${electronVersion} Safari/537.36`
}
