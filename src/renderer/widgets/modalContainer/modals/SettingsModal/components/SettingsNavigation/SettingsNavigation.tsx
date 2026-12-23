import React, { useId } from 'react'

import * as styles from '@widgets/modalContainer/modals/SettingsModal/components/SettingsNavigation/SettingsNavigation.module.scss'

import type { SettingsCategorySchema, SettingsSectionId } from '@widgets/modalContainer/modals/SettingsModal/model/types'

interface SettingsNavigationProps {
    activeSection: SettingsSectionId
    categories: SettingsCategorySchema[]
    label: string
    onSelect: (section: SettingsSectionId) => void
}

const SettingsNavigation: React.FC<SettingsNavigationProps> = ({ activeSection, categories, label, onSelect }) => {
    const navigationId = useId()

    return (
        <nav className={styles.sidebar} aria-label={label}>
            {categories.map(category => {
                const titleId = `${navigationId}-${category.id}`

                return (
                    <div className={styles.category} role="group" aria-labelledby={titleId} key={category.id}>
                        <div className={styles.title} id={titleId}>
                            {category.label}
                        </div>
                        <div className={styles.categoryItems}>
                            {category.sections.map(section => {
                                const Icon = section.icon
                                const isActive = activeSection === section.id

                                return (
                                    <button
                                        key={section.id}
                                        type="button"
                                        className={`${styles.item} ${isActive ? styles.itemActive : ''}`}
                                        aria-current={isActive ? 'page' : undefined}
                                        onClick={() => onSelect(section.id)}
                                    >
                                        <Icon size={18} aria-hidden="true" />
                                        <span>{section.label}</span>
                                    </button>
                                )
                            })}
                        </div>
                    </div>
                )
            })}
        </nav>
    )
}

export default SettingsNavigation
