import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { CombinedGraphQLErrors } from '@apollo/client/errors'
import { useMutation } from '@apollo/client/react'
import { Button } from '@pulsesync/uikit/actions'
import { Input } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'

import { confirmPrimaryEmailChange, requestPrimaryEmailChange } from '@entities/user/api/primaryEmail.mutations'
import userContext from '@entities/user/model/context'
import toast from '@shared/ui/toast'

import * as styles from './primaryEmail.module.scss'

import type { ConnectionRequests } from '../../model/useConnectionRequests'

type PrimaryEmailProps = Pick<ConnectionRequests, 'pendingEmail' | 'setPendingEmail'> & {
    email: string
    linkedEmails: { email: string; provider: string }[]
    onChanged: (email: string) => void
}

const errors = [
    'INVALID_EMAIL',
    'EMAIL_UNCHANGED',
    'EMAIL_IN_USE',
    'EMAIL_CHANGE_RATE_LIMITED',
    'EMAIL_CHANGE_NOT_FOUND',
    'EMAIL_CHANGE_CODE_INVALID',
    'EMAIL_CHANGE_CODE_EXPIRED',
    'EMAIL_CHANGE_ATTEMPTS_EXCEEDED',
    'EMAIL_CHANGE_SEND_FAILED',
] as const

type EmailError = (typeof errors)[number] | 'failed'

function getEmailError(error: unknown): EmailError {
    if (CombinedGraphQLErrors.is(error)) {
        return errors.find(code => error.errors.some(({ message }) => message.includes(code))) ?? 'failed'
    }
    return 'failed'
}

