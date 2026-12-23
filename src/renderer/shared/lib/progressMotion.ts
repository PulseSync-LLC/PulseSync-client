export type ProgressMode = 'auto' | 'adaptive' | 'smooth' | 'discrete'

interface Increment {
    delta: number
    start: number
    duration: number
    adaptive: boolean
}

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const tau = 2 * Math.PI

// Compare the boundary as a fraction: 0.29 * 100 can be 28.999999999999996.
export function progressPercent(value: number) {
    const fraction = clamp(value)
    const nearest = Math.round(fraction * 100)
    return nearest / 100 > fraction ? nearest - 1 : nearest
}

// At half-window spacing, the two overlapping velocity curves add up to a constant.
function ease(t: number, adaptive: boolean) {
    return adaptive ? t - Math.sin(tau * t) / tau : t * t * (3 - 2 * t)
}

export function createProgressMotion(mode: ProgressMode = 'auto') {
    const changes: Increment[] = []
    const intervals: number[] = []
    let previousTime: number | undefined
    let accepted = 0
    let latest = 0
    let updatedAt = 0
    let finishing = false

    function reset(value: number, now?: number) {
        changes.length = intervals.length = 0
        // The initial measurement already starts the first polling interval.
        previousTime = now
        finishing = false
        accepted = latest = Number.isFinite(value) ? clamp(value) : 0
    }

    function update(value: number, now: number) {
        if (!Number.isFinite(value) || !Number.isFinite(now) || finishing) return
        const next = clamp(value)
        if (next === latest) return
        if (mode === 'discrete' || next < latest) return reset(next, now)
        latest = next
        updatedAt = now
    }

    // Coalesce bursts into one increment per frame. Repeated polls with no change
    // are not samples of the cadence, and old increments keep their original clocks.
    function accept() {
        if (previousTime !== undefined && updatedAt > previousTime) {
            intervals.push(updatedAt - previousTime)
            if (intervals.length > 5) intervals.shift()
        }
        previousTime = updatedAt
        const sorted = intervals.slice().sort((a, b) => a - b)
        const mid = Math.floor(sorted.length / 2)
        const upper = sorted[mid] ?? 0
        const period = sorted.length % 2 ? upper : ((sorted[mid - 1] ?? 0) + upper) / 2
        const adaptive = mode === 'adaptive' || (mode === 'auto' && period > 0 && period <= 750)
        const duration = adaptive ? Math.min(1200, Math.max(300, 2 * period)) : 300
        changes.push({ delta: latest - accepted, start: updatedAt, duration, adaptive })
        accepted = latest
    }

    function sample(now: number) {
        if (latest !== accepted) accept()
        let remaining = 0
        let count = 0
        // A later increment can finish earlier if the cadence speeds up.
        for (const change of changes) {
            const t = (now - change.start) / change.duration
            if (t >= 1) continue
            remaining += change.delta * (1 - ease(Math.max(0, t), change.adaptive))
            changes[count++] = change
        }
        changes.length = count
        return clamp(accepted - remaining)
    }

    // Only for a confirmed end of this scale. A new task or attempt must reset.
    function finish(now: number) {
        if (finishing) return
        const shown = sample(now)
        reset(1)
        finishing = true
        if (mode !== 'discrete' && shown < 1) {
            changes.push({ delta: 1 - shown, start: now, duration: 160, adaptive: false })
        }
    }

    return {
        reset,
        update,
        sample,
        finish,
        get active() {
            return latest !== accepted || changes.length > 0
        },
    }
}
