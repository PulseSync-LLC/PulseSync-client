import { useId } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { useTranslation } from 'react-i18next'
import { MdRefresh } from 'react-icons/md'

import * as styles from './accountPanel.module.scss'

import type { ReactNode } from 'react'

interface AccountPanelProps {
    title: string
    busy: boolean
    refreshDisabled?: boolean
    onRefresh: () => Promise<void>
    children: ReactNode
}

export default function AccountPanel({ title, busy, refreshDisabled, onRefresh, children }: AccountPanelProps) {
    const { t } = useTranslation()
    const id = useId()
    return (
        <section className={styles.panel} aria-labelledby={id}>
            <header className={styles.header}>
                <h2 id={id}>{title}</h2>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    uppercase={false}
                    icon={<MdRefresh aria-hidden />}
                    disabled={refreshDisabled}
                    aria-disabled={busy || undefined}
                    onClick={() => {
                        if (!busy) void onRefresh()
                    }}
                >
                    {t('common.refresh')}
                </Button>
            </header>
            {children}
        </section>
    )
}
