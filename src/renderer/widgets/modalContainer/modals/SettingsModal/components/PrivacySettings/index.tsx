import { useEffect, useId } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { Checkbox, DropdownSelect } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'

import { interactionFields, privacyFields, profileAudiences } from '@entities/user/api/profilePrivacy'

import AccountPanel from '../AccountPanel'

import * as panel from '../accountPanel.module.scss'
import * as styles from './privacy.module.scss'

import type { useProfilePrivacy } from '../../model/useProfilePrivacy'
import type { DropdownSelectProps } from '@pulsesync/uikit/inputs'

type PrivacyRowProps<T extends string> = DropdownSelectProps<T> & { id: string; label: string; hint?: string }

function PrivacyRow<T extends string>({ id, label, hint, ...select }: PrivacyRowProps<T>) {
    return (
        <div className={styles.row}>
            <div className={styles.copy}>
                <label id={`${id}-label`} htmlFor={id}>
                    {label}
                </label>
                {hint && <span id={`${id}-hint`}>{hint}</span>}
            </div>
            <DropdownSelect {...select} id={id} aria-labelledby={`${id}-label`} aria-describedby={hint ? `${id}-hint` : undefined} />
        </div>
    )
}

export default function PrivacySettings({ privacy }: { privacy: ReturnType<typeof useProfilePrivacy> }) {
    const { t } = useTranslation()
    const id = useId()
    const { draft, dirty, status, edit, refresh, reset, save } = privacy
    const loading = status === 'idle' || status === 'loading'
    const saving = status === 'saving'
    const busy = loading || saving
    const audiences = profileAudiences.map(value => ({ value, label: t(`settingsModal.privacy.audience.${value}`) }))
    const showForm = draft && status !== 'loadError'

    useEffect(() => {
        if (status === 'idle') void refresh()
    }, [refresh, status])

    return (
        <form
            aria-busy={busy}
            className={styles.form}
            onSubmit={event => {
                event.preventDefault()
                void save()
            }}
        >
            <div className={styles.scrollable}>
                <AccountPanel title={t('settingsModal.sections.privacy')} busy={busy} refreshDisabled={dirty} onRefresh={refresh}>
                    {loading && !draft && <p className={panel.notice}>{t('common.loading')}</p>}
                    {status === 'loadError' && (
                        <p role="alert" className={panel.error}>
                            {t('settingsModal.privacy.loadError')}
                        </p>
                    )}
                    {showForm && (
                        <>
                            <div className={styles.closed}>
                                <div className={styles.copy}>
                                    <label htmlFor={`${id}-closed`}>{t('settingsModal.privacy.closed')}</label>
                                    <span id={`${id}-description`}>{t('settingsModal.privacy.description')}</span>
                                </div>
                                <Checkbox
                                    id={`${id}-closed`}
                                    name="closed"
                                    aria-describedby={`${id}-description`}
                                    checked={draft.closed}
                                    disabled={busy}
                                    onChange={event => edit({ closed: event.currentTarget.checked })}
                                />
                            </div>
                            <fieldset className={styles.fields} disabled={draft.closed || busy}>
                                <legend>{t('settingsModal.privacy.visibility')}</legend>
                                {privacyFields.map(field => (
                                    <PrivacyRow
                                        key={field}
                                        id={`${id}-${field}`}
                                        label={t(`settingsModal.privacy.fields.${field}`)}
                                        hint={field === 'currentTrack' || field === 'addons' ? t(`settingsModal.privacy.hints.${field}`) : undefined}
                                        value={draft[field]}
                                        options={audiences}
                                        disabled={draft.closed || busy}
                                        onChange={value => edit({ [field]: value })}
                                    />
                                ))}
                            </fieldset>

                            <fieldset className={styles.fields} disabled={busy}>
                                <legend>{t('settingsModal.privacy.interactions')}</legend>
                                {interactionFields.map(field => {
                                    const allowed = field === 'allowFriendRequests' ? 'EVERYONE' : 'FRIENDS'
                                    return (
                                        <PrivacyRow
                                            key={field}
                                            id={`${id}-${field}`}
                                            label={t(`settingsModal.privacy.fields.${field}`)}
                                            value={draft[field] ? allowed : 'NOBODY'}
                                            options={[
                                                { value: allowed, label: t(`settingsModal.privacy.audience.${allowed}`) },
                                                { value: 'NOBODY', label: t('settingsModal.privacy.audience.NOBODY') },
                                            ]}
                                            disabled={busy}
                                            onChange={value => edit({ [field]: value === allowed })}
                                        />
                                    )
                                })}
                            </fieldset>
                        </>
                    )}
                </AccountPanel>
            </div>
            {showForm && (
                <div className={styles.actions}>
                    <span role="status" className={status === 'saveError' ? panel.error : panel.notice}>
                        {status === 'ready' && dirty && t('changes.unsavedWarning')}
                        {saving && t('changes.saving')}
                        {status === 'saveError' && t('settingsModal.privacy.saveError')}
                        {status === 'saved' && t('settingsModal.privacy.saved')}
                    </span>
                    <Button type="button" variant="ghost" size="sm" uppercase={false} disabled={!dirty || busy} onClick={reset}>
                        {t('common.cancel')}
                    </Button>
                    <Button type="submit" size="sm" uppercase={false} disabled={!dirty || busy}>
                        {t('changes.saveChanges')}
                    </Button>
                </div>
            )}
        </form>
    )
}
