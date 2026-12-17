import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import cn from 'clsx'
import { AnimatePresence, motion, useIsPresent } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { MdCheck, MdClose, MdDownload, MdErrorOutline, MdImportExport, MdInfoOutline, MdLoop, MdWarningAmber } from 'react-icons/md'

import ProgressBar from '@shared/ui/ProgressBar'

import * as styles from '@shared/ui/toast/toast.module.scss'

import type { JSX } from 'react'
import type { Renderable, ToastOptions } from 'react-hot-toast'

type Kind = 'success' | 'error' | 'warning' | 'info' | 'download' | 'loading' | 'export' | 'import' | 'default'

type ToastAction = {
    label: string
    onClick: () => void
}

interface ToastData {
    action?: ToastAction
    id: string
    kind: Kind
    title: string
    msg?: Renderable
    value?: number
    sticky: boolean
    duration: number
}

const STICKY_KINDS: Kind[] = ['loading', 'download', 'export', 'import']
const STICKY_SET = new Set<Kind>(STICKY_KINDS)
const MAX_VISIBLE_TOASTS = 3
const COMPLETED_PROGRESS_HOLD_MS = 3000
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

let queue: ToastData[] = []
const subscribers = new Set<() => void>()
const getSnapshot = () => queue

function subscribe(notify: () => void) {
    subscribers.add(notify)
    return () => {
        subscribers.delete(notify)
    }
}

function setQueue(next: ToastData[]) {
    queue = next
    subscribers.forEach(notify => notify())
}

function dismissToasts(id?: string) {
    const remaining = id === undefined ? [] : queue.filter(toast => toast.id !== id)
    if (remaining.length !== queue.length) setQueue(remaining)
}

function subscribeToMotionPreference(notify: () => void) {
    const preference = window.matchMedia(REDUCED_MOTION_QUERY)
    preference.addEventListener('change', notify)
    return () => preference.removeEventListener('change', notify)
}

const prefersReducedMotion = () => window.matchMedia(REDUCED_MOTION_QUERY).matches
const isProgressValue = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100

export const iToast = {
    custom(kind: Kind, title: string, msg?: Renderable, options?: ToastOptions, value?: number, duration = 5000) {
        const sticky = STICKY_SET.has(kind)
        const optionId = options?.id || undefined
        const ongoing = sticky && !optionId ? queue.find(toast => toast.kind === kind && toast.sticky && (toast.value ?? 0) < 100) : undefined
        const id = optionId ?? ongoing?.id ?? `t-${Date.now()}-${Math.random()}`
        const next: ToastData = {
            id,
            action: ongoing?.action,
            kind,
            title,
            msg,
            value: isProgressValue(value) ? value : undefined,
            sticky,
            duration,
        }
        setQueue(queue.some(toast => toast.id === id) ? queue.map(toast => (toast.id === id ? next : toast)) : [...queue, next])
        return id
    },

    update(id: string, patch: Partial<Omit<ToastData, 'id'>>) {
        const t = queue.find(x => x.id === id)
        if (!t) return
        const nextPatch = { ...patch }
        if (patch.value !== undefined && !isProgressValue(patch.value)) delete nextPatch.value
        if (typeof patch.kind !== 'undefined' && typeof patch.sticky === 'undefined') {
            nextPatch.sticky = STICKY_SET.has(patch.kind)
        }
        // Downloads can emit the same rounded percentage for many consecutive chunks.
        if (t.sticky && patch.value !== undefined && Object.entries(nextPatch).every(([key, value]) => t[key as keyof ToastData] === value)) return
        setQueue(queue.map(toast => (toast.id === id ? { ...toast, ...nextPatch } : toast)))
    },

    dismiss(id: string) {
        dismissToasts(id)
    },

    dismissAll() {
        dismissToasts()
    },
}

export function ToastStack() {
    const toasts = useSyncExternalStore(subscribe, getSnapshot)
    const reducedMotion = useSyncExternalStore(subscribeToMotionPreference, prefersReducedMotion)

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') dismissToasts()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [])

    const renderList = toasts.toSorted((a, b) => Number(STICKY_SET.has(a.kind)) - Number(STICKY_SET.has(b.kind))).slice(0, MAX_VISIBLE_TOASTS)

    return (
        <motion.div
            className={styles.stack}
            layoutRoot
            onMouseDown={e => {
                if (e.button === 1) {
                    e.preventDefault()
                    e.stopPropagation()
                    dismissToasts()
                }
            }}
            onAuxClick={(e: React.MouseEvent<HTMLDivElement>) => {
                if (e.button === 1) {
                    e.preventDefault()
                    e.stopPropagation()
                    dismissToasts()
                }
            }}
            onWheel={() => dismissToasts()}
        >
            <AnimatePresence mode={reducedMotion ? 'sync' : 'popLayout'}>
                {renderList.map(data => (
                    <Card key={data.id} data={data} reducedMotion={reducedMotion} />
                ))}
            </AnimatePresence>
        </motion.div>
    )
}

