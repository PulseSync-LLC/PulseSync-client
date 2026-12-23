import { type ReactNode, useEffect, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { FaHeadphones } from 'react-icons/fa6'
import { MdChevronRight, MdCircle } from 'react-icons/md'

import { useListening } from '@app/providers/ListeningProvider'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'

import ListeningDiagnostics from './ListeningDiagnostics'

import * as styles from '../joint.module.scss'

interface Props {
    title: string
    nowPlaying?: ReactNode
    detail?: ReactNode
    actions?: ReactNode
    children: ReactNode
    tools?: ReactNode
    footerAction?: ReactNode
}

export default function ListeningLayout({ title, nowPlaying, detail, actions, children, tools, footerAction }: Props) {
    const { t } = useTranslation()
    const { room, connection, loading, modReady, diagnostics, userId } = useListening()
    const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
    const toolsRef = useRef<HTMLDivElement>(null)
    const service = !room && loading ? 'connecting' : connection
    const showMusicStatus = !room && service === 'idle'
    const connected = showMusicStatus ? modReady : service === 'connected'

    useEffect(() => {
        if (diagnosticsOpen) toolsRef.current?.scrollIntoView({ block: 'start' })
    }, [diagnosticsOpen])

    return (
        <div className={styles.room}>
            <header className={styles.toolbar} data-track={Boolean(nowPlaying)}>
                {nowPlaying || (
                    <div className={styles.playback} role="status">
                        <FaHeadphones aria-hidden="true" size={24} />
                        <strong>{title}</strong>
                    </div>
                )}
                {detail && <span className={room ? styles.hostName : styles.createDescription}>{detail}</span>}
                {actions && <div className={styles.roomActions}>{actions}</div>}
            </header>
            <Scrollbar className={styles.roomScroll} classNameInner={styles.roomScrollInner}>
                <div className={styles.roomContent}>
                    {children}
                    {(tools || diagnostics) && (
                        <div className={styles.roomTools} ref={toolsRef}>
                            {tools}
                            {diagnostics && (
                                <Button
                                    className={styles.diagnosticsToggle}
                                    size="sm"
                                    variant="ghost"
                                    uppercase={false}
                                    iconPosition="right"
                                    icon={<MdChevronRight aria-hidden="true" />}
                                    aria-expanded={diagnosticsOpen}
                                    onClick={() => setDiagnosticsOpen(open => !open)}
                                >
                                    {t('pages.joint.ui.diagnostics')}
                                </Button>
                            )}
                        </div>
                    )}
                    {diagnosticsOpen && diagnostics && (
                        <ListeningDiagnostics
                            connection={service}
                            modReady={modReady}
                            diagnostics={diagnostics}
                            queue={room?.queue}
                            participants={room?.participants}
                            userId={userId}
                        />
                    )}
                </div>
            </Scrollbar>
            <footer className={styles.roomFooter}>
                <span className={styles.serviceStatus} data-connected={connected} role="status">
                    <MdCircle aria-hidden="true" size={10} />
                    {showMusicStatus ? (
                        <span>
                            {t('pages.joint.diagnostics.mod')} ·{' '}
                            {t(modReady ? 'pages.joint.diagnostics.modConnected' : 'pages.joint.diagnostics.modDisconnected')}
                        </span>
                    ) : (
                        t('pages.joint.connection.' + service)
                    )}
                </span>
                {footerAction}
            </footer>
        </div>
    )
}
