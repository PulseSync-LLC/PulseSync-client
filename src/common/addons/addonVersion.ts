import { compare, valid } from 'semver'

function normalizeNumericVersion(version: string): string {
    if (!/^\d+(\.\d+){0,2}$/.test(version)) return version
    const [major, minor = '0', patch = '0'] = version.split('.').map(part => part.replace(/^0+(?=\d)/, ''))
    return `${major}.${minor}.${patch}`
}

export function parseAddonVersion(value: unknown): string | undefined {
    const version = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
    const normalized = normalizeNumericVersion(version)
    return valid(normalized) === normalized.split('+', 1)[0] ? version : undefined
}

export function compareAddonVersions(left: string, right: string): number {
    return compare(normalizeNumericVersion(left), normalizeNumericVersion(right))
}

export function resolveInstalledAddonVersion(value: unknown, installSource: 'store' | 'local'): string {
    // Unknown store versions cannot be used to decide whether a release is an upgrade.
    return parseAddonVersion(value) ?? (installSource === 'local' ? '1.0.0' : '')
}