interface CardProps {
    data: ToastData
    reducedMotion: boolean
}

const cardMotion = {
    initial: { opacity: 0, y: -7 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.2, ease: 'easeOut' } },
    exit: { opacity: 0, y: -5, transition: { duration: 0.17, ease: 'easeIn' } },
    transition: { layout: { duration: 0.23, ease: 'easeOut' } },
} as const

const reducedCardMotion = { initial: false, animate: { opacity: 1 }, exit: { opacity: 0, transition: { duration: 0 } } } as const

const Card = React.forwardRef<HTMLDivElement, CardProps>(({ data, reducedMotion }, ref) => {
    const { t } = useTranslation()
    const { id, action, kind, title, msg, value, sticky, duration } = data
    const [hasFocus, setHasFocus] = useState(false)
    const isPresent = useIsPresent()
    const progress = sticky ? (value ?? null) : null
    const progressComplete = kind === 'success' && progress === 100

    const hideToast = useCallback(() => dismissToasts(id), [id])

    useEffect(() => {
        if (!isPresent || sticky || hasFocus || !Number.isFinite(duration)) return
        const timer = setTimeout(hideToast, duration)
        return () => clearTimeout(timer)
    }, [data, sticky, duration, hasFocus, hideToast, isPresent])

    useEffect(() => {
        if (!isPresent || !progressComplete) return
        const timer = setTimeout(() => {
            if (queue.includes(data)) iToast.update(data.id, { value: undefined })
        }, COMPLETED_PROGRESS_HOLD_MS)
        return () => clearTimeout(timer)
    }, [data, isPresent, progressComplete])

    return (
        <motion.div
            ref={ref}
            className={cn(styles.card, styles[kind])}
            layout={reducedMotion ? false : 'position'}
            inert={!isPresent}
            {...(reducedMotion ? reducedCardMotion : cardMotion)}
            onFocus={() => setHasFocus(true)}
            onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setHasFocus(false)
            }}
            onClick={hideToast}
        >
            <div className={styles.body}>
                <div className={styles.content}>
                    <div className={cn(styles.icon, kind === 'loading' && progress === null && styles.spinning)} aria-hidden="true">
                        {icons[kind]}
                    </div>
                    <div className={styles.text}>
                        <div className={styles.copy} role="status">
                            <div className={styles.title}>{title}</div>
                            {msg != null && msg !== '' && <div className={styles.msg}>{msg}</div>}
                        </div>
                        <AnimatePresence initial={false}>
                            {progress !== null && (
                                <motion.div
                                    key="progress"
                                    className={styles.progressRow}
                                    initial={false}
                                    animate={{ height: 'auto', marginTop: 6, y: 0, transition: { duration: 0 } }}
                                    exit={
                                        progressComplete && !reducedMotion
                                            ? { height: 0, marginTop: 0, y: 28, transition: { duration: 0.3, ease: 'easeInOut' } }
                                            : undefined
                                    }
                                >
                                    <ProgressBar
                                        className={styles.progress}
                                        percentClassName={styles.progressText}
                                        label={title}
                                        value={progress}
                                        status={progressComplete ? 'complete' : 'running'}
                                    />
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>
                </div>
                {action && (
                    <button
                        type="button"
                        className={styles.action}
                        onClick={event => {
                            event.stopPropagation()
                            action.onClick()
                        }}
                    >
                        {action.label}
                    </button>
                )}
            </div>
            <button
                type="button"
                className={styles.hide}
                aria-label={t('common.dismissNotification')}
                onClick={e => {
                    e.stopPropagation()
                    hideToast()
                }}
            >
                <MdClose size={16} aria-hidden="true" />
            </button>
        </motion.div>
    )
})

const icons: Record<Kind, JSX.Element> = {
    success: <MdCheck />,
    error: <MdErrorOutline />,
    info: <MdInfoOutline />,
    warning: <MdWarningAmber />,
    download: <MdDownload />,
    loading: <MdLoop />,
    export: <MdImportExport />,
    import: <MdImportExport />,
    default: <MdInfoOutline />,
}

export default iToast
