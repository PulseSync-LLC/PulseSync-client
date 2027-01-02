export const BACKEND_RENDERER_ORIGIN = 'https://pulsesync.dev'
export const GITHUB_RENDERER_ORIGIN = 'https://static.pulsesync.dev'

export const RENDERER_ENTRY_PATH = /^\/app\/(?:dev|beta)\/versions\/(\d+)\/index\.html$/u
export const RENDERER_ASSET_NAME = /^[a-f0-9]{16}\.(?:js|css)$/u

export function getAlternateRendererOrigin(origin: string): string | null {
    if (origin === BACKEND_RENDERER_ORIGIN) return GITHUB_RENDERER_ORIGIN
    if (origin === GITHUB_RENDERER_ORIGIN) return BACKEND_RENDERER_ORIGIN
    return null
}
