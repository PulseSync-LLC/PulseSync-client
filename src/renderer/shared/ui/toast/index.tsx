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

type ToastEntry = ToastData & { result?: 'success' | 'error' }

const TASK_KINDS = new Set<Kind>(['loading', 'download', 'export', 'import'])
const MAX_VISIBLE_TOASTS = 3
const COMPLETED_PROGRESS_HOLD_MS = 3000
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

let queue: ToastEntry[] = []
const subscribers = new Set<() => void>()
const getSnapshot = () => queue

function subscribe(notify: () => void) {
    subscribers.add(notify)
    return () => {
        subscribers.delete(notify)
    }
}

function setQueue(next: ToastEntry[]) {
    queue = next
    subscribers.forEach(notify => notify())
}

function publishToast(next: ToastData, previous = queue.find(toast => toast.id === next.id)) {
    // Both a replacement with the same id and a partial update can finish a task.
    const wasTask = previous && (TASK_KINDS.has(previous.kind) || previous.result !== undefined)
    const entry: ToastEntry = { ...next, result: undefined }
    if ((wasTask || next.value !== undefined) && (next.kind === 'success' || next.kind === 'error')) {
        entry.result = next.kind
        entry.value ??= previous?.value
    }
    setQueue(previous ? queue.map(toast => (toast === previous ? entry : toast)) : [...queue, entry])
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
        const id = options?.id || `t-${Date.now()}-${Math.random()}`
        const next: ToastData = {
            id,
            kind,
            title,
            msg,
            value: isProgressValue(value) ? value : undefined,
            sticky: TASK_KINDS.has(kind),
            duration,
        }
        publishToast(next)
        return id
    },

    update(id: string, patch: Partial<Omit<ToastData, 'id'>>) {
        const t = queue.find(x => x.id === id)
        if (!t) return
        const nextPatch = { ...patch }
        if (patch.value !== undefined && !isProgressValue(patch.value)) delete nextPatch.value
        if (typeof patch.kind !== 'undefined' && typeof patch.sticky === 'undefined') {
            nextPatch.sticky = TASK_KINDS.has(patch.kind)
        }
        // Downloads can emit the same rounded percentage for many consecutive chunks.
        if (t.sticky && patch.value !== undefined && Object.entries(nextPatch).every(([key, value]) => t[key as keyof ToastData] === value)) return
        publishToast({ ...t, ...nextPatch }, t)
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

    const renderList = toasts.toSorted((a, b) => Number(TASK_KINDS.has(a.kind)) - Number(TASK_KINDS.has(b.kind))).slice(0, MAX_VISIBLE_TOASTS)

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
    data: ToastEntry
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
    const { id, action, kind, title, msg, value, sticky, duration, result } = data
    const [hasFocus, setHasFocus] = useState(false)
    const [hiddenProgressFor, setHiddenProgressFor] = useState<ToastEntry>()
    const isPresent = useIsPresent()
    // Keep the last measurement intact if a later error supersedes success.
    const progress = result === 'success' && value !== undefined ? 100 : value
    const showProgress = progress !== undefined && (TASK_KINDS.has(kind) || result !== undefined) && hiddenProgressFor !== data

    const hideToast = useCallback(() => dismissToasts(id), [id])

    useEffect(() => {
        if (!isPresent || sticky || hasFocus || !Number.isFinite(duration)) return
        const timer = setTimeout(hideToast, duration)
        return () => clearTimeout(timer)
    }, [data, sticky, duration, hasFocus, hideToast, isPresent])

    useEffect(() => {
        if (!isPresent || !showProgress || !result) return
        const timer = setTimeout(() => setHiddenProgressFor(data), COMPLETED_PROGRESS_HOLD_MS)
        return () => clearTimeout(timer)
    }, [data, isPresent, showProgress, result])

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
                    <ToastIcon kind={kind} result={result} spinning={kind === 'loading' && value === undefined} reducedMotion={reducedMotion} />
                    <div className={styles.text}>
                        <div className={styles.copy} role="status">
                            <div className={styles.title}>{title}</div>
                            {msg != null && msg !== '' && <div className={styles.msg}>{msg}</div>}
                        </div>
                        <AnimatePresence>
                            {showProgress && (
                                <motion.div
                                    key="progress"
                                    className={styles.progressRow}
                                    initial={reducedMotion ? false : { height: 0, marginTop: 0, opacity: 0, y: 12 }}
                                    animate={{ height: 'auto', marginTop: 6, opacity: 1, y: 0 }}
                                    exit={{ height: 0, marginTop: 0, opacity: 0, y: reducedMotion ? 0 : 28 }}
                                    transition={{ duration: reducedMotion ? 0 : 0.26, ease: 'easeInOut' }}
                                >
                                    <ProgressBar
                                        className={styles.progress}
                                        percentClassName={styles.progressText}
                                        label={title}
                                        value={progress}
                                        status={result === 'error' ? 'stopped' : progress === 100 ? 'complete' : 'running'}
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

const resultStrokes = {
    success: ['M4 12.5 9.5 18 20 6.5'],
    error: ['M6 6 18 18', 'M18 6 6 18'],
}

function ToastIcon({ kind, result, spinning, reducedMotion }: Pick<ToastEntry, 'kind' | 'result'> & { spinning: boolean; reducedMotion: boolean }) {
    return (
        <div className={styles.icon} aria-hidden="true">
            <AnimatePresence initial={false}>
                <motion.span
                    key={kind}
                    className={cn(styles.glyph, spinning && styles.spinning)}
                    initial={reducedMotion ? false : { opacity: 0, scale: 0.65 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: reducedMotion ? 1 : 0.6 }}
                    transition={{ duration: reducedMotion ? 0 : 0.16, ease: 'easeOut' }}
                >
                    {result ? (
                        <svg
                            width="20"
                            height="20"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            {resultStrokes[result].map((d, index) => (
                                <motion.path
                                    key={d}
                                    d={d}
                                    initial={reducedMotion ? false : { pathLength: 0 }}
                                    animate={{ pathLength: 1 }}
                                    transition={reducedMotion ? { duration: 0 } : { duration: 0.22, delay: 0.1 + index * 0.09, ease: 'easeOut' }}
                                />
                            ))}
                        </svg>
                    ) : (
                        icons[kind]
                    )}
                </motion.span>
            </AnimatePresence>
        </div>
    )
}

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
