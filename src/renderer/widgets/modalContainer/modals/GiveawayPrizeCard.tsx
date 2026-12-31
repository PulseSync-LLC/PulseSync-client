import { type FormEvent, useId, useLayoutEffect, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'
import { LuCircleCheck, LuGift } from 'react-icons/lu'

import ButtonV2 from '@shared/ui/buttonV2'

import * as styles from './SubscriptionGiveawaysModal.module.scss'

import type { SubscriptionGiveawayPrize } from '@entities/subscription/api/subscriptionGiveaways'

export default function GiveawayPrizeCard({
    prize,
    planLabel,
    planNames,
    claimNoticeId,
    onClaim,
}: {
    prize: SubscriptionGiveawayPrize
    planLabel: string
    planNames: { basic: string; infinite: string }
    claimNoticeId?: string
    onClaim: (uuid: string, expectedUpgradeDays: number) => Promise<void>
}) {
    const { t } = useTranslation()
    const id = useId()
    const [previewDays, setPreviewDays] = useState<number | null>(null)
    const [submitting, setSubmitting] = useState(false)
    const [submitFailed, setSubmitFailed] = useState(false)
    const canClaim = prize.prizeStatus === 'available' && !prize.claimAfterInfinite
    const claimed = prize.prizeStatus !== 'available'
    const upgradeDays = prize.upgradeDays ?? 0
    const confirming = canClaim && previewDays === upgradeDays
    const offer = upgradeDays > 0 ? t('header.giveaways.prizes.upgradePlan', { ...planNames, count: upgradeDays }) : planLabel
    const action = !canClaim ? 'status' : confirming ? 'confirm' : 'review'
    const upgradeId = canClaim && upgradeDays > 0 ? `${id}-upgrade` : undefined
    const previousAction = useRef(action)
    const reviewButton = useRef<HTMLButtonElement>(null)
    const status = useRef<HTMLSpanElement>(null)

    useLayoutEffect(() => {
        const previous = previousAction.current
        previousAction.current = action
        if (previous === action || previous === 'status' || action === 'confirm') return

        if (previous === 'confirm') setPreviewDays(null)
        if (document.activeElement === document.body) {
            const target = reviewButton.current && !reviewButton.current.disabled ? reviewButton.current : status.current
            target?.focus()
        }
    }, [action])

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!confirming || previewDays === null || submitting) return

        setSubmitting(true)
        try {
            await onClaim(prize.uuid, previewDays)
        } catch {
            setSubmitFailed(true)
        } finally {
            setPreviewDays(null)
            setSubmitting(false)
        }
    }

    return (
        <article className={styles.prize} aria-labelledby={`${id}-title ${id}-source`} aria-describedby={claimNoticeId}>
            <div className={styles.prizeHeader}>
                <div className={styles.prizeDetails}>
                    <div className={styles.prizeCaption}>
                        <span className={styles.prizeStatus} ref={status} role="status" tabIndex={-1}>
                            {claimed ? <LuCircleCheck size={16} aria-hidden="true" /> : <LuGift size={16} aria-hidden="true" />}
                            {prize.claimAfterInfinite
                                ? t('header.giveaways.prizes.saved')
                                : t(`header.giveaways.prizes.status.${prize.prizeStatus}`, planNames)}
                        </span>
                        <span className={styles.prizeSource} id={`${id}-source`}>
                            {prize.giveaway.title}
                        </span>
                    </div>
                    <h3 id={`${id}-title`}>{offer}</h3>
                </div>
                {action === 'review' && (
                    <ButtonV2
                        ref={reviewButton}
                        type="button"
                        className={styles.action}
                        disabled={submitting}
                        aria-describedby={[`${id}-title`, `${id}-source`, upgradeId].filter(Boolean).join(' ')}
                        onClick={() => {
                            setSubmitFailed(false)
                            setPreviewDays(upgradeDays)
                        }}
                    >
                        {t('header.giveaways.prizes.review')}
                    </ButtonV2>
                )}
            </div>
            {upgradeId && (
                <p className={styles.prizeHint} id={upgradeId}>
                    {t('header.giveaways.prizes.upgradeHint', planNames)}
                </p>
            )}
            {canClaim && submitFailed && (
                <div className={styles.inlineError} role="alert">
                    {t('header.giveaways.prizes.submitError')}
                </div>
            )}
            {action === 'confirm' && (
                <form className={styles.prizeForm} onSubmit={submit} aria-labelledby={`${id}-title ${id}-source`}>
                    <span id={`${id}-hint`}>{t('header.giveaways.prizes.subscriptionHint')}</span>
                    <div className={styles.prizeActions}>
                        <ButtonV2
                            type="submit"
                            className={styles.action}
                            disabled={submitting}
                            aria-describedby={upgradeId ? `${upgradeId} ${id}-hint` : `${id}-hint`}
                        >
                            {t('header.giveaways.prizes.activateSubscription', { plan: offer })}
                        </ButtonV2>
                        <ButtonV2
                            type="button"
                            className={`${styles.action} ${styles.secondary}`}
                            disabled={submitting}
                            autoFocus
                            onClick={() => setPreviewDays(null)}
                        >
                            {t('header.giveaways.prizes.back')}
                        </ButtonV2>
                    </div>
                </form>
            )}
        </article>
    )
}
