import { Button, IconButton } from '@pulsesync/uikit/actions'
import { Avatar } from '@pulsesync/uikit/data-display'
import { AnimatePresence } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { MdClose, MdPersonAddAlt } from 'react-icons/md'

import { useListeningNotifications } from '@app/providers/ListeningNotificationsProvider'
import { getAvatarMediaUrls } from '@shared/lib/mediaVariants'
import TooltipButton from '@shared/ui/tooltip_button'

import { RoomRow, RoomSection } from './RoomTransition'

import * as styles from '../joint.module.scss'

export default function RoomRequests({ disabled }: { disabled: boolean }) {
    const { t } = useTranslation()
    const { requests, pending, error, retry, run, hide, canRun } = useListeningNotifications()
    return (
        <RoomSection>
            {(requests.length > 0 || !!error) && (
                <section className={styles.panel} aria-labelledby="listening-requests-title">
                    <div className={styles.sectionHeader}>
                        <h2 id="listening-requests-title">{t('pages.joint.ui.requestsTitle')}</h2>
                        {requests.length > 0 && <span className={styles.count}>{requests.length}</span>}
                    </div>
                    {error && (
                        <div className={styles.actions} role="alert">
                            <p className={styles.hint}>{t('pages.joint.ui.requestsLoadError')}</p>
                            <Button type="button" size="compact" variant="secondary" uppercase={false} onClick={retry}>
                                {t('pages.friends.retry')}
                            </Button>
                        </div>
                    )}
                    {!!requests.length && (
                        <ul className={styles.participants}>
                            <AnimatePresence initial={false}>
                                {requests.map(item => {
                                    const name =
                                        typeof item.payload?.name === 'string'
                                            ? item.payload.name
                                            : t('header.notifications.items.friendFallbackName')
                                    const avatar = getAvatarMediaUrls({
                                        hash: typeof item.payload?.avatarHash === 'string' ? item.payload.avatarHash : null,
                                        ext: typeof item.payload?.avatarType === 'string' ? item.payload.avatarType : null,
                                    })
                                    const approving = item.payload?.autoJoin === true
                                    const action = t(approving ? 'header.notifications.approveShort' : 'header.notifications.inviteShort')
                                    return (
                                        <RoomRow key={item.id}>
                                            <div className={styles.requestRow}>
                                                <Avatar
                                                    size="sm"
                                                    shape="rounded"
                                                    src={avatar?.src}
                                                    srcSet={avatar?.srcSet}
                                                    sizes="32px"
                                                    fallback={Array.from(name)[0]}
                                                />
                                                <div className={styles.participantInfo}>
                                                    <span className={styles.requestName}>{name}</span>
                                                    <span className={styles.hint}>{t('pages.joint.ui.requestHint')}</span>
                                                </div>
                                                <div className={styles.requestActions}>
                                                    <Button
                                                        type="button"
                                                        variant="primary"
                                                        size="compact"
                                                        uppercase={false}
                                                        icon={<MdPersonAddAlt aria-hidden="true" />}
                                                        aria-label={`${action} · ${name}`}
                                                        disabled={disabled || pending || !canRun(item)}
                                                        onClick={() => void run(item)}
                                                    >
                                                        {action}
                                                    </Button>
                                                    <TooltipButton as="span" side="top" tooltipText={t('pages.joint.ui.hideRequest')}>
                                                        <IconButton
                                                            type="button"
                                                            variant="ghost"
                                                            size="compact"
                                                            aria-label={t('pages.joint.ui.hideRequest')}
                                                            disabled={pending}
                                                            onClick={() => hide(item)}
                                                        >
                                                            <MdClose aria-hidden="true" />
                                                        </IconButton>
                                                    </TooltipButton>
                                                </div>
                                            </div>
                                        </RoomRow>
                                    )
                                })}
                            </AnimatePresence>
                        </ul>
                    )}
                </section>
            )}
        </RoomSection>
    )
}
