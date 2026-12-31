import { useEffect, useRef, useState } from 'react'

import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { LuCheck, LuInfo } from 'react-icons/lu'

import * as styles from './SubscriptionGiveawaysModal.module.scss'

export function GiveawayLoadingStatus({ loading }: { loading: boolean }) {
    const { t } = useTranslation()
    const [message, setMessage] = useState('')
    const previousMessage = useRef('')

    useEffect(() => {
        if (!loading) return
        // Avoid announcing a short cache hit. VoiceOver also skips identical consecutive updates.
        const timer = window.setTimeout(() => {
            const text = t('header.giveaways.loading')
            previousMessage.current = previousMessage.current === text ? `${text}\u00a0` : text
            setMessage(previousMessage.current)
        }, 150)
        return () => {
            window.clearTimeout(timer)
            setMessage('')
        }
    }, [loading, t])

    return (
        <span className={styles.loadingStatus} role="status">
            {message}
        </span>
    )
}

function SkeletonText({ text }: { text: string }) {
    return <span className={cn(styles.skeletonText, styles.skeletonFill)}>{text}</span>
}

export function GiveawayPrizeSkeleton({ plan, source }: { plan: string | null; source: string | null }) {
    const { t } = useTranslation()
    return (
        <article className={cn(styles.prize, styles.skeleton)} inert aria-hidden="true">
            <div className={styles.prizeHeader}>
                <div className={styles.prizeDetails}>
                    <div className={styles.prizeCaption}>
                        <span className={styles.skeletonLine} />
                        <span className={cn(styles.prizeSource, styles.skeletonLine)}>{source}</span>
                    </div>
                    {plan ? (
                        <h3>
                            <SkeletonText text={plan} />
                        </h3>
                    ) : (
                        <h3 className={styles.skeletonLine} />
                    )}
                </div>
                <button className={cn(styles.action, styles.skeletonFill)} type="button" disabled>
                    {t('header.giveaways.prizes.review')}
                </button>
            </div>
        </article>
    )
}

type GiveawayPreview = {
    uuid: string
    title: string
    description?: string | null
    plan: string
    winnersCount: number
    remaining: string
    statusLabel: string | null
    hasEntered: boolean
}

export function GiveawayListSkeleton({ preview, notice }: { preview: GiveawayPreview[] | null; notice?: string }) {
    const { t } = useTranslation()
    // Inert, transparent text preserves wrapping without rendering cached links or actions.
    const rows = preview ?? [null, null]

    if (!rows.length) {
        return (
            <section className={cn(styles.state, styles.skeleton)} inert aria-hidden="true">
                <span className={styles.skeletonFill} />
                <h2 className={styles.skeletonLine}>{t('header.giveaways.emptyTitle')}</h2>
                <p className={styles.skeletonLine}>{t('header.giveaways.emptyText')}</p>
            </section>
        )
    }

    return (
        <section className={styles.skeleton} inert aria-hidden="true">
            <h2 className={styles.sectionTitle}>
                <span className={styles.skeletonLine}>{t('header.giveaways.active')}</span>
                <span className={cn(styles.count, styles.skeletonFill)}>{rows.length}</span>
            </h2>
            {notice && (
                <p className={styles.claimNotice}>
                    <LuInfo size={16} className={styles.skeletonFill} />
                    <span>
                        <SkeletonText text={notice} />
                    </span>
                </p>
            )}
            {rows.map((row, index) => (
                <article key={row?.uuid ?? index} className={styles.entry}>
                    <div className={styles.entryContent}>
                        {row ? (
                            <h3>
                                <SkeletonText text={row.title} />
                            </h3>
                        ) : (
                            <h3 className={styles.skeletonLine} />
                        )}
                        {(row ? row.description?.trim() : index === 0) && (
                            <div className={styles.description}>
                                {row ? (
                                    <p>
                                        <SkeletonText text={row.description?.trim() ?? ''} />
                                    </p>
                                ) : (
                                    <p className={styles.skeletonLine} />
                                )}
                            </div>
                        )}
                        <div className={styles.metaRow}>
                            <span className={cn(styles.plan, styles.skeletonLine)}>{row?.plan}</span>
                            <span className={styles.skeletonLine}>{row && t('header.giveaways.winners', { count: row.winnersCount })}</span>
                            <span className={styles.skeletonLine}>{row?.remaining}</span>
                        </div>
                    </div>
                    {row?.statusLabel ? (
                        <span className={cn(styles.entryStatus, styles.skeletonLine)}>
                            {row.hasEntered && <LuCheck size={16} />}
                            {row.statusLabel}
                        </span>
                    ) : (
                        <button className={cn(styles.action, styles.join, styles.skeletonFill)} type="button" disabled>
                            {t('header.giveaways.join')}
                        </button>
                    )}
                </article>
            ))}
        </section>
    )
}
