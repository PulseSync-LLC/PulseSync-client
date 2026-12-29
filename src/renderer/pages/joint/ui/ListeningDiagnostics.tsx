import { useTranslation } from 'react-i18next'
import { LuListMusic, LuRadio, LuRefreshCw, LuSend, LuUsersRound } from 'react-icons/lu'

import { ParticipantName } from './ParticipantProfile'

import * as styles from './listeningDiagnostics.module.scss'

import type { ListeningParticipant, ListeningRoom, ListeningView } from '@common/listening/types'
import type { ReactNode } from 'react'
import type { IconType } from 'react-icons'

interface Props {
    connection: ListeningView['connection']
    modReady: boolean
    diagnostics: NonNullable<ListeningView['diagnostics']>
    queue?: ListeningRoom['queue']
    participants?: ListeningParticipant[]
    userId?: string | null
}

function Group({ title, icon: Icon, children, wide }: { title: string; icon: IconType; children: ReactNode; wide?: boolean }) {
    return (
        <section className={styles.group} data-wide={wide}>
            <h3>
                <Icon size={15} aria-hidden="true" />
                {title}
            </h3>
            <dl>{children}</dl>
        </section>
    )
}

function Metric({ label, children, warning }: { label: ReactNode; children: ReactNode; warning?: boolean }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd data-warning={warning}>{children}</dd>
        </div>
    )
}

