import { useContext, useState } from 'react'

import { useQuery } from '@apollo/client/react'
import { Button } from '@pulsesync/uikit/actions'
import { Avatar } from '@pulsesync/uikit/data-display'
import { Skeleton } from '@pulsesync/uikit/feedback'
import { useTranslation } from 'react-i18next'
import { LuChevronRight, LuDownload, LuPackageOpen, LuPuzzle } from 'react-icons/lu'
import { Link } from 'react-router'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useModalContext } from '@app/providers/modal'
import getAuthorAddonsQuery from '@entities/addon/api/getAuthorAddons.query'
import userContext from '@entities/user/model/context'
import { staticAsset } from '@shared/lib/staticAssets'

import * as styles from '@widgets/userProfileModal/authorAddons.module.scss'

import type { AuthorAddon } from '@entities/addon/api/getAuthorAddons.query'

const fallbackBanner = staticAsset('assets/images/no_themeBackground.png')

function AddonCard({ addon, canOpen }: { addon: AuthorAddon; canOpen: boolean }) {
    const { t } = useTranslation()
    const { Modals, closeModal } = useModalContext()
    const card = (
        <article className={styles.card}>
            <div className={styles.cover}>
                <img
                    className={styles.banner}
                    src={addon.bannerUrl || fallbackBanner}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={event => {
                        if (event.currentTarget.getAttribute('src') !== fallbackBanner) event.currentTarget.src = fallbackBanner
                    }}
                />
            </div>
            <header className={styles.identity}>
                <Avatar
                    className={styles.icon}
                    src={addon.avatarUrl}
                    shape="rounded"
                    size="md"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    fallback={<LuPuzzle aria-hidden="true" />}
                />
                <hgroup className={styles.details}>
                    <h3>{addon.name}</h3>
                    <p>
                        {t(`store.kind.${addon.type}`)} · {/^v/i.test(addon.version) ? addon.version : `v${addon.version}`}
                    </p>
                </hgroup>
            </header>
            <p className={styles.downloads}>
                <LuDownload aria-hidden="true" />
                {t('profile.addons.downloads', { count: addon.downloadCount })}
            </p>
            {canOpen && <LuChevronRight className={styles.arrow} aria-hidden="true" />}
        </article>
    )

    return canOpen ? (
        <Link className={styles.link} to="/store" state={{ openAddonId: addon.id }} onClick={() => closeModal(Modals.USER_PROFILE)}>
            {card}
        </Link>
    ) : (
        card
    )
}

export default function AuthorAddons({ userId }: { userId: string }) {
    const { t } = useTranslation()
    const { isAutonomousMode, musicInstalled } = useContext(userContext)
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const canOpen =
        !!musicInstalled && !isAutonomousMode && !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientExtensionStoreAccess, false)
    const [page, setPage] = useState(1)
    const [moreStatus, setMoreStatus] = useState<'idle' | 'loading' | 'error'>('idle')
    const { data, loading, error, refetch, fetchMore } = useQuery(getAuthorAddonsQuery, {
        variables: { userId, page: 1 },
        fetchPolicy: 'no-cache',
        context: { queryDeduplication: false },
    })
    const result = data?.getPublicStoreAddons
    const totalDownloads =
        result && result.totalCount > 1 && result.addons.length === result.totalCount
            ? result.addons.reduce((total, addon) => total + addon.downloadCount, 0)
            : null
    const busy = result ? moreStatus === 'loading' : loading
    const failed = error || moreStatus === 'error'

    const loadMore = async () => {
        if (busy) return
        setMoreStatus('loading')
        try {
            await fetchMore({
                variables: { page: page + 1 },
                updateQuery(previous, { fetchMoreResult }) {
                    const current = previous.getPublicStoreAddons.addons
                    const next = fetchMoreResult.getPublicStoreAddons
                    const ids = new Set(current.map(addon => addon.id))
                    return { getPublicStoreAddons: { ...next, addons: [...current, ...next.addons.filter(addon => !ids.has(addon.id))] } }
                },
            })
            setPage(page + 1)
            setMoreStatus('idle')
        } catch {
            setMoreStatus('error')
        }
    }

    return (
        <section className={styles.section} aria-busy={busy}>
            <header className={styles.heading}>
                <h2 className={styles.title}>
                    {t('profile.addons.title')}
                    {result && <span className={styles.count}>{result.totalCount}</span>}
                </h2>
                {totalDownloads !== null && (
                    <p className={styles.total}>
                        <LuDownload aria-hidden="true" />
                        {t('profile.addons.downloads', { count: totalDownloads })}
                    </p>
                )}
            </header>
            {!result && loading && (
                <div className={styles.grid} aria-hidden="true">
                    {[0, 1, 2].map(index => (
                        <Skeleton key={index} height="auto" borderRadius={12} className={styles.skeleton} />
                    ))}
                </div>
            )}
            {result &&
                (result.addons.length ? (
                    <ul className={styles.grid}>
                        {result.addons.map(addon => (
                            <li key={addon.id}>
                                <AddonCard addon={addon} canOpen={canOpen} />
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className={styles.empty}>
                        <LuPackageOpen aria-hidden="true" />
                        {t('store.empty')}
                    </p>
                ))}
            {failed && <p role="status">{t('store.catalog.loadError')}</p>}
            {(error || (result && page < result.totalPages)) && (
                <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    uppercase={false}
                    loading={busy}
                    disabled={busy}
                    onClick={() => (result ? void loadMore() : void refetch().catch(() => undefined))}
                >
                    {t(failed ? 'store.catalog.retry' : 'store.catalog.loadMore')}
                </Button>
            )}
        </section>
    )
}
