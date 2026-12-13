import { useCallback, useEffect, useRef, useState } from 'react'

import cn from 'clsx'
import { useTranslation } from 'react-i18next'

import config from '@common/appConfig'
import { useNews } from '@app/providers/news'
import { desktopApi } from '@shared/desktop/desktopApi'
import ButtonV2 from '@shared/ui/buttonV2'

import * as styles from './home.module.scss'

type NewsImageProps = {
    alt: string
    src: string
    className: string
}

function NewsImage({ alt, src, className }: NewsImageProps) {
    const [hidden, setHidden] = useState(false)

    if (!src || hidden) {
        return null
    }

    return <img className={className} src={src} alt={alt} onError={() => setHidden(true)} />
}

type NewsCardProps = {
    className: string
    descriptionClassName: string
    item: {
        id: number
        slug: string
        title: string
        description: string
        image: string
        date: number
        author: string
    }
    onOpen: (slug: string) => void
    formatDate: (value: number) => string
}

function NewsCard({ className, descriptionClassName, item, onOpen, formatDate }: NewsCardProps) {
    return (
        <article
            className={className}
            onClick={() => onOpen(item.slug)}
            onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onOpen(item.slug)
                }
            }}
            role="button"
            tabIndex={0}
        >
            <div className={styles.newsFeaturedMedia}>
                <div className={styles.newsFeaturedMediaFallback} />
                <NewsImage className={styles.newsFeaturedImage} src={item.image} alt={item.title} />
            </div>

            <div className={styles.newsFeaturedContent}>
                <div className={styles.newsMetaRow}>
                    <span className={styles.newsMetaAuthor}>{item.author}</span>
                    <span className={styles.newsMetaDot}>•</span>
                    <span className={styles.newsMetaDate}>{formatDate(item.date)}</span>
                </div>

                <h3 className={styles.newsFeaturedTitle}>{item.title}</h3>
                <p className={descriptionClassName}>{item.description}</p>
            </div>
        </article>
    )
}

function NewsSkeleton({ visible }: { visible: boolean }) {
    return (
        <div className={cn(styles.newsScroller, styles.newsSkeletonState)} hidden={!visible} aria-hidden="true" inert>
            <div className={styles.newsScrollerInner}>
                {Array.from({ length: 3 }, (_, index) => (
                    <div className={index === 0 ? styles.newsFeaturedCard : styles.newsListItem} key={index}>
                        <div className={cn(styles.newsFeaturedMedia, styles.newsSkeletonShape)} />
                        <div className={styles.newsFeaturedContent}>
                            <div className={cn(styles.newsSkeletonShape, styles.newsSkeletonMeta)} />
                            <div className={cn(styles.newsSkeletonShape, styles.newsSkeletonTitle)} />
                            <div className={cn(styles.newsSkeletonShape, styles.newsSkeletonDescription)} />
                            <div className={cn(styles.newsSkeletonShape, styles.newsSkeletonDescriptionShort)} />
                        </div>
                    </div>
                ))}
            </div>
        </div>
    )
}

export default function HomeNewsSection() {
    const { t, i18n } = useTranslation()
    const { news, loading, error, refresh } = useNews()
    const showSkeleton = loading && news.length === 0
    const loadingStatus = useRef<HTMLSpanElement>(null)

    useEffect(() => {
        if (loadingStatus.current) {
            loadingStatus.current.textContent = showSkeleton ? t('common.loading') : ''
        }
    }, [showSkeleton, t])

    const formatDate = useCallback(
        (value: number) => {
            const date = new Date(Number(value))
            if (Number.isNaN(date.getTime())) {
                return String(value)
            }

            return new Intl.DateTimeFormat(i18n.language, {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
            }).format(date)
        },
        [i18n.language],
    )

    const openArticle = useCallback((slug: string) => {
        if (!slug) {
            return
        }

        desktopApi.system.openExternal(`${config.WEBSITE_URL}/news/${slug}`)
    }, [])

    const openNewsList = useCallback(() => {
        desktopApi.system.openExternal(`${config.WEBSITE_URL}/news`)
    }, [])

    const renderState = () => {
        if (error) {
            return (
                <div className={styles.newsState}>
                    <div className={styles.newsStateTitle}>{t('pages.home.newsError')}</div>
                    <div className={styles.newsStateDescription}>{t('common.fetchFailed')}</div>
                    <ButtonV2 type="button" className={styles.newsStateButton} onClick={() => void refresh()}>
                        {t('common.refresh')}
                    </ButtonV2>
                </div>
            )
        }

        return (
            <div className={styles.newsState}>
                <div className={styles.newsStateTitle}>{t('pages.home.newsEmpty')}</div>
                <div className={styles.newsStateDescription}>{t('pages.home.newsEmptyDescription')}</div>
                <ButtonV2 type="button" className={styles.newsStateButton} onClick={openNewsList}>
                    {t('pages.home.newsOpenAll')}
                </ButtonV2>
            </div>
        )
    }

    return (
        <section className={styles.newsPanel}>
            <div className={styles.newsHeader}>
                <h2 className={styles.panelTitle}>{t('pages.home.news')}</h2>
                {error && news.length > 0 && (
                    <ButtonV2 type="button" className={styles.newsStateButton} onClick={() => void refresh()} title={t('pages.home.newsError')}>
                        {t('common.refresh')}
                    </ButtonV2>
                )}
            </div>

            <span className={styles.newsLoadingStatus} ref={loadingStatus} role="status" />

            <div className={styles.newsBody} aria-busy={loading}>
                <NewsSkeleton visible={showSkeleton} />
                {!showSkeleton && !news.length && renderState()}
                {news.length > 0 && (
                    <div className={styles.newsScroller}>
                        <div className={styles.newsScrollerInner}>
                            {news.map((item, index) => (
                                <NewsCard
                                    key={item.id}
                                    className={index === 0 ? styles.newsFeaturedCard : styles.newsListItem}
                                    descriptionClassName={index === 0 ? styles.newsFeaturedDescription : styles.newsListItemDescription}
                                    item={item}
                                    onOpen={openArticle}
                                    formatDate={formatDate}
                                />
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </section>
    )
}
