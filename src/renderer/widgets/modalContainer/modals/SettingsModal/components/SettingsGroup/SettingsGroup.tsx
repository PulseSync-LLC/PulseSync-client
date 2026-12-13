import React, { useId } from 'react'

import { MdExpandMore } from 'react-icons/md'

import SettingsControl from '@widgets/modalContainer/modals/SettingsModal/components/SettingsControl'

import * as styles from '@widgets/modalContainer/modals/SettingsModal/components/SettingsGroup/SettingsGroup.module.scss'

import type { SettingsGroupSchema } from '@widgets/modalContainer/modals/SettingsModal/model/types'

interface SettingsGroupProps {
    group: SettingsGroupSchema
}

const SettingsGroup: React.FC<SettingsGroupProps> = ({ group }) => {
    const groupId = useId()
    const titleId = `${groupId}-title`
    const choices = group.segmented ? group.items.filter(item => item.kind === 'choice') : []
    const tabbableChoice = choices.find(item => item.selected && !item.disabled) ?? choices.find(item => !item.disabled)
    const heading = (
        <>
            <span className={styles.title} id={titleId}>
                {group.title}
            </span>
            {group.meta && <span className={styles.meta}>{group.meta}</span>}
        </>
    )
    const items = group.segmented ? (
        <div className={styles.segments} role="radiogroup" aria-labelledby={titleId}>
            {choices.map(choice => (
                <label className={styles.segment} key={choice.id}>
                    <input
                        className={styles.segmentInput}
                        type="radio"
                        name={groupId}
                        checked={choice.selected}
                        disabled={choice.disabled}
                        tabIndex={choice === tabbableChoice ? 0 : -1}
                        onChange={choice.onSelect}
                    />
                    <span className={styles.segmentCopy}>
                        <span>{choice.label}</span>
                        {choice.description && <span className={styles.segmentDescription}>{choice.description}</span>}
                    </span>
                </label>
            ))}
        </div>
    ) : (
        <div className={styles.items}>
            {group.items.map(item => (
                <SettingsControl key={item.id} item={item} />
            ))}
        </div>
    )

    if (group.collapsible) {
        return (
            <details className={styles.group}>
                <summary className={styles.summary} tabIndex={0}>
                    <span className={styles.header}>{heading}</span>
                    <MdExpandMore className={styles.chevron} size={20} aria-hidden="true" />
                </summary>
                {items}
            </details>
        )
    }

    return (
        <section className={styles.group}>
            <div className={styles.header}>{heading}</div>
            {items}
        </section>
    )
}

export default SettingsGroup
