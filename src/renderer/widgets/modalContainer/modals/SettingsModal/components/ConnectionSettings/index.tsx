import { useId, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { FaDiscord, FaGithub, FaGoogle, FaYandex } from 'react-icons/fa'

import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'

import AccountPanel from '../AccountPanel'
import PrimaryEmail from './PrimaryEmail'
import { useConnections } from './useConnections'

import * as styles from '../accountPanel.module.scss'

import type { ConnectionRequests } from '../../model/useConnectionRequests'
import type { Provider } from '@entities/user/api/oauthProviders'
import type { IconType } from 'react-icons'

const icons: Record<Provider, IconType> = { yandex: FaYandex, discord: FaDiscord, google: FaGoogle, github: FaGithub }

export default function ConnectionSettings({ requests }: { requests: ConnectionRequests }) {
    const { t } = useTranslation()
    const id = useId()
    const { waiting, setWaiting, pendingEmail, setPendingEmail } = requests
    const { account, busy, status, refresh, link, unlink, updateEmail } = useConnections(requests)
    const [confirm, setConfirm] = useState<Provider | null>(null)
    const providers = (Object.keys(icons) as Provider[]).flatMap(provider => {
        const item = account?.getOAuthProviders.find(entry => entry.provider === provider)
        return item ? [{ ...item, provider, name: t(`settingsModal.connections.${provider}`) }] : []
    })
    const lastProvider = providers.filter(item => item.linked).length === 1
    const linkedEmails = providers.flatMap(item => (item.linked && item.email ? [{ provider: item.name, email: item.email }] : []))
    const target = providers.find(item => item.provider === confirm && item.linked)

    return (
        <AccountPanel title={t('settingsModal.sections.connections')} busy={busy} onRefresh={refresh}>
            {status === 'error' && (
                <p role="alert" className={styles.error}>
                    {t('settingsModal.connections.loadError')}
                </p>
            )}
            {status === 'loading' && !account && (
                <p className={styles.notice} role="status">
                    {t('common.loading')}
                </p>
            )}
            {account?.getMe && (
                <>
                    <PrimaryEmail
                        email={account.getMe.email ?? ''}
                        linkedEmails={linkedEmails}
                        onChanged={updateEmail}
                        pendingEmail={pendingEmail}
                        setPendingEmail={setPendingEmail}
                    />
                    <p className={styles.description} id={`${id}-description`}>
                        {t(lastProvider ? 'settingsModal.connections.lastProvider' : 'settingsModal.connections.description')}
                    </p>
                    {waiting && (
                        <div className={styles.waiting}>
                            <p role="status" className={styles.notice}>
                                {t('settingsModal.connections.waiting', { provider: t(`settingsModal.connections.${waiting}`) })}
                            </p>
                            <Button type="button" size="sm" variant="secondary" uppercase={false} onClick={() => setWaiting(null)}>
                                {t('settingsModal.connections.stopWaiting')}
                            </Button>
                        </div>
                    )}
                    <ul className={styles.list} aria-busy={busy} aria-describedby={`${id}-description`}>
                        {providers.map(({ provider, name, linked, email }) => {
                            const Icon = icons[provider]
                            return (
                                <li className={`${styles.row} ${styles.connection}`} key={provider}>
                                    <span className={styles.icon} aria-hidden="true">
                                        <Icon />
                                    </span>
                                    <div className={styles.details} id={`${id}-${provider}`}>
                                        <strong>{name}</strong>
                                        <span dir="auto">
                                            {linked ? email || t('settingsModal.connections.linked') : t('settingsModal.connections.unlinked')}
                                        </span>
                                    </div>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant={linked ? 'secondary' : 'primary'}
                                        uppercase={false}
                                        aria-describedby={`${id}-${provider}`}
                                        disabled={busy || status === 'error' || !!waiting || (linked && lastProvider)}
                                        onClick={() => (linked ? setConfirm(provider) : void link(provider))}
                                    >
                                        {t(linked ? 'settingsModal.connections.unlink' : 'settingsModal.connections.link')}
                                    </Button>
                                </li>
                            )
                        })}
                    </ul>
                </>
            )}
            <CustomModalPS
                isOpen={!!target && !lastProvider}
                onClose={() => setConfirm(null)}
                title={t('settingsModal.connections.confirmTitle', { provider: target?.name })}
                text={t('settingsModal.connections.confirmText')}
                subText={target?.email ? <bdi>{target.email}</bdi> : undefined}
                buttons={[
                    { text: t('common.cancel'), variant: 'secondary', initialFocus: true, onClick: () => setConfirm(null) },
                    {
                        text: t('settingsModal.connections.unlink'),
                        variant: 'danger',
                        disabled: busy || status === 'error',
                        onClick: () => {
                            setConfirm(null)
                            if (target && !lastProvider) void unlink(target.provider)
                        },
                    },
                ]}
            />
        </AccountPanel>
    )
}
