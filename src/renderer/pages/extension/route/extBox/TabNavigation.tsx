import { Tab, TabList, Tabs } from '@pulsesync/uikit/navigation'
import cn from 'clsx'
import { useTranslation } from 'react-i18next'
import { MdFactCheck, MdGavel, MdHistory } from 'react-icons/md'

import { DESCRIPTION_TAB, LICENSE_TAB, PUBLICATION_CHANGELOG_TAB, RELATIONS_TAB } from '@pages/extension/route/extBox/types'
import { staticAsset } from '@shared/lib/staticAssets'

import * as s from './TabNavigation.module.scss'

import type { ActiveTab, DocTab } from '@pages/extension/route/extBox/types'
import type { FC, ReactNode } from 'react'

interface TabItem {
    title: string
    value: string
    icon?: ReactNode
}

interface Props {
    active: ActiveTab
    onChange: (t: ActiveTab) => void
    docs: DocTab[]
    hasPublicationChangelog?: boolean
    hasRelations?: boolean
    showMetadataTab?: boolean
    showSettingsTab?: boolean
}

const TabNavigation: FC<Props> = ({
    active,
    onChange,
    docs,
    hasPublicationChangelog = false,
    hasRelations = false,
    showMetadataTab = false,
    showSettingsTab = true,
}) => {
    const { t } = useTranslation()
    const bookIcon = staticAsset('assets/icons/ui/tab-book.svg')
    const metadataIcon = staticAsset('assets/icons/ui/tab-metadata.svg')
    const settingsIcon = staticAsset('assets/icons/ui/tab-settings.svg')
    const licenseDoc = docs.find(doc => /license|licence/i.test(doc.value || doc.title))
    const licenseHeading = licenseDoc?.content.match(/^\s*#*\s*([^\r\n]*licen[cs]e[^\r\n]*)/im)?.[1]?.trim()
    const licenseTitle = licenseHeading || licenseDoc?.title || t('extensions.tabs.license')
    const changelogDoc = docs.find(doc => /changelog|changes|патчноут/i.test(doc.value || doc.title))

    const tabs: TabItem[] = [
        { title: t('extensions.tabs.description'), value: DESCRIPTION_TAB, icon: <img src={bookIcon} alt="" /> },
        ...(showSettingsTab ? [{ title: t('extensions.tabs.settings'), value: 'Settings', icon: <img src={settingsIcon} alt="" /> }] : []),
        ...(licenseDoc ? [{ title: licenseTitle, value: LICENSE_TAB, icon: <MdGavel aria-hidden /> }] : []),
        ...(changelogDoc
            ? [{ title: changelogDoc.title, value: changelogDoc.value || changelogDoc.title, icon: <MdHistory aria-hidden /> }]
            : hasPublicationChangelog
              ? [{ title: t('extensions.tabs.changelog'), value: PUBLICATION_CHANGELOG_TAB, icon: <MdHistory aria-hidden /> }]
              : []),
        ...(hasRelations ? [{ title: t('extensions.tabs.relations'), value: RELATIONS_TAB, icon: <MdFactCheck aria-hidden="true" /> }] : []),
        ...(showMetadataTab ? [{ title: t('extensions.tabs.metadata'), value: 'Metadata', icon: <img src={metadataIcon} alt="" /> }] : []),
    ]
    return (
        <Tabs value={active} onChange={value => onChange(value as ActiveTab)} className={s.tabs}>
            <TabList className={cn('ps-tabs-flush', s.list)}>
                {tabs.map(tab => (
                    <Tab key={tab.value} value={tab.value} className={s.item}>
                        {tab.icon}
                        <span className={s.label}>{tab.title}</span>
                    </Tab>
                ))}
            </TabList>
        </Tabs>
    )
}

export default TabNavigation
