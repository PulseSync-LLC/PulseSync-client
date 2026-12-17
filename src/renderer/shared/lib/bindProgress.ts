import { createProgressMotion, progressPercent } from './progressMotion'

export type ProgressStatus = 'running' | 'stopped' | 'complete'

// Keep frame updates outside React. The caller owns the actual value and accessible name.
export function bindProgress(fill: HTMLElement, percent?: HTMLElement | null) {
    const motion = createProgressMotion()
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame: number | undefined
    let target: number | null = null
    let scale: string | number | undefined
    let status: ProgressStatus = 'running'

    function paint(value: number) {
        fill.style.setProperty('--progress', String(value))
        if (percent) {
            const text = `${progressPercent(value)}%`
            if (percent.textContent !== text) percent.textContent = text
        }
    }

    function cancel() {
        if (frame !== undefined) window.cancelAnimationFrame(frame)
        frame = undefined
    }

    function sync() {
        cancel()
        motion.reset(target ?? 0, performance.now())
        if (target !== null) paint(target)
    }

    function tick() {
        paint(motion.sample(performance.now()))
        frame = motion.active ? window.requestAnimationFrame(tick) : undefined
    }

    function update(value: number | null, nextStatus: ProgressStatus = 'running', nextScale?: string | number) {
        if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) return
        if (value === target && scale === nextScale && status === nextStatus) return

        const reset = target === null || value === null || value < target || scale !== nextScale || status !== 'running'
        target = value
        scale = nextScale
        status = nextStatus
        if (reset || document.hidden || reduced.matches || status === 'stopped') {
            sync()
            return
        }

        if (status === 'complete') motion.finish(performance.now())
        else motion.update(value, performance.now())
        if (frame === undefined && motion.active) frame = window.requestAnimationFrame(tick)
    }

    document.addEventListener('visibilitychange', sync)
    reduced.addEventListener('change', sync)
    return {
        update,
        dispose() {
            cancel()
            document.removeEventListener('visibilitychange', sync)
            reduced.removeEventListener('change', sync)
        },
    }
}
