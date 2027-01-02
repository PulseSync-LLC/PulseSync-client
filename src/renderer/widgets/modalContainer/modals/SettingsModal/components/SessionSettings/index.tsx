import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useIsPresent } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { MdLogout } from 'react-icons/md'

import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

import AccountPanel from '../AccountPanel'
import { closeSession, listSessions, summarizeUserAgent } from './sessions'

import * as styles from '../accountPanel.module.scss'

import type { CloseTarget, Session } from './sessions'

type Status = 'loading' | 'ready' | 'loadError' | 'loginRequired' | 'closing' | 'closed' | 'closeError'

export default function SessionSettings({ onCurrentClosed }: { onCurrentClosed: () => Promise<void> }) {
    const { t, i18n } = useTranslation()
    const id = useId()
    const isPresent = useIsPresent()
    const [sessions, setSessions] = useState<Session[]>([])
    const [revealedSession, setRevealedSession] = useState<Session | null>(null)
    const [status, setStatus] = useState<Status>('loading')
    const [target, setTarget] = useState<CloseTarget | null>(null)
    const request = useRef(0)
    const feedback = useRef<HTMLParagraphElement>(null)
    const busy = status === 'loading' || status === 'closing'
    const error = status === 'loginRequired' || status === 'loadError' || status === 'closeError'
    const dates = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })

    const refresh = useCallback(async (afterClose = false) => {
        const revision = ++request.current
        setRevealedSession(null)
        setStatus('loading')
        const result = await listSessions()
        if (revision !== request.current) return
        if (Array.isArray(result)) {
            setSessions(result)
            setStatus(afterClose ? 'closed' : 'ready')
        } else {
            setSessions([])
            setStatus(result)
        }
    }, [])

    useEffect(() => {
        void refresh()
        return () => {
            request.current++
        }
    }, [refresh])

    useLayoutEffect(() => {
        if (!isPresent || target) setRevealedSession(null)
        else if (status === 'closing') feedback.current?.focus()
    }, [isPresent, status, target])

    async function confirmClose() {
        if (busy || !target) return
        const revision = ++request.current
        setTarget(null)
        setStatus('closing')
        const result = await closeSession(target)
        // A confirmed sign-out still applies if the settings section has unmounted.
        if (result === 'currentClosed') {
            try {
                await onCurrentClosed()
            } catch {
                if (revision === request.current) {
                    setSessions([])
                    setStatus('loginRequired')
                }
            }
            return
        }
        if (revision !== request.current) return
        if (result === 'closed') {
            setSessions(items => items.filter(item => target !== 'all' && item.uuid !== target.uuid))
            await refresh(true)
        } else {
            if (result === 'loginRequired') setSessions([])
            setStatus(result)
        }
    }

    function device(session: Session, labelId?: string) {
        const ua = session.ua?.trim()
        const label = ua && summarizeUserAgent(ua)
        if (labelId && label) {
            return (
                <details className={styles.agent}>
                    <summary id={labelId}>{label}</summary>
                    <p dir="auto">{ua}</p>
                </details>
            )
        }
        let name = label || ua
        if (!ua || /^(?:node|undici)$/i.test(ua)) {
            if (session.current || session.channel === 'app') name = t('settingsModal.sessions.desktop')
            else if (session.channel === 'web') name = t('settingsModal.sessions.web')
            else name = t('settingsModal.sessions.unknownDevice')
        }
        return (
            <strong dir="auto" id={labelId}>
                {name}
            </strong>
        )
    }

    function address(session: Session, index: number) {
        const label = t('settingsModal.sessions.ip')
        const ip = session.ip?.trim()
        if (!ip)
            return (
                <span>
                    {label} {t('common.notAvailable')}
                </span>
            )

        const revealed = revealedSession === session
        return (
            <label className={styles.sessionIp}>
                {label}
                <input
                    type="checkbox"
                    aria-describedby={`${id}-agent-${index} ${id}-expires-${index}`}
                    checked={revealed}
                    disabled={busy || !isPresent}
                    onChange={event => setRevealedSession(event.currentTarget.checked ? session : null)}
                />
                <bdi dir="ltr" aria-hidden={!revealed}>
                    {revealed ? ip : '•'.repeat(ip.length)}
                </bdi>
            </label>
        )
    }

    function expiration(session: Session) {
        const date = new Date(session.expiresIn)
        return Number.isFinite(session.expiresIn) && Number.isFinite(date.getTime())
            ? t('settingsModal.sessions.expires', { date: dates.format(date) })
            : t('common.notAvailable')
    }

    function action(item: CloseTarget) {
        if (item === 'all') return t('settingsModal.sessions.closeAll')
        return t(item.current ? 'settingsModal.sessions.closeCurrent' : 'settingsModal.sessions.close')
    }

    return (
        <AccountPanel title={t('settingsModal.sections.sessions')} busy={busy} onRefresh={refresh}>
            <p className={styles.description}>{t('settingsModal.sessions.description')}</p>
            {status !== 'ready' && (status !== 'loading' || !sessions.length) && (
                <p ref={feedback} className={error ? styles.error : styles.notice} role={error ? 'alert' : 'status'} tabIndex={-1}>
                    {busy ? t('common.loading') : t(`settingsModal.sessions.${status}`)}
                </p>
            )}
            {status === 'ready' && !sessions.length && (
                <p role="status" className={styles.notice}>
                    {t('settingsModal.sessions.empty')}
                </p>
            )}
            {sessions.length > 0 && (
                <>
                    <ul className={styles.list} aria-busy={busy}>
                        {sessions.map((session, index) => (
                            <li className={styles.row} key={session.uuid}>
                                <div id={`${id}-device-${index}`} className={styles.details}>
                                    {session.current && <span className={styles.current}>{t('settingsModal.sessions.current')}</span>}
                                    {device(session, `${id}-agent-${index}`)}
                                    <div className={styles.metadata}>
                                        {address(session, index)}
                                        <span id={`${id}-expires-${index}`}>{expiration(session)}</span>
                                    </div>
                                </div>
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    uppercase={false}
                                    aria-describedby={`${id}-device-${index}`}
                                    disabled={busy || error}
                                    onClick={() => setTarget(session)}
                                >
                                    {action(session)}
                                </Button>
                            </li>
                        ))}
                    </ul>
                    <Button
                        type="button"
                        variant="secondary"
                        className={styles.closeAll}
                        uppercase={false}
                        icon={<MdLogout aria-hidden />}
                        disabled={busy || error}
                        onClick={() => setTarget('all')}
                    >
                        {action('all')}
                    </Button>
                </>
            )}
            <CustomModalPS
                isOpen={target !== null}
                onClose={() => setTarget(null)}
                title={t(target === 'all' ? 'settingsModal.sessions.confirmAllTitle' : 'settingsModal.sessions.confirmTitle')}
                text={
                    target === 'all'
                        ? t('settingsModal.sessions.confirmAll')
                        : t(target?.current ? 'settingsModal.sessions.confirmCurrent' : 'settingsModal.sessions.confirmOther')
                }
                subText={target && target !== 'all' ? <bdi className={styles.deviceInfo}>{device(target)}</bdi> : undefined}
                buttons={[
                    { text: t('common.cancel'), variant: 'secondary', initialFocus: true, onClick: () => setTarget(null) },
                    { text: target ? action(target) : '', variant: 'danger', disabled: busy, onClick: () => void confirmClose() },
                ]}
            />
        </AccountPanel>
    )
}
