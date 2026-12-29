import { type ReactNode, useId, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { FaHeadphones } from 'react-icons/fa6'
import { MdCircle, MdKeyboardArrowDown } from 'react-icons/md'

import { useListening } from '@app/providers/ListeningProvider'
import Scrollbar from '@shared/ui/PSUI/Scrollbar'

import ListeningDiagnostics from './ListeningDiagnostics'
import { RoomSection } from './RoomTransition'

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
    const diagnosticsId = useId()
    const service = !room && loading ? 'connecting' : connection
    const showMusicStatus = !room && service === 'idle'
    const connected = showMusicStatus ? modReady : service === 'connected'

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
                        <div className={styles.roomTools}>
                            {tools}
                            {diagnostics && (
                                <Button
                                    className={styles.diagnosticsToggle}
                                    size="sm"
                                    variant="ghost"
                                    uppercase={false}
                                    icon={<MdKeyboardArrowDown aria-hidden="true" />}
                                    aria-expanded={diagnosticsOpen}
                                    aria-controls={diagnosticsOpen ? diagnosticsId : undefined}
                                    onClick={() => setDiagnosticsOpen(open => !open)}
                                >
                                    {t('pages.joint.ui.diagnostics')}
                                </Button>
                            )}
                        </div>
                    )}
                    <RoomSection id={diagnosticsId} scrollIntoView>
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
                    </RoomSection>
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
