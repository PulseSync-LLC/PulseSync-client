import { createProgressMotion, progressPercent } from './progressMotion'

export type ProgressStatus = 'running' | 'stopped' | 'complete'

// Keep frame updates outside React. The caller owns the actual value and accessible name.
export function bindProgress(fill: HTMLElement, percent?: HTMLElement | null) {
    const motion = createProgressMotion()
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame: number | undefined
    let afterFinish: (() => void) | undefined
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

    function showNext() {
        frame = undefined
        const next = afterFinish
        afterFinish = undefined
        next?.()
    }

    function sync() {
        cancel()
        motion.reset(target ?? 0, performance.now())
        if (target !== null) paint(target)
        if (afterFinish) showNext()
    }

    function tick() {
        paint(motion.sample(performance.now()))
        // Let the browser paint the last frame before replacing the completed bar.
        if (motion.active) frame = window.requestAnimationFrame(tick)
        else if (afterFinish) frame = window.requestAnimationFrame(showNext)
        else frame = undefined
    }

    function update(value: number | null, nextStatus: ProgressStatus = 'running', nextScale?: string | number) {
        if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) return
        if (value === target && scale === nextScale && status === nextStatus) return

        afterFinish = undefined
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
        afterCompletion(next: () => void) {
            if (status === 'complete' && frame !== undefined) afterFinish = next
            else next()
        },
        dispose() {
            afterFinish = undefined
            cancel()
            document.removeEventListener('visibilitychange', sync)
            reduced.removeEventListener('change', sync)
        },
    }
}
