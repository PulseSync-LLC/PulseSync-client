import { useEffect, useId, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'
import { LuCircleArrowUp, LuImageOff, LuMegaphone, LuTriangleAlert, LuWrench } from 'react-icons/lu'
import { validate as isUuid, version as uuidVersion } from 'uuid'

import { normalizeSupportedLanguage } from '@app/i18n'
import { useModalContext } from '@app/providers/modal'
import { fetchNextAnnouncement } from '@entities/desktop-announcement/api/announcements'
import { flushAnnouncementEvents, isAnnouncementClosing, queueAnnouncementEvent } from '@entities/desktop-announcement/model/events'
import { announcementRoutes } from '@entities/desktop-announcement/model/types'
import { desktopApi } from '@shared/desktop/desktopApi'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import MarkdownContent from '@shared/ui/PSUI/MarkdownContent'

import * as styles from './DesktopAnnouncementModal.module.scss'

import type { AnnouncementAction, AnnouncementCategory, AnnouncementDelivery } from '@entities/desktop-announcement/model/types'
import type { ModalButton } from '@shared/ui/PSUI/CustomModalPS'
import type { IconType } from 'react-icons'
import type { Components } from 'react-markdown'

const dialogSelector = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]'
const categoryIcons: Record<AnnouncementCategory, IconType> = {
    news: LuMegaphone,
    update: LuCircleArrowUp,
    warning: LuTriangleAlert,
    maintenance: LuWrench,
}

function isForeground() {
    return document.visibilityState === 'visible' && document.hasFocus()
}

function isHttps(value?: string) {
    if (typeof value !== 'string' || !value) return false
    try {
        const url = new URL(value)
        return url.protocol === 'https:' && !url.username && !url.password
    } catch {
        return false
    }
}

function isValidAction(action: AnnouncementAction) {
    if (!isUuid(action?.id) || uuidVersion(action.id) !== 4 || typeof action.label !== 'string' || !action.label.trim()) return false
    switch (action.kind) {
        case 'close':
        case 'settings':
        case 'snooze':
            return action.target == null
        case 'link':
            return isHttps(action.target)
        case 'route':
            return announcementRoutes.some(path => path === action.target)
        case 'addon':
            return isUuid(action.target)
        case 'profile':
            return typeof action.target === 'string' && /^[a-z0-9._]{3,32}$/.test(action.target)
        default:
            return false
    }
}

function isCurrent({ expiresAt, preview }: AnnouncementDelivery) {
    return expiresAt == null ? !preview : Date.parse(expiresAt) > Date.now()
}

function openExternal(url: string) {
    if (isHttps(url)) desktopApi.system.openExternal(url)
}

function AnnouncementImage({ src, alt }: { src?: string; alt?: string }) {
    const { t } = useTranslation()
    const [failedSrc, setFailedSrc] = useState<string>()

    if (!src || !isHttps(src) || src === failedSrc) {
        return (
            <span className={styles.imageFallback}>
                <LuImageOff size={20} aria-hidden />
                {alt || t('desktopAnnouncement.imageUnavailable')}
            </span>
        )
    }

    return <img className={styles.image} src={src} alt={alt ?? ''} referrerPolicy="no-referrer" onError={() => setFailedSrc(src)} />
}

const markdownComponents: Components = {
    a: ({ href, children }) =>
        isHttps(href) ? (
            <a
                href={href}
                onClick={event => {
                    event.preventDefault()
                    if (href) openExternal(href)
                }}
            >
                {children}
            </a>
        ) : (
            <>{children}</>
        ),
    img: ({ src, alt }) => <AnnouncementImage src={src} alt={alt} />,
}

type Props = {
    userId: string
    version: string
    onNavigate: (path: string, options?: { state: { openAddonId: string } }) => void
}