export default function PrimaryEmail({ email, linkedEmails, onChanged, pendingEmail, setPendingEmail }: PrimaryEmailProps) {
    const { user } = useContext(userContext)
    const { t } = useTranslation()
    const id = useId()
    const section = useRef<HTMLElement>(null)
    const input = useRef<HTMLInputElement>(null)
    const [editing, setEditing] = useState(false)
    const [address, setAddress] = useState(pendingEmail?.email ?? '')
    const [code, setCode] = useState('')
    const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil(((pendingEmail?.resendAt ?? 0) - Date.now()) / 1000)))
    const [error, setError] = useState<EmailError | null>(null)
    const [request, { loading: sending }] = useMutation(requestPrimaryEmailChange, { fetchPolicy: 'no-cache' })
    const [confirm, { loading: confirming }] = useMutation(confirmPrimaryEmailChange, { fetchPolicy: 'no-cache' })
    const busy = sending || confirming
    const verifying = !!pendingEmail
    const mode = verifying ? 'verify' : editing ? 'edit' : 'view'
    const normalized = (pendingEmail?.email ?? address).trim().toLowerCase()
    const current = email.trim().toLowerCase()
    const options = new Map<string, string[]>()
    for (const choice of linkedEmails) {
        const value = choice.email.trim().toLowerCase()
        if (value && value !== current) options.set(value, [...(options.get(value) ?? []), choice.provider])
    }

    useEffect(() => {
        if (!pendingEmail) return
        if (pendingEmail.email === current) {
            setPendingEmail(null)
            setEditing(false)
            setCode('')
            return
        }
        const expire = () => {
            setPendingEmail(null)
            setAddress(pendingEmail.email)
            setCode('')
            setEditing(true)
            setError('EMAIL_CHANGE_CODE_EXPIRED')
        }
        const timeout = window.setTimeout(expire, Math.max(0, pendingEmail.expiresAt - Date.now()))
        return () => window.clearTimeout(timeout)
    }, [current, pendingEmail, setPendingEmail])

    useEffect(() => {
        if (!pendingEmail) return
        const update = () => {
            const seconds = Math.max(0, Math.ceil((pendingEmail.resendAt - Date.now()) / 1000))
            setRemaining(seconds)
            if (!seconds) window.clearInterval(timer)
        }
        const timer = window.setInterval(update, 1000)
        update()
        return () => window.clearInterval(timer)
    }, [pendingEmail])

    useLayoutEffect(() => {
        if (mode !== 'view' && !busy) input.current?.focus()
    }, [mode, error, busy])

    function close() {
        setPendingEmail(null)
        setEditing(false)
        setCode('')
        setAddress('')
        setRemaining(0)
        setError(null)
        requestAnimationFrame(() => section.current?.querySelector('button')?.focus())
    }

    function showError(reason: EmailError) {
        if (['EMAIL_CHANGE_NOT_FOUND', 'EMAIL_CHANGE_CODE_EXPIRED', 'EMAIL_CHANGE_ATTEMPTS_EXCEEDED', 'EMAIL_CHANGE_SEND_FAILED'].includes(reason)) {
            setPendingEmail(null)
            setEditing(true)
            setCode('')
        }
        setError(reason)
        input.current?.focus()
        if (reason === 'EMAIL_CHANGE_CODE_INVALID') input.current?.select()
    }

    async function submit(resend = false) {
        if (busy || (resend && remaining > 0)) return
        const checkingCode = verifying && !resend
        if (checkingCode && !/^\d{6}$/.test(code)) return showError('EMAIL_CHANGE_CODE_INVALID')
        if (!checkingCode && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return showError('INVALID_EMAIL')
        if (!checkingCode && normalized === current) return showError('EMAIL_UNCHANGED')

        setError(null)
        const context = { fetchOptions: { signal: AbortSignal.timeout(30_000) } }
        try {
            let saved
            if (checkingCode) {
                const { data } = await confirm({ variables: { code }, context })
                saved = data?.confirmPrimaryEmailChange
            } else {
                const { data } = await request({ variables: { email: normalized }, context })
                const result = data?.requestPrimaryEmailChange
                if (!result?.ok) return showError('failed')
                if (!result.verified) {
                    setAddress(result.email)
                    setCode('')
                    const now = Date.now()
                    setPendingEmail({ email: result.email, resendAt: now + result.resendAfter * 1000, expiresAt: now + result.expiresIn * 1000 })
                    setRemaining(result.resendAfter)
                    return
                }
                saved = result.user
            }
            if (!saved?.email || saved.id !== user.id) return showError('failed')
            setPendingEmail(null)
            if (!section.current) return
            onChanged(saved.email)
            close()
            toast.custom('success', t('common.doneTitle'), t('settingsModal.email.updated'))
        } catch (reason) {
            showError(getEmailError(reason))
        }
    }

    return (
        <section ref={section} className={styles.card} aria-labelledby={id}>
            <div className={styles.header}>
                <div>
                    <h3 id={id}>{t('settingsModal.email.title')}</h3>
                    <p>{email || t('settingsModal.email.empty')}</p>
                </div>
                {mode === 'view' && (
                    <Button type="button" size="sm" variant="secondary" uppercase={false} onClick={() => setEditing(true)}>
                        {t('settingsModal.email.edit')}
                    </Button>
                )}
            </div>
            {mode !== 'view' && (
                <form
                    aria-labelledby={id}
                    method="post"
                    noValidate
                    onSubmit={event => {
                        event.preventDefault()
                        void submit()
                    }}
                >
                    {verifying && <p role="status">{t('settingsModal.email.sent', { email: pendingEmail.email })}</p>}
                    <label htmlFor={`${id}-input`}>{t(verifying ? 'settingsModal.email.code' : 'settingsModal.email.address')}</label>
                    <Input
                        key={mode}
                        ref={input}
                        id={`${id}-input`}
                        type={verifying ? 'text' : 'email'}
                        name={verifying ? 'code' : 'email'}
                        autoComplete={verifying ? 'one-time-code' : 'email'}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        inputMode={verifying ? 'numeric' : 'email'}
                        required
                        readOnly={busy}
                        aria-invalid={
                            error === 'INVALID_EMAIL' ||
                            error === 'EMAIL_UNCHANGED' ||
                            error === 'EMAIL_IN_USE' ||
                            error === 'EMAIL_CHANGE_CODE_INVALID'
                        }
                        aria-describedby={error ? `${id}-error` : undefined}
                        value={verifying ? code : address}
                        onChange={event => {
                            setError(null)
                            if (verifying) setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                            else setAddress(event.target.value)
                        }}
                    />
                    {error && (
                        <p id={`${id}-error`} className={styles.error} role="alert">
                            {t(`settingsModal.email.${error}`)}
                        </p>
                    )}
                    {!verifying && options.size > 0 && (
                        <>
                            <p>{t('settingsModal.email.linked')}</p>
                            <div className={styles.choices}>
                                {Array.from(options, ([value, providers]) => (
                                    <button
                                        key={value}
                                        type="button"
                                        disabled={busy}
                                        onClick={() => {
                                            setAddress(value)
                                            setError(null)
                                            input.current?.focus()
                                        }}
                                    >
                                        {value} ({providers.join(', ')})
                                    </button>
                                ))}
                            </div>
                        </>
                    )}
                    <div className={styles.actions}>
                        <Button type="button" size="sm" variant="ghost" uppercase={false} disabled={busy} onClick={close}>
                            {t('common.cancel')}
                        </Button>
                        {verifying && (
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                uppercase={false}
                                disabled={busy || remaining > 0}
                                loading={sending}
                                onClick={() => void submit(true)}
                            >
                                {remaining > 0 ? t('settingsModal.email.resendIn', { seconds: remaining }) : t('settingsModal.email.resend')}
                            </Button>
                        )}
                        <Button type="submit" size="sm" uppercase={false} disabled={busy} loading={verifying ? confirming : sending}>
                            {t(
                                verifying
                                    ? 'settingsModal.email.confirm'
                                    : options.has(normalized)
                                      ? 'settingsModal.email.save'
                                      : 'settingsModal.email.send',
                            )}
                        </Button>
                    </div>
                </form>
            )}
        </section>
    )
}
