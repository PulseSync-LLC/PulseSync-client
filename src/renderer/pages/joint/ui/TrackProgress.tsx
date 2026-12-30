import { useLayoutEffect, useRef } from 'react'

import { PLAYBACK_MAX_AGE_MS } from '@common/listening/playback'

import * as styles from '../joint.module.scss'

interface Props {
    position: number
    ageMs: number
    duration: number
    rate: number
    label: string
    time: string
}

const TICK_MS = 1000
const MAX_ADVANCE_MS = TICK_MS * 1.5

export default function TrackProgress({ position, ageMs, duration, rate, label, time }: Props) {
    const fill = useRef<HTMLSpanElement>(null)
    const last = useRef<number | null>(null)

    useLayoutEffect(() => {
        const bar = fill.current
        if (!bar) return
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
        const start = performance.now()
        const advanceMs = Math.min(MAX_ADVANCE_MS, Math.max(0, PLAYBACK_MAX_AGE_MS - ageMs))
        const correctionMs = Math.min(TICK_MS, advanceMs)
        const drift = (last.current ?? position) - position
        // Ease out small timing differences over one tick. A seek is immediate.
        const offset = Math.abs(drift) < (rate * correctionMs) / 2 ? drift : 0
        let frame: number | undefined

        const paint = () => {
            const running = rate > 0 && advanceMs > 0 && !document.hidden && !reduced.matches
            const elapsed = running ? Math.min(performance.now() - start, advanceMs) : 0
            const correction = running ? offset * Math.max(0, 1 - elapsed / correctionMs) : 0
            const shown = Math.min(duration, position + elapsed * rate + correction)
            bar.style.transform = `scaleX(${shown / duration})`
            last.current = running ? shown : null
            if (running && shown < duration && elapsed < advanceMs) frame = requestAnimationFrame(paint)
        }

        function sync() {
            if (frame !== undefined) cancelAnimationFrame(frame)
            paint()
        }

        sync()
        reduced.addEventListener('change', sync)
        document.addEventListener('visibilitychange', sync)
        return () => {
            if (frame !== undefined) cancelAnimationFrame(frame)
            reduced.removeEventListener('change', sync)
            document.removeEventListener('visibilitychange', sync)
        }
    }, [position, ageMs, duration, rate])

    return (
        <span
            className={styles.trackProgress}
            role="progressbar"
            aria-label={label}
            aria-valuetext={time}
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={position}
        >
            <span ref={fill} />
        </span>
    )
}
