import React, { useCallback, useContext, useEffect, useId, useMemo, useReducer, useState } from 'react'

import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { LuCheck, LuChevronRight, LuClock3, LuGift, LuInfo, LuRefreshCw, LuTicket, LuX } from 'react-icons/lu'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useModalContext } from '@app/providers/modal'
import { useNotifications } from '@app/providers/notifications'
import {
    claimSubscriptionGiveawayPrize,
    enterSubscriptionGiveaway,
    loadSubscriptionGiveawayPrizes,
    loadSubscriptionGiveawaysSnapshot,
    type SubscriptionGiveaway,
    type SubscriptionGiveawayPrize,
    type SubscriptionGiveawaysSnapshot,
} from '@entities/subscription/api/subscriptionGiveaways'
import { hasActivePulseSyncSubscription } from '@entities/user/lib/userBadges'
import UserContext from '@entities/user/model/context'
import ButtonV2 from '@shared/ui/buttonV2'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import toast from '@shared/ui/toast'

import GiveawayPrizeCard from './GiveawayPrizeCard'
import { GiveawayListSkeleton, GiveawayLoadingStatus, GiveawayPrizeSkeleton } from './GiveawaySkeleton'

import * as styles from '@widgets/modalContainer/modals/SubscriptionGiveawaysModal.module.scss'

import type { Components } from 'react-markdown'

const EXPANDED_HISTORY_LIMIT = 2

type GiveawayViewModel = {
    giveaway: SubscriptionGiveaway
    endsAtTime: number
    isEnterable: boolean
    hasDeferredClaim: boolean
    isActive: boolean
    hasEntered: boolean
    remainingLabel: string
    actionLabel: string
}

const getTime = (value: string) => {
    const time = new Date(value).getTime()
    return Number.isFinite(time) ? time : null
}

const getPlanType = ({ planCode, planType }: Pick<SubscriptionGiveaway, 'planCode' | 'planType'>) => {
    if (planType) return planType
    const code = planCode.toLowerCase()
    return code.includes('infinite') ? 'infinite' : code.includes('basic') ? 'basic' : null
}

const getPlanDuration = (code: string, months?: number | null) => {
    if (months === 1) return 'monthly'
    if (months === 3) return 'quarterly'
    if (months === 12) return 'yearly'
    if (months) return 'custom'
    if (code.includes('year') || code.includes('annual')) return 'yearly'
    if (code.includes('quarter') || code.includes('3m')) return 'quarterly'
    if (code.includes('month')) return 'monthly'
    return ''
}

const MarkdownLink: Components['a'] = ({ href, children }) => (
    <a href={href ?? '#'} target="_blank" rel="noreferrer">
        {children}
    </a>
)

const GiveawayDescription = ({ text }: { text: string }) => (
    <div className={styles.description}>
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={{ a: MarkdownLink, img: () => null }}>
            {text}
        </ReactMarkdown>
    </div>
)

