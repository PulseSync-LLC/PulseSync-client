import React, { useLayoutEffect, useRef } from 'react'

import { bindProgress } from '@shared/lib/bindProgress'

import * as styles from './progressBar.module.scss'

import type { ProgressStatus } from '@shared/lib/bindProgress'

interface ProgressBarProps {
    className: string
    label: string
    value: number | null
    max?: number
    status?: ProgressStatus
    percentClassName?: string
    radial?: boolean
}

export default function ProgressBar({ className, label, value, max = 100, status, percentClassName, radial }: ProgressBarProps) {
    const fill = useRef<HTMLSpanElement>(null)
    const percent = useRef<HTMLSpanElement>(null)
    const binding = useRef<ReturnType<typeof bindProgress> | null>(null)
    const known = value !== null && Number.isFinite(value) && Number.isFinite(max) && max > 0
    const current = known ? Math.max(0, Math.min(value, max)) : undefined
    const showPercent = known && !!percentClassName

    useLayoutEffect(() => {
        if (!fill.current) return
        const mounted = bindProgress(fill.current, percent.current)
        binding.current = mounted
        return () => {
            mounted.dispose()
            binding.current = null
        }
    }, [showPercent])

    useLayoutEffect(() => {
        binding.current?.update(current === undefined ? null : current / max, status, max)
    }, [current, max, status, showPercent])

    return (
        <>
            <div className={className} role="progressbar" aria-label={label} aria-valuemax={known ? max : undefined} aria-valuenow={current}>
                <span ref={fill} className={!known ? styles.waiting : radial ? styles.radial : styles.fill} />
            </div>
            {showPercent && <span ref={percent} className={percentClassName} aria-hidden="true" />}
        </>
    )
}
