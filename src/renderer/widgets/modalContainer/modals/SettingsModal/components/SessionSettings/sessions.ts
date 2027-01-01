import rendererHttpClient from '@shared/api/http/client'

export interface Session {
    uuid: string
    ip: string
    ua: string
    channel?: 'app' | 'web'
    current: boolean
    expiresIn: number
}

export type CloseTarget = Session | 'all'
type SessionList = Session[] | { ok: boolean; sessions: Session[] }
type CloseResponse = { ok: boolean; currentClosed: boolean }

const endpoint = '/auth/sessions'
const requestOptions = { auth: true, timeoutMs: 15_000 }

export function summarizeUserAgent(ua: string) {
    if (!ua.startsWith('Mozilla/')) return null
    const app = ua.match(/PulseSync\/([\w.-]+)/)?.[1]
    const browser = ua.match(/(YaBrowser|Edg(?:A|iOS)?|OPR|Firefox|FxiOS)\/(\d+)/) ?? ua.match(/(Chrome|CriOS)\/(\d+)/)
    const safari = ua.match(/Version\/(\d+).*Safari\//)?.[1]
    const brands: Record<string, string> = { Edg: 'Edge', EdgA: 'Edge', EdgiOS: 'Edge', OPR: 'Opera', FxiOS: 'Firefox', CriOS: 'Chrome' }
    let name = ''
    if (app) name = `PulseSync ${app}`
    else if (browser) name = `${brands[browser[1]] ?? browser[1]} ${browser[2]}`
    else if (safari) name = `Safari ${safari}`
    if (!name) return null
    const platform = ua.match(/Android(?: [\d.]+)?|iPhone|iPad|Windows|Macintosh|CrOS/)?.[0] ?? ua.match(/Linux/)?.[0]
    const system = platform === 'Macintosh' ? 'macOS' : platform === 'CrOS' ? 'ChromeOS' : platform
    return system ? `${name} • ${system}` : name
}

export async function listSessions(): Promise<Session[] | 'loginRequired' | 'loadError'> {
    try {
        const { status, ok, data } = await rendererHttpClient.get<SessionList>(endpoint, requestOptions)
        if (status === 401 || status === 403) return 'loginRequired'
        const sessions = Array.isArray(data) ? data : data?.ok === true && data.sessions
        if (!ok || !Array.isArray(sessions)) return 'loadError'
        for (const session of sessions) {
            if (typeof session?.uuid !== 'string' || !/^[\w-]+$/.test(session.uuid) || typeof session.current !== 'boolean') return 'loadError'
            if ((session.ua != null && typeof session.ua !== 'string') || (session.ip != null && typeof session.ip !== 'string')) return 'loadError'
        }
        return sessions.sort((a, b) => Number(b.current) - Number(a.current))
    } catch {
        return 'loadError'
    }
}

export async function closeSession(target: CloseTarget): Promise<'loginRequired' | 'closeError' | 'closed' | 'currentClosed'> {
    const path = target === 'all' ? endpoint : `${endpoint}/${encodeURIComponent(target.uuid)}`
    try {
        const { status, ok, data } = await rendererHttpClient.delete<CloseResponse>(path, requestOptions)
        if (status === 401 || status === 403) return 'loginRequired'
        if (!ok || data?.ok !== true || typeof data.currentClosed !== 'boolean') return 'closeError'
        return data.currentClosed ? 'currentClosed' : 'closed'
    } catch {
        return 'closeError'
    }
}
