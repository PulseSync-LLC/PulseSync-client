import { useEffect, useId } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'

import { privacyFields, profileAudiences } from '@entities/user/api/profilePrivacy'

import AccountPanel from '../AccountPanel'

import * as panel from '../accountPanel.module.scss'
import * as styles from './privacy.module.scss'

import type { useProfilePrivacy } from '../../model/useProfilePrivacy'

export default function PrivacySettings({ privacy }: { privacy: ReturnType<typeof useProfilePrivacy> }) {
    const { t } = useTranslation()
    const id = useId()
    const { draft, dirty, status, edit, refresh, reset, save } = privacy
    const loading = status === 'idle' || status === 'loading'
    const saving = status === 'saving'
    const showForm = draft && !loading && status !== 'loadError'

    useEffect(() => {
        if (status === 'idle') void refresh()
    }, [refresh, status])

    return (
        <form
            className={styles.form}
            onSubmit={event => {
                event.preventDefault()
                void save()
            }}
        >
            <div className={styles.scrollable}>
                <AccountPanel title={t('settingsModal.sections.privacy')} busy={loading || saving} refreshDisabled={dirty} onRefresh={refresh}>
                    {loading && <p className={panel.notice}>{t('common.loading')}</p>}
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
                                <input
                                    id={`${id}-closed`}
                                    name="closed"
                                    type="checkbox"
                                    role="switch"
                                    className={styles.toggle}
                                    aria-describedby={`${id}-description`}
                                    checked={draft.closed}
                                    disabled={saving}
                                    onChange={event => edit({ closed: event.currentTarget.checked })}
                                />
                            </div>
                            <fieldset className={styles.fields} disabled={draft.closed || saving}>
                                <legend>{t(draft.closed ? 'settingsModal.privacy.paused' : 'settingsModal.privacy.visibility')}</legend>
                                {privacyFields.map(field => {
                                    const fieldId = `${id}-${field}`
                                    const hint = field === 'currentTrack' || field === 'addons' ? t(`settingsModal.privacy.hints.${field}`) : null
                                    return (
                                        <div key={field} className={styles.row}>
                                            <div className={styles.copy}>
                                                <label htmlFor={fieldId}>{t(`settingsModal.privacy.fields.${field}`)}</label>
                                                {hint && <span id={`${fieldId}-hint`}>{hint}</span>}
                                            </div>
                                            <select
                                                id={fieldId}
                                                name={field}
                                                value={draft[field]}
                                                aria-describedby={hint ? `${fieldId}-hint` : undefined}
                                                onChange={event => {
                                                    const audience = profileAudiences.find(value => value === event.currentTarget.value)
                                                    if (audience) edit({ [field]: audience })
                                                }}
                                            >
                                                {profileAudiences.map(value => (
                                                    <option key={value} value={value}>
                                                        {t(`settingsModal.privacy.audience.${value}`)}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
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
                        {status === 'saveError' && t('settingsModal.privacy.saveError')}
                        {status === 'saved' && t('settingsModal.privacy.saved')}
                    </span>
                    {dirty && (
                        <Button type="button" variant="ghost" size="sm" uppercase={false} disabled={saving} onClick={reset}>
                            {t('common.cancel')}
                        </Button>
                    )}
                    <Button type="submit" size="sm" uppercase={false} disabled={!dirty || saving}>
                        {t(saving ? 'changes.saving' : 'changes.saveChanges')}
                    </Button>
                </div>
            )}
        </form>
    )
}
