import { useEffect, useId, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { Slider } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { MdAccessTime, MdEdit } from 'react-icons/md'

import { LISTENING_INVITE_TTL_SECONDS } from '@common/listening/types'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from '../joint.module.scss'

const minMinutes = LISTENING_INVITE_TTL_SECONDS.min / 60
const defaultMinutes = LISTENING_INVITE_TTL_SECONDS.default / 60
const maxMinutes = LISTENING_INVITE_TTL_SECONDS.max / 60
const presets = [minMinutes, 5, defaultMinutes, 30, maxMinutes]

interface Props {
    disabled: boolean
    expiresAt?: number
    ttlSeconds?: number
    onCopy: (ttlSeconds: number) => Promise<void>
}

function TimeLeft({ expiresAt, message = 'timeLeft' }: { expiresAt: number; message?: 'timeLeft' | 'inviteCopyHint' }) {
    const { t } = useTranslation()
    const [minutes, setMinutes] = useState(() => Math.ceil((expiresAt - performance.now()) / 60000))
    useEffect(() => {
        if (minutes <= 1) return
        const tick = window.setTimeout(
            () => setMinutes(Math.ceil((expiresAt - performance.now()) / 60000)),
            Math.ceil(expiresAt - performance.now() - (minutes - 1) * 60000) + 1,
        )
        return () => window.clearTimeout(tick)
    }, [expiresAt, minutes])
    return t(`pages.joint.ui.${message}`, { count: minutes })
}

export default function InviteLifetime({ disabled, expiresAt, ttlSeconds, onCopy }: Props) {
    const { t } = useTranslation()
    const [draft, setDraft] = useState<number | null>(null)
    const hintId = useId()
    const minutes = draft ?? defaultMinutes
    const reuse = expiresAt !== undefined && ttlSeconds === minutes * 60
    const title = t('pages.joint.ui.inviteLifetime')
    const action = expiresAt === undefined ? 'pages.joint.ui.createInvite' : reuse ? 'pages.joint.copyInvite' : 'pages.joint.ui.replaceInvite'
    const formatMinutes = (count: number) => t('pages.joint.ui.inviteMinutes', { count })
    const close = () => setDraft(null)
    const configureSlider = (container: HTMLDivElement | null) => {
        const slider = container?.querySelector<HTMLElement>('[role="slider"]')
        if (!slider) return
        slider.dataset.initialFocus = 'true'
        const titleId = slider.closest('[role="dialog"]')?.getAttribute('aria-labelledby')
        if (titleId) slider.setAttribute('aria-labelledby', titleId)
        slider.setAttribute('aria-valuetext', formatMinutes(minutes))
    }

    return (
        <>
            <TooltipButton as="span" side="top" tooltipText={title}>
                <Button
                    className={styles.lifetime}
                    type="button"
                    size="compact"
                    variant="ghost"
                    uppercase={false}
                    disabled={disabled}
                    aria-haspopup="dialog"
                    aria-description={title}
                    icon={<MdAccessTime aria-hidden="true" />}
                    onClick={() => setDraft(ttlSeconds === undefined ? defaultMinutes : ttlSeconds / 60)}
                >
                    {expiresAt === undefined ? formatMinutes(defaultMinutes) : <TimeLeft key={expiresAt} expiresAt={expiresAt} />}
                    <MdEdit aria-hidden="true" size={15} />
                </Button>
            </TooltipButton>
            <CustomModalPS
                className={styles.inviteModal}
                isOpen={draft !== null}
                onClose={close}
                title={title}
                describedBy={expiresAt === undefined ? undefined : hintId}
                buttons={[
                    { text: t('common.cancel'), variant: 'secondary', onClick: close },
                    {
                        key: 'copy-invite',
                        className: styles.inviteConfirm,
                        text: t(action),
                        disabled,
                        onClick: () => {
                            close()
                            void onCopy(minutes * 60)
                        },
                    },
                ]}
            >
                <div className={styles.inviteDuration} ref={configureSlider}>
                    <Slider
                        unit={t('pages.joint.ui.inviteMinuteUnit')}
                        min={minMinutes}
                        max={maxMinutes}
                        step={1}
                        value={minutes}
                        disabled={disabled}
                        onChange={setDraft}
                    />
                    <div className={styles.invitePresets}>
                        {presets.map(value => (
                            <Button
                                key={value}
                                type="button"
                                variant="secondary"
                                size="compact"
                                uppercase={false}
                                aria-pressed={minutes === value}
                                disabled={disabled}
                                onClick={() => setDraft(value)}
                            >
                                {value === 60 ? t('pages.joint.ui.inviteHour') : formatMinutes(value)}
                            </Button>
                        ))}
                    </div>
                    {expiresAt !== undefined && (
                        <p className={styles.inviteHint} id={hintId} aria-live="polite">
                            {reuse ? (
                                <TimeLeft key={expiresAt} expiresAt={expiresAt} message="inviteCopyHint" />
                            ) : (
                                t('pages.joint.ui.inviteChangeHint')
                            )}
                        </p>
                    )}
                </div>
            </CustomModalPS>
        </>
    )
}
