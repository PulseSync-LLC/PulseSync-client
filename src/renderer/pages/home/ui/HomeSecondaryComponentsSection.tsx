import { useState } from 'react'

import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { HiQuestionMarkCircle } from 'react-icons/hi'
import { MdClose, MdFolderOpen, MdVisibility } from 'react-icons/md'

import { staticAsset } from '@shared/lib/staticAssets'
import ButtonV2 from '@shared/ui/buttonV2'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from './home.module.scss'

import type { WidgetStatus } from '@entities/user/model/context/types'
import type { HomeSecondaryComponent, HomeSecondaryComponentId } from '@pages/home/model/homeDashboard'

type Props = {
    items: HomeSecondaryComponent[]
    widgetStatus: WidgetStatus
    onInstallObsWidget: () => void
    onOpenObsWidgetFolder: () => void
    onOpenObsWidgetPreview: () => void
}

const isMetadataBackedSubcomponent = (itemId: HomeSecondaryComponentId): boolean => {
    return itemId === 'ffmpeg' || itemId === 'ytdlp'
}

export default function HomeSecondaryComponentsSection({
    items,
    widgetStatus,
    onInstallObsWidget,
    onOpenObsWidgetFolder,
    onOpenObsWidgetPreview,
}: Props) {
    const { t } = useTranslation()
    const [helpItem, setHelpItem] = useState<HomeSecondaryComponent | null>(null)
    const closeHelp = () => setHelpItem(null)

    return (
        <section className={styles.panelHollow}>
            <h2 className={styles.panelTitle}>{t('pages.home.auxiliaryComponents')}</h2>
            <div className={styles.secondaryList}>
                {items.map(item => {
                    return (
                        <article className={styles.secondaryItem} key={item.id}>
                            <div className={styles.secondaryItemMain}>
                                <img className={styles.componentLogo} src={staticAsset(`assets/${item.iconAsset}`)} alt="" aria-hidden="true" />

                                <div className={styles.componentMeta}>
                                    <div className={styles.secondaryTitle}>
                                        <span className={styles.componentTitle}>{item.title}</span>
                                        <button
                                            type="button"
                                            className={styles.componentHelpButton}
                                            aria-label={t('pages.home.componentHelpLabel', { name: item.title })}
                                            aria-haspopup="dialog"
                                            onClick={() => setHelpItem(item)}
                                        >
                                            <HiQuestionMarkCircle size={20} aria-hidden="true" />
                                        </button>
                                    </div>
                                    {item.version && (
                                        <div className={cn(styles.componentVersion, styles.animatedComponentVersion)}>{item.version}</div>
                                    )}
                                </div>
                            </div>
                            {item.id === 'obs-widget' ? (
                                <div className={styles.secondaryActions}>
                                    {widgetStatus === 'installed' && (
                                        <>
                                            <ButtonV2
                                                type="button"
                                                className={styles.secondaryIconButton}
                                                onClick={onOpenObsWidgetFolder}
                                                aria-label={t('contextMenu.obsWidget.openFolder')}
                                                title={t('contextMenu.obsWidget.openFolder')}
                                            >
                                                <MdFolderOpen aria-hidden="true" />
                                            </ButtonV2>
                                            <ButtonV2
                                                type="button"
                                                className={styles.secondaryIconButton}
                                                onClick={onOpenObsWidgetPreview}
                                                aria-label={t('contextMenu.obsWidget.openPreview')}
                                                title={t('contextMenu.obsWidget.openPreview')}
                                            >
                                                <MdVisibility aria-hidden="true" />
                                            </ButtonV2>
                                        </>
                                    )}
                                    <ButtonV2
                                        type="button"
                                        className={styles.secondaryActionButton}
                                        onClick={onInstallObsWidget}
                                        disabled={widgetStatus !== 'missing' && widgetStatus !== 'incomplete'}
                                    >
                                        {widgetStatus === 'installed'
                                            ? t('pages.home.installed')
                                            : widgetStatus === 'incomplete'
                                              ? t('obsWidget.repair')
                                              : widgetStatus === 'missing'
                                                ? t('layout.installAction')
                                                : t('common.loading')}
                                    </ButtonV2>
                                </div>
                            ) : isMetadataBackedSubcomponent(item.id) ? (
                                <TooltipButton
                                    side={'right'}
                                    tooltipText={t('pages.home.onDemandInstallHint')}
                                    as="div"
                                    className={styles.secondaryActionTooltip}
                                >
                                    <div className={styles.secondaryActionStatusLabel}>
                                        {item.version ? t('pages.home.installed') : t('pages.home.notInstalled')}
                                        <HiQuestionMarkCircle aria-hidden="true" />
                                    </div>
                                </TooltipButton>
                            ) : (
                                <div className={styles.secondaryStatus}>{t('pages.home.notInstalled')}</div>
                            )}
                        </article>
                    )
                })}
            </div>
            <CustomModalPS
                isOpen={helpItem !== null}
                onClose={closeHelp}
                className={styles.componentHelpModal}
                title={
                    helpItem && (
                        <span className={styles.componentHelpTitle}>
                            <img src={staticAsset(`assets/${helpItem.iconAsset}`)} width={88} height={88} alt="" />
                            {helpItem.title}
                        </span>
                    )
                }
                text={helpItem && t(`pages.home.componentHelp.${helpItem.id}`)}
            >
                <button
                    type="button"
                    className={styles.componentHelpClose}
                    aria-label={t('pages.home.closeComponentHelp')}
                    onClick={closeHelp}
                    data-initial-focus
                >
                    <MdClose size={20} aria-hidden="true" />
                </button>
            </CustomModalPS>
        </section>
    )
}
