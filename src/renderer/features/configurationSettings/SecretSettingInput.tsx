import { useId, useState } from 'react'

import { useTranslation } from 'react-i18next'

import ButtonV2 from '@shared/ui/buttonV2'
import toast from '@shared/ui/toast'

import * as css from '@features/configurationSettings/ConfigurationSettings.module.scss'

import type { TextItem } from '@features/configurationSettings/types'

type Props = {
    item: TextItem
    save: (key: string, value: string | null) => Promise<boolean>
}

export default function SecretSettingInput({ item, save }: Props) {
    const { t } = useTranslation()
    const inputId = useId()
    const [value, setValue] = useState('')
    const [pending, setPending] = useState(false)
    const update = async (next: string | null) => {
        setPending(true)
        try {
            if (!(await save(item.id, next))) throw new Error('Secret settings write failed')
            setValue('')
            toast.custom('success', t('settingsModal.secretSaved'))
        } catch {
            toast.custom('error', t('common.errorTitleShort'), t('settingsModal.secretError'))
        } finally {
            setPending(false)
        }
    }

    return (
        <div className={css.secretInput}>
            <label htmlFor={inputId}>{item.name}</label>
            {item.description && <span id={`${inputId}-description`}>{item.description}</span>}
            <input
                id={inputId}
                type="password"
                autoComplete="new-password"
                aria-describedby={item.description ? `${inputId}-description` : undefined}
                maxLength={8192}
                value={value}
                disabled={pending}
                onChange={event => setValue(event.target.value)}
            />
            <div className={css.actionRow}>
                <ButtonV2 type="button" disabled={pending} onClick={() => void update(null)}>
                    {t('common.delete')}
                </ButtonV2>
                <ButtonV2 type="button" disabled={pending || !value} onClick={() => void update(value)}>
                    {t('settingsModal.saveSecret')}
                </ButtonV2>
            </div>
        </div>
    )
}
