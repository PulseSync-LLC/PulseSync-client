import { useEffect, useRef, useState } from 'react'

import { Badge } from '@pulsesync/uikit/data-display'
import { useTranslation } from 'react-i18next'

import { useModalContext } from '@app/providers/modal'
import { fetchNextAnnouncement } from '@entities/desktop-announcement/api/announcements'
import { flushAnnouncementEvents, isAnnouncementClosing, queueAnnouncementEvent } from '@entities/desktop-announcement/model/events'
import { announcementRoutes } from '@entities/desktop-announcement/model/types'
import { desktopApi } from '@shared/desktop/desktopApi'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import MarkdownContent from '@shared/ui/PSUI/MarkdownContent'

import * as styles from './DesktopAnnouncementModal.module.scss'

import type { AnnouncementAction, AnnouncementDelivery } from '@entities/desktop-announcement/model/types'
import type { ModalButton } from '@shared/ui/PSUI/CustomModalPS'
import type { Components } from 'react-markdown'

const dialogSelector = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]'

function isForeground() {
    return document.visibilityState === 'visible' && document.hasFocus()
}

function isHttps(value?: string) {
    if (!value) return false
    try {
        const url = new URL(value)
        return url.protocol === 'https:' && !url.username && !url.password
    } catch {
        return false
    }
}

function openExternal(url: string) {
    if (isHttps(url)) desktopApi.system.openExternal(url)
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
    img: ({ src, alt }) => (isHttps(src) ? <img className={styles.image} src={src} alt={alt ?? ''} referrerPolicy="no-referrer" /> : null),
}

type Props = {
    userId: string
    version: string
    onNavigate: (path: string) => void
}

export default function DesktopAnnouncementModal({ userId, version, onNavigate }: Props) {
    const { t } = useTranslation()
    const { Modals, openModal, closeModal, isModalOpen } = useModalContext()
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
        void (async () => {
            await flushAnnouncementEvents(userId)
            if (controller.signal.aborted) return
            const next = await fetchNextAnnouncement(userId, version, controller.signal).catch(() => null)
            if (controller.signal.aborted || !isForeground() || document.querySelector(dialogSelector)) return
            setCompletedCycle(cycle)
            if (!next || isAnnouncementClosing(userId, next) || (next.expiresAt && Date.parse(next.expiresAt) <= Date.now())) return
            actionTaken.current = false
            setDelivery(next)
            openModal(modal)
        })()
        return () => controller.abort()
    }, [completedCycle, dialogOpen, foreground, isOpen, modal, modalBusy, openModal, userId, version])

    useEffect(() => {
        if (!isOpen || !delivery || delivery === shownDelivery.current) return
        shownDelivery.current = delivery
        const { id, deliveryVersion, preview } = delivery
        queueAnnouncementEvent({ id, deliveryVersion, preview, userId, event: 'shown' })
    }, [delivery, isOpen, userId])

    const dismiss = (action?: AnnouncementAction) => {
        if (!delivery || actionTaken.current) return
        actionTaken.current = true
        const { id, deliveryVersion, preview } = delivery
        queueAnnouncementEvent({
            id,
            deliveryVersion,
            preview,
            userId,
            ...(action ? { event: 'clicked', actionId: action.id } : { event: 'dismissed' }),
        })
        closeModal(modal)
        if (action?.kind === 'link') openExternal(action.target)
        if (action?.kind === 'route' && announcementRoutes.some(path => path === action.target)) onNavigate(action.target)
    }

    const actions = delivery?.content.actions ?? []
    const primaryAction = actions.find(action => action.kind !== 'close') ?? actions[0]
    const buttons: ModalButton[] = actions.map(action => ({
        text: action.label,
        onClick: () => dismiss(action),
        variant: action === primaryAction ? 'primary' : 'secondary',
    }))
    if (delivery && !actions.some(action => action.kind === 'close')) {
        buttons.unshift({
            text: t('desktopAnnouncement.close'),
            onClick: () => dismiss(),
            variant: actions.length ? 'secondary' : 'primary',
        })
    }

    return (
        <CustomModalPS
            className={styles.modal}
            isOpen={isOpen}
            onClose={() => dismiss()}
            title={
                delivery && (
                    <div className={styles.heading}>
                        <span>{delivery.content.title}</span>
                        {delivery.preview && (
                            <Badge variant="neutral" size="sm" uppercase={false}>
                                {t('desktopAnnouncement.preview')}
                            </Badge>
                        )}
                    </div>
                )
            }
            buttons={buttons}
        >
            {delivery && (
                <div className={styles.content}>
                    {delivery.content.blocks.map((block, index) =>
                        block.kind === 'text' ? (
                            <MarkdownContent key={index} className={styles.markdown} allowHtml={false} components={markdownComponents}>
                                {block.text}
                            </MarkdownContent>
                        ) : isHttps(block.url) ? (
                            <img key={index} className={styles.image} src={block.url} alt={block.alt} referrerPolicy="no-referrer" />
                        ) : null,
                    )}
                </div>
            )}
        </CustomModalPS>
    )
}
