import { type FormEvent, useId, useLayoutEffect, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'

import { selectSubscriptionGiveawayPrize, type SubscriptionGiveawayPrize } from '@entities/subscription/api/subscriptionGiveaways'

import * as styles from './SubscriptionGiveawaysModal.module.scss'

type PrizeChoice = 'subscription' | 'compensation'

export default function GiveawayPrizeCard({
    prize,
    planLabel,
    onChange,
    onRefresh,
}: {
    prize: SubscriptionGiveawayPrize
    planLabel: string
    onChange: (uuid: string, status: SubscriptionGiveawayPrize['prizeStatus']) => void
    onRefresh: () => void
}) {
    const { t } = useTranslation()
    const id = useId()
    const [selection, setSelection] = useState<PrizeChoice | null>(null)
    const [username, setUsername] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<'invalidAccount' | 'submitError' | null>(null)
    const canRequest = prize.prizeStatus === 'available'
    const canChoose = canRequest || prize.prizeStatus === 'compensation_rejected'
    const choice = canChoose && (selection !== 'compensation' || canRequest) ? selection : null
    const previousChoice = useRef<PrizeChoice | null>(null)
    const subscriptionButton = useRef<HTMLButtonElement>(null)
    const compensationButton = useRef<HTMLButtonElement>(null)
    const submitButton = useRef<HTMLButtonElement>(null)
    const input = useRef<HTMLInputElement>(null)
    const status = useRef<HTMLSpanElement>(null)

    useLayoutEffect(() => {
        const previous = previousChoice.current
        previousChoice.current = choice
        if (document.activeElement !== document.body) return

        if (previous && !choice) {
            const previousButton = previous === 'compensation' ? compensationButton.current : subscriptionButton.current
            const target = previousButton ?? subscriptionButton.current ?? status.current
            target?.focus()
        } else if (choice && error === 'submitError' && !submitting) {
            submitButton.current?.focus()
        }
    }, [choice, error, submitting])

    const choose = (next: PrizeChoice | null) => {
        setError(null)
        setSelection(next)
    }

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!choice || submitting) return

        const account = username.trim().replace(/^@/, '')
        if (choice === 'compensation' && !/^[\p{L}\p{N}_.-]{1,100}$/u.test(account)) {
            setError('invalidAccount')
            input.current?.focus()
            return
        }

        setError(null)
        setSubmitting(true)
        try {
            const nextStatus = await selectSubscriptionGiveawayPrize(prize.uuid, choice === 'compensation' ? account : undefined)
            onChange(prize.uuid, nextStatus)
            setSelection(null)
            setUsername('')
        } catch {
            setError('submitError')
            onRefresh()
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <article className={styles.card}>
            <div className={styles.cardMain}>
                <h3 id={`${id}-title`} className={styles.title}>
                    {prize.giveaway.title}
                </h3>
                <div className={styles.metaRow}>
                    <span>{planLabel}</span>
                    <span ref={status} role="status" tabIndex={-1}>
                        {t(`header.giveaways.prizes.status.${prize.prizeStatus}`)}
                    </span>
                </div>
                {canChoose && !choice && (
                    <div className={styles.prizeActions}>
                        <button
                            ref={subscriptionButton}
                            type="button"
                            className={styles.action}
                            aria-describedby={`${id}-title`}
                            onClick={() => choose('subscription')}
                        >
                            {t('header.giveaways.prizes.chooseSubscription')}
                        </button>
                        {canRequest && (
                            <button
                                ref={compensationButton}
                                type="button"
                                className={styles.prizeSecondary}
                                aria-describedby={`${id}-title`}
                                onClick={() => choose('compensation')}
                            >
                                {t('header.giveaways.prizes.chooseCompensation')}
                            </button>
                        )}
                    </div>
                )}
                {choice && (
                    <form className={styles.prizeForm} onSubmit={submit} aria-labelledby={`${id}-title`}>
                        {choice === 'compensation' ? (
                            <>
                                <span id={`${id}-hint`}>{t('header.giveaways.prizes.compensationHint')}</span>
                                <label htmlFor={id}>
                                    {t('header.giveaways.prizes.boostyAccount')}
                                    <input
                                        ref={input}
                                        id={id}
                                        name="boostyUsername"
                                        autoFocus
                                        autoCapitalize="none"
                                        autoCorrect="off"
                                        spellCheck={false}
                                        value={username}
                                        aria-invalid={error === 'invalidAccount' || undefined}
                                        aria-describedby={error === 'invalidAccount' ? `${id}-hint ${id}-error` : `${id}-hint`}
                                        onChange={event => {
                                            setUsername(event.target.value)
                                            setError(null)
                                        }}
                                        required
                                        maxLength={101}
                                        disabled={submitting}
                                    />
                                </label>
                            </>
                        ) : (
                            <span id={`${id}-hint`}>{t('header.giveaways.prizes.subscriptionHint')}</span>
                        )}
                        {error && (
                            <div id={`${id}-error`} className={styles.inlineError} role="alert">
                                {t(`header.giveaways.prizes.${error}`)}
                            </div>
                        )}
                        <div className={styles.prizeActions}>
                            <button
                                ref={submitButton}
                                type="submit"
                                className={styles.action}
                                disabled={submitting}
                                aria-describedby={error === 'submitError' ? `${id}-hint ${id}-error` : `${id}-hint`}
                            >
                                {t(
                                    choice === 'compensation'
                                        ? 'header.giveaways.prizes.sendCompensationRequest'
                                        : 'header.giveaways.prizes.activateSubscription',
                                )}
                            </button>
                            <button
                                type="button"
                                className={styles.prizeSecondary}
                                disabled={submitting}
                                autoFocus={choice === 'subscription'}
                                onClick={() => choose(null)}
                            >
                                {t('header.giveaways.prizes.back')}
                            </button>
                        </div>
                    </form>
                )}
            </div>
        </article>
    )
}