export default function ListeningDiagnostics({ connection, modReady, diagnostics, queue, participants = [], userId }: Props) {
    const { t } = useTranslation()
    const milliseconds = (value: number | null) =>
        value === null ? t('pages.joint.diagnostics.unknown') : `${value} ${t('pages.joint.diagnostics.ms')}`
    const age = (value: number | null) =>
        value === null ? t('pages.joint.diagnostics.unknown') : t('pages.joint.diagnostics.seconds', { count: Math.ceil(value / 1000) })
    const requestFailures = Object.entries(diagnostics.requestFailures ?? {})
    const { unsentRequests, ackTimeouts, ackDisconnects } = diagnostics

    return (
        <div className={styles.diagnostics}>
            <div className={styles.groups}>
                <Group title={t('pages.joint.diagnostics.connection')} icon={LuRadio}>
                    <Metric label={t('pages.joint.ui.service')}>{t('pages.joint.connection.' + connection)}</Metric>
                    <Metric label={t('pages.joint.diagnostics.mod')} warning={!modReady}>
                        {t(modReady ? 'pages.joint.diagnostics.modConnected' : 'pages.joint.diagnostics.modDisconnected')}
                    </Metric>
                    <Metric label={t('pages.joint.diagnostics.rtt')}>{milliseconds(diagnostics.rttMs)}</Metric>
                    {connection !== 'connected' && diagnostics.reconnectAttempt > 0 && (
                        <Metric label={t('pages.joint.diagnostics.reconnect')} warning>
                            {diagnostics.retryInMs === null
                                ? t('pages.joint.ui.retryAttempt', { attempt: diagnostics.reconnectAttempt })
                                : t('pages.joint.diagnostics.retry', {
                                      attempt: diagnostics.reconnectAttempt,
                                      delay: age(diagnostics.retryInMs),
                                  })}
                        </Metric>
                    )}
                </Group>
                <Group title={t('pages.joint.diagnostics.sync')} icon={LuRefreshCw}>
                    <Metric label={t('pages.joint.diagnostics.clock')}>
                        {diagnostics.clockUncertaintyMs === null
                            ? t('pages.joint.diagnostics.unknown')
                            : `±${milliseconds(diagnostics.clockUncertaintyMs)}`}
                    </Metric>
                    <Metric label={t('pages.joint.diagnostics.snapshot')}>{age(diagnostics.snapshotAgeMs)}</Metric>
                    <Metric label={t('pages.joint.diagnostics.source')}>{age(diagnostics.sourceAgeMs)}</Metric>
                    {diagnostics.synchronization && (
                        <Metric label={t('pages.joint.diagnostics.synchronization')} warning={diagnostics.synchronization === 'timeout'}>
                            {t('pages.joint.diagnostics.synchronizationStatus.' + diagnostics.synchronization)}
                        </Metric>
                    )}
                    {diagnostics.resumeAckMs != null && (
                        <Metric label={t('pages.joint.diagnostics.resumeAck')}>{milliseconds(diagnostics.resumeAckMs)}</Metric>
                    )}
                    {diagnostics.resumeSyncMs != null && (
                        <Metric label={t('pages.joint.diagnostics.resumeSync')}>{milliseconds(diagnostics.resumeSyncMs)}</Metric>
                    )}
                </Group>
                {queue && (
                    <Group title={t('pages.joint.diagnostics.queue')} icon={LuListMusic}>
                        <Metric label={t('pages.joint.diagnostics.tracks')}>{queue.items.length}</Metric>
                        <Metric label={t('pages.joint.diagnostics.shuffle')}>
                            {t(queue.shuffle ? 'pages.joint.diagnostics.shuffleOn' : 'pages.joint.diagnostics.shuffleOff')}
                        </Metric>
                        <Metric label={t('pages.joint.diagnostics.repeat')}>{t(`pages.joint.repeat.${queue.repeatMode ?? 'none'}`)}</Metric>
                    </Group>
                )}
                {(unsentRequests !== undefined || ackTimeouts !== undefined || ackDisconnects !== undefined) && (
                    <Group title={t('pages.joint.diagnostics.requests')} icon={LuSend}>
                        {unsentRequests !== undefined && (
                            <Metric label={t('pages.joint.diagnostics.unsentRequests')} warning={unsentRequests > 0}>
                                {unsentRequests.toLocaleString()}
                            </Metric>
                        )}
                        {ackTimeouts !== undefined && (
                            <Metric label={t('pages.joint.diagnostics.ackTimeouts')} warning={ackTimeouts > 0}>
                                {ackTimeouts.toLocaleString()}
                            </Metric>
                        )}
                        {ackDisconnects !== undefined && (
                            <Metric label={t('pages.joint.diagnostics.ackDisconnects')} warning={ackDisconnects > 0}>
                                {ackDisconnects.toLocaleString()}
                            </Metric>
                        )}
                    </Group>
                )}
                {participants.length > 0 && (
                    <Group title={t('pages.joint.ui.participantLatency')} icon={LuUsersRound} wide={participants.length > 3}>
                        {participants.map((participant, index) => {
                            const self = participant.userId === userId
                            const latency =
                                connection !== 'connected' || participant.connection !== 'online'
                                    ? null
                                    : self
                                      ? diagnostics.rttMs
                                      : (participant.rttMs ?? null)
                            const issue =
                                participant.connection === 'reconnecting'
                                    ? t('pages.joint.participantConnection.reconnecting')
                                    : participant.reason
                                      ? t('pages.joint.reasons.' + participant.reason)
                                      : participant.following === 'unavailable'
                                        ? t('pages.joint.following.unavailable')
                                        : null
                            return (
                                <Metric
                                    key={participant.userId}
                                    label={
                                        <>
                                            <ParticipantName participant={participant} index={index} self={self} />
                                            {issue && <span className={styles.warning}> · {issue}</span>}
                                        </>
                                    }
                                >
                                    {milliseconds(latency)}
                                </Metric>
                            )
                        })}
                    </Group>
                )}
            </div>
            {diagnostics.lastDisconnectReason && (
                <dl className={styles.detail}>
                    <dt>{t('pages.joint.diagnostics.disconnect')}</dt>
                    <dd>
                        {t(`pages.joint.errors.${diagnostics.lastDisconnectReason}`, {
                            defaultValue: diagnostics.lastDisconnectReason,
                        })}
                    </dd>
                </dl>
            )}
            {diagnostics.sourceError && (
                <dl className={styles.detail}>
                    <dt>{t('pages.joint.diagnostics.sourceError')}</dt>
                    <dd>
                        {t(`pages.joint.errors.${diagnostics.sourceError}`, {
                            defaultValue: t('pages.joint.errors.PLAYBACK_FAILED'),
                        })}
                    </dd>
                </dl>
            )}
            {requestFailures.length > 0 && (
                <dl className={styles.detail}>
                    <dt>{t('pages.joint.diagnostics.requestFailures')}</dt>
                    <dd>
                        <ul className={styles.list}>
                            {requestFailures.map(([event, counts]) => (
                                <li key={event}>
                                    <code>{event}</code> {t('pages.joint.diagnostics.requestFailureCounts', { ...counts })}
                                </li>
                            ))}
                        </ul>
                    </dd>
                </dl>
            )}
        </div>
    )
}
