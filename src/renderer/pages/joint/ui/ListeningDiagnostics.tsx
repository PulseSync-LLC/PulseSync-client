import { Accordion } from '@pulsesync/uikit/layout'
import { useTranslation } from 'react-i18next'

import ParticipantProfile from './ParticipantProfile'

import * as styles from '../joint.module.scss'

import type { ListeningParticipant, ListeningRoom, ListeningView } from '@common/listening/types'

interface Props {
    connection: ListeningView['connection']
    modReady: boolean
    diagnostics: NonNullable<ListeningView['diagnostics']>
    queue?: ListeningRoom['queue']
    participants?: ListeningParticipant[]
    userId?: string | null
}

export default function ListeningDiagnostics({ connection, modReady, diagnostics, queue, participants = [], userId }: Props) {
    const { t } = useTranslation()
    const milliseconds = (value: number | null) =>
        value === null ? t('pages.joint.diagnostics.unknown') : `${value} ${t('pages.joint.diagnostics.ms')}`
    const age = (value: number | null) =>
        value === null ? t('pages.joint.diagnostics.unknown') : t('pages.joint.diagnostics.seconds', { count: Math.ceil(value / 1000) })
    const requestFailures = Object.entries(diagnostics.requestFailures ?? {})

    return (
        <Accordion
            sectionClassName={styles.diagnosticsPanel}
            headerClassName={styles.diagnosticsHeader}
            bodyClassName={styles.diagnosticsBody}
            showDivider={false}
            numbered={false}
            defaultOpen={[]}
            items={[
                {
                    key: 'connection',
                    title: <span className={styles.diagnosticsTitle}>{t('pages.joint.diagnostics.title')}</span>,
                    content: (
                        <dl className={styles.diagnosticValues}>
                            <div>
                                <dt>{t('pages.joint.ui.service')}</dt>
                                <dd>{t('pages.joint.connection.' + connection)}</dd>
                            </div>
                            <div>
                                <dt>{t('pages.joint.diagnostics.mod')}</dt>
                                <dd>{t(modReady ? 'pages.joint.diagnostics.modConnected' : 'pages.joint.diagnostics.modDisconnected')}</dd>
                            </div>
                            {connection !== 'connected' && diagnostics.reconnectAttempt > 0 && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.reconnect')}</dt>
                                    <dd>
                                        {diagnostics.retryInMs === null
                                            ? t('pages.joint.ui.retryAttempt', { attempt: diagnostics.reconnectAttempt })
                                            : t('pages.joint.diagnostics.retry', {
                                                  attempt: diagnostics.reconnectAttempt,
                                                  delay: age(diagnostics.retryInMs),
                                              })}
                                    </dd>
                                </div>
                            )}
                            <div>
                                <dt>{t('pages.joint.diagnostics.rtt')}</dt>
                                <dd>{milliseconds(diagnostics.rttMs)}</dd>
                            </div>
                            <div>
                                <dt>{t('pages.joint.diagnostics.clock')}</dt>
                                <dd>
                                    {diagnostics.clockUncertaintyMs === null
                                        ? t('pages.joint.diagnostics.unknown')
                                        : `±${milliseconds(diagnostics.clockUncertaintyMs)}`}
                                </dd>
                            </div>
                            <div>
                                <dt>{t('pages.joint.diagnostics.snapshot')}</dt>
                                <dd>{age(diagnostics.snapshotAgeMs)}</dd>
                            </div>
                            <div>
                                <dt>{t('pages.joint.diagnostics.source')}</dt>
                                <dd>{age(diagnostics.sourceAgeMs)}</dd>
                            </div>
                            {diagnostics.unsentRequests !== undefined && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.unsentRequests')}</dt>
                                    <dd>{diagnostics.unsentRequests.toLocaleString()}</dd>
                                </div>
                            )}
                            {diagnostics.ackTimeouts !== undefined && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.ackTimeouts')}</dt>
                                    <dd>{diagnostics.ackTimeouts.toLocaleString()}</dd>
                                </div>
                            )}
                            {diagnostics.ackDisconnects !== undefined && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.ackDisconnects')}</dt>
                                    <dd>{diagnostics.ackDisconnects.toLocaleString()}</dd>
                                </div>
                            )}
                            {requestFailures.length > 0 && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.requestFailures')}</dt>
                                    <dd>
                                        <ul className={styles.participantIssues}>
                                            {requestFailures.map(([event, counts]) => (
                                                <li key={event}>
                                                    <code>{event}</code> {t('pages.joint.diagnostics.requestFailureCounts', { ...counts })}
                                                </li>
                                            ))}
                                        </ul>
                                    </dd>
                                </div>
                            )}
                            {diagnostics.resumeAckMs != null && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.resumeAck')}</dt>
                                    <dd>{milliseconds(diagnostics.resumeAckMs)}</dd>
                                </div>
                            )}
                            {diagnostics.resumeSyncMs != null && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.resumeSync')}</dt>
                                    <dd>{milliseconds(diagnostics.resumeSyncMs)}</dd>
                                </div>
                            )}
                            {queue && (
                                <>
                                    <div>
                                        <dt>{t('pages.joint.diagnostics.queue')}</dt>
                                        <dd>
                                            {queue.items.length} ·{' '}
                                            {t(queue.shuffle ? 'pages.joint.diagnostics.shuffleOn' : 'pages.joint.diagnostics.shuffleOff')} ·{' '}
                                            {t(`pages.joint.repeat.${queue.repeatMode ?? 'none'}`)}
                                        </dd>
                                    </div>
                                </>
                            )}
                            {diagnostics.lastDisconnectReason && (
                                <>
                                    <div>
                                        <dt>{t('pages.joint.diagnostics.disconnect')}</dt>
                                        <dd>
                                            {t(`pages.joint.errors.${diagnostics.lastDisconnectReason}`, {
                                                defaultValue: diagnostics.lastDisconnectReason,
                                            })}
                                        </dd>
                                    </div>
                                </>
                            )}
                            {diagnostics.synchronization && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.synchronization')}</dt>
                                    <dd>{t('pages.joint.diagnostics.synchronizationStatus.' + diagnostics.synchronization)}</dd>
                                </div>
                            )}
                            {diagnostics.sourceError && (
                                <>
                                    <div>
                                        <dt>{t('pages.joint.diagnostics.sourceError')}</dt>
                                        <dd>
                                            {t(`pages.joint.errors.${diagnostics.sourceError}`, {
                                                defaultValue: t('pages.joint.errors.PLAYBACK_FAILED'),
                                            })}
                                        </dd>
                                    </div>
                                </>
                            )}
                            {participants.some(
                                participant =>
                                    participant.reason || participant.connection === 'reconnecting' || participant.following === 'unavailable',
                            ) && (
                                <div>
                                    <dt>{t('pages.joint.diagnostics.participantIssues')}</dt>
                                    <dd>
                                        <ul className={styles.participantIssues}>
                                            {participants.map((participant, index) =>
                                                participant.reason ||
                                                participant.connection === 'reconnecting' ||
                                                participant.following === 'unavailable' ? (
                                                    <li key={participant.userId}>
                                                        <ParticipantProfile
                                                            participant={participant}
                                                            index={index}
                                                            self={participant.userId === userId}
                                                            nameOnly
                                                        />
                                                        {': '}
                                                        {t(
                                                            participant.connection === 'reconnecting'
                                                                ? 'pages.joint.participantConnection.reconnecting'
                                                                : participant.reason
                                                                  ? 'pages.joint.reasons.' + participant.reason
                                                                  : 'pages.joint.following.unavailable',
                                                        )}
                                                    </li>
                                                ) : null,
                                            )}
                                        </ul>
                                    </dd>
                                </div>
                            )}
                        </dl>
                    ),
                },
            ]}
        />
    )
}
