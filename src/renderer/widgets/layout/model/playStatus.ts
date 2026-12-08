export type PlayStatus = 'playing' | 'pause' | 'null'

const statusColors: Record<PlayStatus, string> = {
    playing: '#62FF79',
    pause: '#60C2FF',
    null: '#FFD562',
}

export function getPlayStatus(status?: string): PlayStatus {
    if (status === 'playing') {
        return 'playing'
    }

    if (status === 'paused' || status === 'idle') {
        return 'pause'
    }

    return 'null'
}

export function applyPlayStatusColor(playStatus: PlayStatus) {
    document.documentElement.style.setProperty('--statusColor', statusColors[playStatus] || statusColors.null)
}