export default function DesktopAnnouncementModal({ userId, version, onNavigate }: Props) {
    const { t, i18n } = useTranslation()
    const locale = normalizeSupportedLanguage(i18n.language)
    const { Modals, openModal, closeModal, isModalOpen } = useModalContext()
    const titleId = useId()
    const modal = Modals.DESKTOP_ANNOUNCEMENT
    const [foreground, setForeground] = useState(() => ({ active: isForeground(), cycle: 0 }))
    const [dialogOpen, setDialogOpen] = useState(() => Boolean(document.querySelector(dialogSelector)))
    const [completedCycle, setCompletedCycle] = useState(-1)
    const [delivery, setDelivery] = useState<AnnouncementDelivery | null>(null)
    const actionTaken = useRef(false)
    const shownDelivery = useRef<AnnouncementDelivery | null>(null)
    const modalBusy = Object.values(Modals).some(name => name !== modal && isModalOpen(name))
    const isOpen = isModalOpen(modal) && delivery !== null

    useEffect(() => {
        const setActive = (active: boolean) => {
            setForeground(previous => (previous.active === active ? previous : { active, cycle: previous.cycle + Number(active) }))
        }
        const syncForeground = () => setActive(isForeground())
        const blur = () => setActive(false)
        syncForeground()
        window.addEventListener('focus', syncForeground)
        window.addEventListener('blur', blur)
        document.addEventListener('visibilitychange', syncForeground)
        return () => {
            window.removeEventListener('focus', syncForeground)
            window.removeEventListener('blur', blur)
            document.removeEventListener('visibilitychange', syncForeground)
        }
    }, [])

    useEffect(() => {
        const syncDialog = () => setDialogOpen(Boolean(document.querySelector(dialogSelector)))
        const hasDialog = (node: Node) => node instanceof Element && (node.matches(dialogSelector) || !!node.querySelector(dialogSelector))
        const observer = new MutationObserver(records => {
            if (records.some(record => record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some(hasDialog))) syncDialog()
        })
        observer.observe(document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['role', 'aria-modal'],
        })
        syncDialog()
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        const flush = () => void flushAnnouncementEvents(userId)
        flush()
        const retry = window.setInterval(flush, 15000)
        window.addEventListener('online', flush)
        return () => {
            window.clearInterval(retry)
            window.removeEventListener('online', flush)
        }
    }, [userId])

    useEffect(() => () => closeModal(modal), [closeModal, modal])

    useEffect(() => {
        const { active, cycle } = foreground
        if (!active || completedCycle === cycle) return
        if (isOpen) {
            setCompletedCycle(cycle)
            return
        }
        if (modalBusy || dialogOpen || !version) return
        const controller = new AbortController()
        let retryTimer: number | undefined
        let retryDelay = 15000
        let reconnected = false

        const retry = () => {
            // The connection can return before the in-flight request reports its failure.
            if (retryTimer === undefined) {
                reconnected = true
                return
            }
            window.clearTimeout(retryTimer)
            retryTimer = undefined
            void load()
        }

        const load = async () => {
            await flushAnnouncementEvents(userId)
            if (controller.signal.aborted) return
            reconnected = false
            let next: AnnouncementDelivery | null
            try {
                next = await fetchNextAnnouncement(userId, version, locale, controller.signal)
            } catch {
                if (controller.signal.aborted) return
                retryTimer = window.setTimeout(retry, reconnected ? 0 : retryDelay)
                retryDelay = reconnected ? 15000 : Math.min(retryDelay * 2, 120000)
                return
            }
            if (controller.signal.aborted || !isForeground() || document.querySelector(dialogSelector)) return
            setCompletedCycle(cycle)
            if (!next || isAnnouncementClosing(userId, next) || !isCurrent(next)) return
            actionTaken.current = false
            setDelivery(next)
            openModal(modal)
        }

        void load()
        window.addEventListener('online', retry)
        return () => {
            controller.abort()
            window.clearTimeout(retryTimer)
            window.removeEventListener('online', retry)
        }
    }, [completedCycle, dialogOpen, foreground, isOpen, locale, modal, modalBusy, openModal, userId, version])

    useEffect(() => {
        if (!isOpen || !delivery?.expiresAt) return
        const expiresAt = Date.parse(delivery.expiresAt)
        let timer: number
        const checkExpiry = () => {
            const remaining = expiresAt - Date.now()
            if (remaining > 0) {
                timer = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647))
                return
            }
            closeModal(modal)
            setDelivery(null)
        }
        checkExpiry()
        return () => window.clearTimeout(timer)
    }, [closeModal, delivery, isOpen, modal])

    useEffect(() => {
        if (!isOpen || !delivery || delivery === shownDelivery.current) return
        shownDelivery.current = delivery
        const { id, deliveryVersion, preview } = delivery
        queueAnnouncementEvent({ id, deliveryVersion, preview, previewExpiresAt: preview ? delivery.expiresAt : undefined, userId, event: 'shown' })
    }, [delivery, isOpen, userId])

    const dismiss = (action?: AnnouncementAction) => {
        if (!isOpen || delivery !== shownDelivery.current || actionTaken.current) return
        actionTaken.current = true
        closeModal(modal)
        setDelivery(null)
        if (!isCurrent(delivery)) return
        const { id, deliveryVersion, preview } = delivery
        queueAnnouncementEvent({
            id,
            deliveryVersion,
            preview,
            previewExpiresAt: preview ? delivery.expiresAt : undefined,
            userId,
            ...(action ? { event: action.kind === 'snooze' ? 'snoozed' : 'clicked', actionId: action.id } : { event: 'dismissed' }),
        })
        if (action?.kind === 'link') openExternal(action.target)
        if (action?.kind === 'route') onNavigate(action.target)
        if (action?.kind === 'addon') onNavigate('/store', { state: { openAddonId: action.target } })
        if (action?.kind === 'profile') openModal(Modals.USER_PROFILE, { profileName: action.target })
        if (action?.kind === 'settings') openModal(Modals.SETTINGS)
    }

    const category = delivery && Object.hasOwn(categoryIcons, delivery.content.category) ? delivery.content.category : 'news'
    const CategoryIcon = categoryIcons[category]
    const actions = delivery?.content.actions.filter(isValidAction) ?? []
    const primaryAction =
        actions.find(action => action.kind !== 'close' && action.kind !== 'snooze') ?? actions.find(action => action.kind === 'snooze') ?? actions[0]
    const buttons: ModalButton[] = actions.map(action => ({
        text: action.label,
        onClick: () => dismiss(action),
        variant: action === primaryAction ? 'primary' : 'secondary',
        className: styles.action,
        initialFocus: action.kind === 'close',
    }))
    if (delivery && !actions.some(action => action.kind === 'close')) {
        buttons.unshift({
            text: t('desktopAnnouncement.close'),
            onClick: () => dismiss(),
            variant: actions.length ? 'secondary' : 'primary',
            className: styles.action,
            initialFocus: true,
        })
    }

    return (
        <CustomModalPS className={styles.modal} isOpen={isOpen} onClose={() => dismiss()} labelledBy={titleId} buttons={buttons}>
            {delivery && (
                <div className={styles.content} tabIndex={0} role="region" aria-labelledby={titleId}>
                    <h1 className={styles.heading} id={titleId} data-category={category}>
                        <span className={styles.icon} aria-hidden>
                            <CategoryIcon size={20} />
                        </span>
                        <span className={styles.title}>
                            <span className={styles.category}>{t(`desktopAnnouncement.category.${category}`)}</span>
                            {delivery.content.title}
                        </span>
                        {delivery.preview && <span className={styles.preview}>{t('desktopAnnouncement.preview')}</span>}
                    </h1>
                    {delivery.content.blocks.map((block, index) =>
                        block.kind === 'text' ? (
                            <MarkdownContent key={index} className={styles.markdown} allowHtml={false} components={markdownComponents}>
                                {block.text}
                            </MarkdownContent>
                        ) : (
                            <AnnouncementImage key={index} src={block.url} alt={block.alt} />
                        ),
                    )}
                </div>
            )}
        </CustomModalPS>
    )
}
