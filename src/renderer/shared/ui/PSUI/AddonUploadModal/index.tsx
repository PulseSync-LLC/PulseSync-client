import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import cn from 'clsx'
import { useTranslation } from 'react-i18next'

import ButtonV2 from '@shared/ui/buttonV2'
import ProgressBar from '@shared/ui/ProgressBar'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

import * as st from '@shared/ui/PSUI/AddonUploadModal/AddonUploadModal.module.scss'

export type StepApi = {
    report: (progress: number, note?: string) => void
    signal: AbortSignal
}

export type UploadStep = {
    key: string
    label: string
    run: (api: StepApi) => Promise<void>
}

type StepStatus = 'idle' | 'running' | 'done' | 'error' | 'cancelled'

export interface AddonUploadModalProps {
    isOpen: boolean
    onClose: () => void
    addonName: string
    steps: UploadStep[]
    rulesHref?: string
}

const icon = (s: StepStatus) => (s === 'done' ? '✔' : s === 'error' ? '✖' : '🕘')

const AddonUploadModal: React.FC<AddonUploadModalProps> = ({ isOpen, onClose, addonName, steps, rulesHref }) => {
    const { t } = useTranslation()
    const [statuses, setStatuses] = useState<Record<string, StepStatus>>({})
    const [progress, setProgress] = useState<Record<string, number>>({})
    const [notes, setNotes] = useState<Record<string, string | undefined>>({})
    const [running, setRunning] = useState(false)
    const [errText, setErrText] = useState<string | null>(null)
    const abortRef = useRef<AbortController | null>(null)
    const runIdRef = useRef(0)

    const reset = useCallback(() => {
        setStatuses({})
        setProgress({})
        setNotes({})
        setErrText(null)
    }, [])

    const stepKeysSignature = useMemo(() => steps.map(s => s.key).join('|'), [steps])

    useEffect(() => {
        if (isOpen) reset()
        setRunning(false)
        return () => {
            runIdRef.current++
            abortRef.current?.abort()
        }
    }, [isOpen, stepKeysSignature, reset])

    const allDone = useMemo(() => steps.length > 0 && steps.every(s => statuses[s.key] === 'done'), [steps, statuses])
    const hasError = useMemo(() => Object.values(statuses).some(s => s === 'error'), [statuses])

    const start = async () => {
        if (running) return
        reset()
        setRunning(true)
        const controller = new AbortController()
        abortRef.current = controller
        const runId = ++runIdRef.current
        let activeStepKey: string | null = null

        try {
            for (const step of steps) {
                if (controller.signal.aborted) throw new Error(t('common.operationCancelled'))
                activeStepKey = step.key

                if (runIdRef.current !== runId) return
                setStatuses(prev => ({ ...prev, [step.key]: 'running' }))
                const report = (pct: number, note?: string) => {
                    if (controller.signal.aborted || runIdRef.current !== runId || activeStepKey !== step.key) return
                    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
                        setProgress(prev => (pct > (prev[step.key] ?? 0) ? { ...prev, [step.key]: pct } : prev))
                    }
                    if (note !== undefined) setNotes(prev => ({ ...prev, [step.key]: note }))
                }

                await step.run({ report, signal: controller.signal })
                if (runIdRef.current !== runId) return
                controller.signal.throwIfAborted()
                setStatuses(prev => ({ ...prev, [step.key]: 'done' }))
                setProgress(prev => ({ ...prev, [step.key]: 100 }))
                activeStepKey = null
            }
        } catch (e: any) {
            if (runIdRef.current !== runId) return

            const isCancelled = controller.signal.aborted
            const key = activeStepKey
            activeStepKey = null
            if (key) {
                setStatuses(prev => ({ ...prev, [key]: isCancelled ? 'cancelled' : 'error' }))
            }
            setErrText(isCancelled ? t('common.operationCancelled') : e?.message || t('common.errorTitle'))
        } finally {
            if (runIdRef.current === runId) setRunning(false)
        }
    }

    const cancel = () => {
        if (!running) return
        abortRef.current?.abort()
    }

    const buttons = useMemo(() => {
        if (running) return [{ text: t('common.cancel'), onClick: cancel, variant: 'danger' as const }]
        if (hasError) {
            return [
                { text: t('common.submit'), onClick: start, variant: 'primary' as const },
                { text: t('common.cancel'), onClick: onClose, variant: 'secondary' as const },
            ]
        }
        if (allDone) return [{ text: t('common.doneTitle'), onClick: onClose, variant: 'primary' as const }]
        return [
            { text: t('common.submit'), onClick: start, variant: 'primary' as const },
            { text: t('common.cancel'), onClick: onClose, variant: 'secondary' as const },
        ]
    }, [running, hasError, allDone, onClose, t])

    return (
        <CustomModalPS
            isOpen={isOpen}
            onClose={() => {
                if (!running) onClose()
            }}
            title={t('addons.uploadTitle', { name: addonName })}
            text={undefined}
            subText={undefined}
            buttons={buttons}
        >
            {rulesHref && !running && !hasError && !allDone && (
                <div className={st.rulesLine}>
                    <span className={st.rulesFlag}>⚑</span>
                    <span>
                        {t('addons.uploadRules')}{' '}
                        <a href={rulesHref} target="_blank" rel="noreferrer" className={st.rulesLink}>
                            {t('common.linkLabel')}
                        </a>
                    </span>
                </div>
            )}

            <ul className={st.list} aria-live="polite">
                {steps.map(step => {
                    const state = statuses[step.key] ?? 'idle'
                    const pct = progress[step.key] ?? 0
                    const note = notes[step.key]

                    return (
                        <li key={step.key} className={cn(st.row, st[`st_${state}`])}>
                            <span className={st.rowIcon} aria-hidden>
                                {icon(state)}
                            </span>
                            <div className={st.rowTextWrap}>
                                <div className={st.rowLabel}>{step.label}</div>

                                {state !== 'idle' && (
                                    <ProgressBar
                                        className={st.progress}
                                        label={step.label}
                                        value={pct}
                                        status={state === 'done' ? 'complete' : state === 'running' ? 'running' : 'stopped'}
                                    />
                                )}

                                {note && <div className={st.note}>{note}</div>}
                            </div>
                        </li>
                    )
                })}
            </ul>

            {errText && (
                <div className={st.errorInline} role="status">
                    {errText}
                    <ButtonV2 className={st.resetBtn} onClick={reset}>
                        {t('common.reset')}
                    </ButtonV2>
                </div>
            )}
        </CustomModalPS>
    )
}

export default AddonUploadModal
