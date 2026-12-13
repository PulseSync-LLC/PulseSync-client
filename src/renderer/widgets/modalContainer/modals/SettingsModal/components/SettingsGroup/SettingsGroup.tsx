import React, { useId } from 'react'

import SettingsControl from '@widgets/modalContainer/modals/SettingsModal/components/SettingsControl'

import * as styles from '@widgets/modalContainer/modals/SettingsModal/components/SettingsGroup/SettingsGroup.module.scss'

import type { SettingsChoiceItem, SettingsGroupSchema } from '@widgets/modalContainer/modals/SettingsModal/model/types'

interface SettingsGroupProps {
    group: SettingsGroupSchema
}

function SettingsDropdown({ choices, titleId, hint }: { choices: SettingsChoiceItem[]; titleId: string; hint?: string }) {
    const selected = choices.find(choice => choice.selected)
    return (
        <select
            className={styles.dropdown}
            aria-labelledby={titleId}
            aria-description={selected?.description}
            aria-describedby={hint ? `${titleId}-hint` : undefined}
            value={selected?.id}
            disabled={choices.every(choice => choice.disabled)}
            onChange={event => choices.find(choice => choice.id === event.currentTarget.value)?.onSelect()}
            onKeyDown={event => {
                if (event.key === 'Escape' && event.currentTarget.matches(':open')) event.stopPropagation()
            }}
        >
            {choices.map(choice => (
                <option key={choice.id} value={choice.id} disabled={choice.disabled} aria-description={choice.description}>
                    {choice.label}
                </option>
            ))}
        </select>
    )
}

function SettingsGroupItems({ group, titleId }: SettingsGroupProps & { titleId: string }) {
    if (group.kind === 'dropdown') return <SettingsDropdown choices={group.items} titleId={titleId} hint={group.hint} />
    if (group.kind !== 'segmented') {
        return (
            <div className={styles.items}>
                {group.items.map(item => (
                    <SettingsControl key={item.id} item={item} />
                ))}
            </div>
        )
    }

    const choices = group.items
    const tabbableChoice = choices.find(item => item.selected && !item.disabled) ?? choices.find(item => !item.disabled)
    return (
        <div className={styles.segments} role="radiogroup" aria-labelledby={titleId}>
            {choices.map(choice => (
                <label className={styles.segment} key={choice.id}>
                    <input
                        className={styles.segmentInput}
                        type="radio"
                        name={titleId}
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
    )
}

const SettingsGroup: React.FC<SettingsGroupProps> = ({ group }) => {
    const titleId = useId()
    return (
        <section className={styles.group}>
            <div className={styles.header}>
                <span className={styles.title} id={titleId}>
                    {group.title}
                </span>
                {group.meta && <span className={styles.meta}>{group.meta}</span>}
            </div>
            <SettingsGroupItems group={group} titleId={titleId} />
            {group.kind === 'dropdown' && group.hint && (
                <div className={styles.hint} id={`${titleId}-hint`} role="status">
                    {group.hint}
                </div>
            )}
        </section>
    )
}

export default SettingsGroup