const SubscriptionGiveawaysModal: React.FC = () => {
    const { t } = useTranslation()
    const { user } = useContext(UserContext)
    const { isExperimentEnabled } = useExperiments()
    const subscriptionPageEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.WebSubscriptionsPage, false)
    const { Modals, closeModal, isModalOpen } = useModalContext()
    const { notifications } = useNotifications()
    const isOpen = isModalOpen(Modals.SUBSCRIPTION_GIVEAWAYS)
    const titleId = useId()
    const [isLoading, setLoading] = useState(true)
    const [preview, setPreview] = useState<SubscriptionGiveawaysSnapshot | null>(null)
    const [joiningId, setJoiningId] = useState<string | null>(null)
    const [focusedJoinId, setFocusedJoinId] = useState<string | null>(null)
    const [historyOpen, setHistoryOpen] = useState<boolean | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [giveaways, setGiveaways] = useState<SubscriptionGiveaway[] | null>(null)
    const [enteredIds, setEnteredIds] = useState<Set<string>>(() => new Set())
    const [currentTime, setCurrentTime] = useState(() => Date.now())
    const [prizeData, setPrizes] = useState<SubscriptionGiveawayPrize[] | null>(null)
    const prizes = prizeData ?? []
    const [claimsThisVisit, setClaimsThisVisit] = useState<Set<string>>(() => new Set())
    const [prizesLoading, setPrizesLoading] = useState(true)
    const [prizeLoadFailed, setPrizeLoadFailed] = useState(false)
    const [prizeRevision, refreshPrizes] = useReducer(value => value + 1, 0)
    const prizeNotice = notifications.find(item => item.type === 'subscription.giveaway.won' && item.payload?.claimRequired === true)
    const latestPrizeNotice = prizeNotice?.id
    const hasInfinite =
        user.badges?.some(badge => badge?.type === 'supporter2') ||
        (user.subscription?.type === 'infinite' && hasActivePulseSyncSubscription(user, currentTime))
    const hasBoostyBasic = user.badges?.some(badge => badge?.type?.trim().toLowerCase() === 'supporter') ?? false

    const close = useCallback(() => closeModal(Modals.SUBSCRIPTION_GIVEAWAYS), [Modals.SUBSCRIPTION_GIVEAWAYS, closeModal])

    const loadGiveaways = useCallback(async () => {
        setLoading(true)
        setError(null)

        try {
            const snapshot = await loadSubscriptionGiveawaysSnapshot({ force: true, onPreview: setPreview })
            setGiveaways(snapshot.giveaways)
            setEnteredIds(current => new Set([...current, ...snapshot.enteredIds]))
        } catch (loadError) {
            console.error('Failed to load subscription giveaways:', loadError)
            setError(t('header.giveaways.loadError'))
        } finally {
            setPreview(null)
            setLoading(false)
        }
    }, [t])

    useEffect(() => {
        if (!isOpen) {
            setPrizes(null)
            setClaimsThisVisit(new Set())
            setHistoryOpen(null)
            setFocusedJoinId(null)
            setPrizesLoading(true)
            setPrizeLoadFailed(false)
            return
        }

        let current = true
        setPrizesLoading(true)
        setPrizeLoadFailed(false)
        void loadSubscriptionGiveawayPrizes()
            .then(result => {
                if (!current) return
                setPrizes(result ?? [])
                if (result === null && latestPrizeNotice) setPrizeLoadFailed(true)
            })
            .catch(() => {
                if (current) setPrizeLoadFailed(true)
            })
            .finally(() => {
                if (current) setPrizesLoading(false)
            })
        return () => {
            current = false
        }
    }, [isOpen, latestPrizeNotice, prizeRevision, hasInfinite, hasBoostyBasic])

    const claimPrize = async (uuid: string, expectedUpgradeDays: number) => {
        // A profile update can refresh the prizes before the claim response arrives.
        setClaimsThisVisit(current => new Set(current).add(uuid))
        try {
            const claim = await claimSubscriptionGiveawayPrize(uuid, expectedUpgradeDays)
            setPrizes(current => current?.map(item => (item.uuid === uuid ? { ...item, ...claim } : item)) ?? null)
        } finally {
            refreshPrizes()
        }
    }

    useEffect(() => {
        if (isOpen) {
            setCurrentTime(Date.now())
            void loadGiveaways()
        }
    }, [isOpen, loadGiveaways, latestPrizeNotice])

    useEffect(() => {
        if (!isOpen) return

        const intervalId = window.setInterval(() => setCurrentTime(Date.now()), 30000)
        return () => window.clearInterval(intervalId)
    }, [isOpen])

    const formatRemaining = useCallback(
        (endsAtTime: number | null) => {
            if (endsAtTime === null) return t('header.giveaways.timeUnknown')

            const diffMs = endsAtTime - currentTime
            if (diffMs <= 0) return t('header.giveaways.ended')

            const totalMinutes = Math.ceil(diffMs / 60000)
            const days = Math.floor(totalMinutes / 1440)
            const hours = Math.floor((totalMinutes % 1440) / 60)
            const minutes = totalMinutes % 60

            if (days > 0) return t('header.giveaways.remainingDays', { days, hours })
            if (hours > 0) return t('header.giveaways.remainingHours', { hours, minutes })
            return t('header.giveaways.remainingMinutes', { minutes })
        },
        [currentTime, t],
    )

    const planNames = {
        basic: t(subscriptionPageEnabled ? 'header.giveaways.planTypes.basic' : 'header.giveaways.boostyPlanTypes.basic'),
        infinite: t(subscriptionPageEnabled ? 'header.giveaways.planTypes.infinite' : 'header.giveaways.boostyPlanTypes.infinite'),
    }

    const formatPlan = (plan: Pick<SubscriptionGiveaway, 'planCode' | 'planType' | 'durationMonths'>, prize = false) => {
        const { planCode, durationMonths } = plan
        const type = getPlanType(plan)
        const typeLabel = type ? planNames[type] : planCode
        const duration = getPlanDuration(planCode.trim().toLowerCase(), durationMonths)
        if (prize && duration === 'monthly') return t('header.giveaways.prizes.monthlyPlan', { type: typeLabel })
        const durationLabel = duration ? t(`header.giveaways.planDurations.${duration}`, { months: durationMonths }) : ''
        if (!durationLabel) return typeLabel
        return t(prize ? 'header.giveaways.prizes.subscriptionPlan' : 'header.giveaways.planDisplay', { duration: durationLabel, type: typeLabel })
    }

    const previewing = giveaways === null && isLoading
    const visibleDraws = giveaways ?? preview?.giveaways
    const visibleEntries = previewing && preview ? preview.enteredIds : enteredIds
    const giveawayItems = useMemo<GiveawayViewModel[]>(() => {
        return (visibleDraws ?? [])
            .map(giveaway => {
                const startsAtTime = getTime(giveaway.startsAt)
                const endsAtTime = getTime(giveaway.endsAt)
                const hasStarted = startsAtTime === null || startsAtTime <= currentTime
                const hasEnded = endsAtTime !== null && endsAtTime <= currentTime
                const hasEntered = visibleEntries.has(giveaway.uuid)
                const isActive = giveaway.status === 'open' && hasStarted && !hasEnded
                const isEnterable = isActive && !hasEntered

                return {
                    giveaway,
                    endsAtTime: endsAtTime ?? Number.MAX_SAFE_INTEGER,
                    isEnterable,
                    hasDeferredClaim: isEnterable && hasInfinite && getPlanType(giveaway) === 'basic',
                    isActive,
                    hasEntered,
                    remainingLabel: formatRemaining(endsAtTime),
                    actionLabel: hasEntered
                        ? t('header.giveaways.entered')
                        : hasEnded
                          ? t('header.giveaways.ended')
                          : !hasStarted
                            ? t('header.giveaways.notStarted')
                            : t('header.giveaways.join'),
                }
            })
            .sort((a, b) => a.endsAtTime - b.endsAtTime)
    }, [currentTime, visibleEntries, formatRemaining, visibleDraws, hasInfinite, t])

    const hasDeferredGiveaways = giveawayItems.some(item => item.hasDeferredClaim)
    const noticeId = `${titleId}-claim-notice`
    const isFeatured = (prize: SubscriptionGiveawayPrize) => prize.prizeStatus === 'available' || claimsThisVisit.has(prize.uuid)
    const featuredPrizes = prizes.filter(isFeatured)
    const pastPrizes = prizes.filter(prize => !isFeatured(prize))
    const historyExpanded = historyOpen ?? pastPrizes.length <= EXPANDED_HISTORY_LIMIT
    const canClaimPrize = featuredPrizes.some(prize => prize.prizeStatus === 'available' && !prize.claimAfterInfinite)
    const loading = isLoading || prizesLoading
    const loadingInitialPrizes = prizesLoading && prizeData === null
    const showPrizeSkeleton = loadingInitialPrizes && !!latestPrizeNotice
    const prizeHint = prizeNotice?.payload
    const previewPlan =
        showPrizeSkeleton && typeof prizeHint?.planCode === 'string'
            ? formatPlan(
                  {
                      planCode: prizeHint.planCode,
                      planType:
                          prizeHint.subscriptionType === 'basic' || prizeHint.subscriptionType === 'infinite' ? prizeHint.subscriptionType : null,
                      durationMonths: typeof prizeHint.durationMonths === 'number' ? prizeHint.durationMonths : null,
                  },
                  true,
              )
            : null
    const noticeText = t('header.giveaways.deferredClaimNotice', planNames)
    const claimNotice = (
        <p className={styles.claimNotice} id={noticeId}>
            <LuInfo size={16} aria-hidden="true" />
            <span>{noticeText}</span>
        </p>
    )

    const handleEnter = useCallback(
        async (item: GiveawayViewModel) => {
            const { giveaway } = item
            setJoiningId(giveaway.uuid)

            try {
                await enterSubscriptionGiveaway(giveaway.uuid)
                setEnteredIds(current => new Set(current).add(giveaway.uuid))
                toast.custom('success', t('header.giveaways.enteredTitle'), t('header.giveaways.enteredText', { title: giveaway.title }))
            } catch (enterError) {
                console.error('Failed to enter subscription giveaway:', enterError)
                toast.custom('error', t('header.giveaways.enterErrorTitle'), t('header.giveaways.enterErrorText'))
            } finally {
                setJoiningId(null)
            }
        },
        [t],
    )

    const renderPrize = (prize: SubscriptionGiveawayPrize) => (
        <GiveawayPrizeCard
            key={prize.uuid}
            prize={prize}
            planLabel={formatPlan(prize.giveaway, true)}
            planNames={planNames}
            claimNoticeId={prize.claimAfterInfinite ? noticeId : undefined}
            onClaim={claimPrize}
        />
    )

    const renderGiveaways = () => {
        if (previewing) {
            if (!giveawayItems.length && (showPrizeSkeleton || prizes.length)) return null
            // Eight compact rows already fill the scrollable area at its maximum height.
            const rows = preview
                ? giveawayItems.slice(0, 8).map(item => ({
                      ...item.giveaway,
                      plan: formatPlan(item.giveaway),
                      remaining: item.remainingLabel,
                      statusLabel: item.isEnterable ? null : item.actionLabel,
                      hasEntered: item.hasEntered,
                  }))
                : null
            return <GiveawayListSkeleton preview={rows} notice={hasDeferredGiveaways ? noticeText : undefined} />
        }
        if (!giveawayItems.length) {
            if (error || prizeLoadFailed || prizes.length) return null
            if (showPrizeSkeleton) return null
            if (loadingInitialPrizes) return <GiveawayListSkeleton preview={[]} />
            return (
                <div className={styles.state}>
                    <LuGift size={26} aria-hidden="true" />
                    <h2>{t('header.giveaways.emptyTitle')}</h2>
                    <p>{t('header.giveaways.emptyText')}</p>
                </div>
            )
        }

        return (
            <section aria-labelledby={`${titleId}-draws`}>
                <h2 className={styles.sectionTitle} id={`${titleId}-draws`}>
                    {t(giveawayItems.every(item => item.isActive) ? 'header.giveaways.active' : 'header.giveaways.listTitle')}
                    <span className={styles.count}>{giveawayItems.length}</span>
                </h2>
                {hasDeferredGiveaways && claimNotice}
                {giveawayItems.map(item => {
                    const { giveaway } = item
                    const isJoining = joiningId === giveaway.uuid
                    // Keep the focused button in the dialog's tab order until focus moves on.
                    const focused = focusedJoinId === giveaway.uuid
                    const showStatus = !item.isEnterable && !isJoining
                    const blocked = !item.isEnterable || isLoading || joiningId !== null
                    const description = giveaway.description?.trim()
                    const nameId = `${titleId}-draw-${giveaway.uuid}`
                    const statusClass = cn(styles.entryStatus, { [styles.entered]: item.hasEntered })
                    const actionLabel = (
                        <>
                            {item.hasEntered && <LuCheck size={16} aria-hidden="true" />}
                            {isJoining ? t('header.giveaways.joining') : item.actionLabel}
                        </>
                    )

                    return (
                        <article key={giveaway.uuid} className={styles.entry} aria-labelledby={nameId}>
                            <div className={styles.entryContent}>
                                <h3 id={nameId}>{giveaway.title}</h3>
                                {description && <GiveawayDescription text={description} />}
                                <div className={styles.metaRow}>
                                    <span className={styles.plan}>{formatPlan(giveaway)}</span>
                                    <span>
                                        <LuTicket size={15} aria-hidden="true" />
                                        {t('header.giveaways.winners', { count: giveaway.winnersCount })}
                                    </span>
                                    <span>
                                        <LuClock3 size={15} aria-hidden="true" />
                                        {item.remainingLabel}
                                    </span>
                                </div>
                            </div>
                            {showStatus && !focused ? (
                                <span className={statusClass} role="status">
                                    {actionLabel}
                                </span>
                            ) : (
                                <ButtonV2
                                    type="button"
                                    className={showStatus ? statusClass : cn(styles.action, styles.join, { [styles.secondary]: canClaimPrize })}
                                    aria-disabled={blocked || undefined}
                                    aria-describedby={item.hasDeferredClaim ? `${nameId} ${noticeId}` : nameId}
                                    onFocus={() => setFocusedJoinId(giveaway.uuid)}
                                    onBlur={() => setFocusedJoinId(null)}
                                    onClick={() => {
                                        if (!blocked) void handleEnter(item)
                                    }}
                                >
                                    {actionLabel}
                                </ButtonV2>
                            )}
                        </article>
                    )
                })}
            </section>
        )
    }

    return (
        <CustomModalPS className={styles.modal} isOpen={isOpen} onClose={close} labelledBy={titleId}>
            <header className={styles.header}>
                <h1 id={titleId}>{t('header.giveaways.title')}</h1>
                <GiveawayLoadingStatus loading={isOpen && loading} />
                <div className={styles.headerActions}>
                    <button
                        type="button"
                        className={cn(styles.iconButton, { [styles.refreshing]: loading })}
                        disabled={loading}
                        onClick={() => {
                            setCurrentTime(Date.now())
                            void loadGiveaways()
                            refreshPrizes()
                        }}
                        aria-label={t('header.giveaways.refresh')}
                    >
                        <LuRefreshCw size={16} aria-hidden="true" />
                    </button>
                    <button type="button" className={styles.iconButton} onClick={close} aria-label={t('header.giveaways.close')}>
                        <LuX size={18} aria-hidden="true" />
                    </button>
                </div>
            </header>
            <div className={cn(styles.list, { [styles.withClaimNotice]: hasDeferredGiveaways })} aria-busy={loading}>
                {showPrizeSkeleton && (
                    <GiveawayPrizeSkeleton
                        plan={previewPlan}
                        source={typeof prizeHint?.giveawayTitle === 'string' ? prizeHint.giveawayTitle : null}
                    />
                )}
                {prizeLoadFailed && (
                    <div role="alert" className={styles.inlineError}>
                        {t('header.giveaways.prizes.loadError')}
                    </div>
                )}
                {featuredPrizes.length > 0 && (
                    <section className={styles.prizes} aria-label={t('header.giveaways.prizes.title')}>
                        {featuredPrizes.map(renderPrize)}
                        {!hasDeferredGiveaways && featuredPrizes.some(prize => prize.claimAfterInfinite) && claimNotice}
                    </section>
                )}
                {error && (
                    <div role="alert" className={styles.inlineError}>
                        {error}
                    </div>
                )}
                {renderGiveaways()}
                {pastPrizes.length > 0 && (
                    <section className={styles.history} aria-labelledby={`${titleId}-history`}>
                        <h2 id={`${titleId}-history`}>
                            <button
                                type="button"
                                className={styles.historyToggle}
                                aria-expanded={historyExpanded}
                                aria-controls={`${titleId}-history-list`}
                                onClick={() => setHistoryOpen(!historyExpanded)}
                            >
                                {t('header.giveaways.prizes.history')}
                                <span className={styles.count}>{pastPrizes.length}</span>
                                <LuChevronRight size={17} aria-hidden="true" />
                            </button>
                        </h2>
                        <div id={`${titleId}-history-list`} hidden={!historyExpanded}>
                            {historyExpanded && pastPrizes.map(renderPrize)}
                        </div>
                    </section>
                )}
            </div>
        </CustomModalPS>
    )
}

export default SubscriptionGiveawaysModal
