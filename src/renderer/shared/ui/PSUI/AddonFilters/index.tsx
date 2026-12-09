import { type Dispatch, type ReactNode, type SetStateAction, useEffect, useRef, useState } from 'react'

import { DropdownMenu, type DropdownMenuItem } from '@pulsesync/uikit/navigation'
import { useTranslation } from 'react-i18next'
import { MdArrowDownward, MdArrowUpward, MdFilterAltOff, MdLabelOutline, MdPersonOutline, MdSort, MdViewModule } from 'react-icons/md'

import TooltipButton from '@shared/ui/tooltip_button'

import * as styles from '@shared/ui/PSUI/AddonFilters/AddonFilters.module.scss'

import type Addon from '@entities/addon/model/addon.interface'

type AddonTypeFilter = 'all' | Addon['type']
type SortKey = 'author' | 'alphabet' | 'date' | 'size' | 'type'

const TYPE_LABELS = {
    all: 'filters.type.all',
    theme: 'filters.type.themes',
    script: 'filters.type.scripts',
    'web-addon': 'filters.type.webAddons',
} satisfies Record<AddonTypeFilter, string>

const SORT_LABELS = {
    type: 'filters.sort.byType',
    alphabet: 'filters.sort.byAlphabet',
    date: 'filters.sort.byDate',
    size: 'filters.sort.bySize',
    author: 'filters.sort.byAuthors',
} satisfies Record<SortKey, string>
const SORT_OPTIONS = Object.keys(SORT_LABELS) as SortKey[]

type AddonFiltersProps = {
    tags: string[]
    creators: string[]
    sort: SortKey
    sortOrder: 'asc' | 'desc'
    enabledAddonsFirst: boolean
    type: AddonTypeFilter
    selectedTags: Set<string>
    selectedCreators: Set<string>
    onSortChange: (option: SortKey) => void
    onEnabledAddonsFirstChange: (enabled: boolean) => void
    setType: Dispatch<SetStateAction<AddonTypeFilter>>
    setSelectedTags: Dispatch<SetStateAction<Set<string>>>
    setSelectedCreators: Dispatch<SetStateAction<Set<string>>>
}

type FilterPillProps = {
    title: string
    defaultLabel?: string
    value?: string
    selectionCount?: number
    icon: ReactNode
    iconOnly?: boolean
    items: (DropdownMenuItem & { label: string })[]
}

function FilterPill({ title, defaultLabel, value, selectionCount = 0, icon, iconOnly, items }: FilterPillProps) {
    const [open, setOpen] = useState(false)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const firstItemRef = useRef<HTMLButtonElement>(null)
    const focusOnOpen = useRef(false)
    const additionalSelections = selectionCount > 1 ? `+${selectionCount - 1}` : ''
    const description = value ? [`${title}: ${value}`, additionalSelections].filter(Boolean).join(' ') : title
    const label = value ?? defaultLabel

    useEffect(() => {
        if (open && focusOnOpen.current) firstItemRef.current?.focus()
    }, [open])

    const menuItems = items.map((item, index) => ({
        ...item,
        label: (
            <button
                type="button"
                ref={index === 0 ? firstItemRef : undefined}
                className={styles.itemButton}
                role={item.toggle ? 'checkbox' : undefined}
                aria-checked={item.toggle ? item.checked : undefined}
                aria-pressed={item.toggle ? undefined : item.checked}
                onKeyDown={event => {
                    if (event.key === 'Escape') triggerRef.current?.focus()
                }}
            >
                {item.label}
            </button>
        ),
    }))

    return (
        <DropdownMenu items={menuItems} className={styles.trigger} menuClassName={styles.menu} placement="bottom-start" onOpenChange={setOpen}>
            <TooltipButton as="span" side="top" className={styles.tooltip} tooltipText={description}>
                <button
                    ref={triggerRef}
                    className={styles.pill}
                    type="button"
                    aria-label={description}
                    aria-expanded={open}
                    data-filtered={value ? '' : undefined}
                    disabled={!items.length}
                    onClick={event => {
                        focusOnOpen.current = event.detail === 0
                    }}
                    onKeyDown={event => {
                        if (event.key !== 'ArrowDown') return

                        event.preventDefault()
                        if (open) firstItemRef.current?.focus()
                        else event.currentTarget.click()
                    }}
                >
                    {icon}
                    {!iconOnly && label ? <span className={styles.pillLabel}>{label}</span> : null}
                    {additionalSelections ? <span className={styles.selectionCount}>{additionalSelections}</span> : null}
                </button>
            </TooltipButton>
        </DropdownMenu>
    )
}

function filterItem(key: string, label: string, checked: boolean, onClick: () => void, multiple = false) {
    return {
        key,
        label,
        checked,
        radio: !multiple,
        toggle: multiple,
        onClick,
    }
}

function multiSelectItems(values: string[], selected: Set<string>, setSelected: Dispatch<SetStateAction<Set<string>>>) {
    return values.map(value =>
        filterItem(
            value,
            value,
            selected.has(value),
            () => {
                setSelected(previous => {
                    const next = new Set(previous)
                    if (!next.delete(value)) next.add(value)
                    return next
                })
            },
            true,
        ),
    )
}

export default function AddonFilters({
    tags,
    creators,
    sort,
    sortOrder,
    enabledAddonsFirst,
    type,
    selectedTags,
    selectedCreators,
    onSortChange,
    onEnabledAddonsFirstChange,
    setType,
    setSelectedTags,
    setSelectedCreators,
}: AddonFiltersProps) {
    const { t } = useTranslation()
    const activeFilters = Number(type !== 'all') + Number(selectedTags.size > 0) + Number(selectedCreators.size > 0)
    const isDefaultSort = sort === 'type' && sortOrder === 'desc'
    const sortLabel = (option: SortKey) => {
        const order = option === 'alphabet' && sort === option ? ` ${t(sortOrder === 'asc' ? 'filters.sort.az' : 'filters.sort.za')}` : ''
        return t(SORT_LABELS[option], { order })
    }
    const SortIcon = isDefaultSort ? MdSort : sortOrder === 'asc' ? MdArrowUpward : MdArrowDownward
    const resetLabel = t('filters.resetAll')

    return (
        <div
            className={styles.filters}
            role="group"
            aria-label={t('extensions.filtersLabel')}
            data-adaptive-widths={activeFilters > 0 && activeFilters < 3 ? '' : undefined}
        >
            <FilterPill
                title={t('filters.sort.title')}
                value={isDefaultSort ? undefined : sortLabel(sort)}
                icon={<SortIcon aria-hidden />}
                iconOnly
                items={[
                    ...SORT_OPTIONS.map((option, index) => ({
                        ...filterItem(option, sortLabel(option), sort === option, () => onSortChange(option)),
                        divider: index === SORT_OPTIONS.length - 1,
                    })),
                    filterItem(
                        'enabled-first',
                        t('filters.sort.enabledFirst'),
                        enabledAddonsFirst,
                        () => onEnabledAddonsFirstChange(!enabledAddonsFirst),
                        true,
                    ),
                ]}
            />
            <FilterPill
                title={t('filters.type.title')}
                defaultLabel={t('filters.type.shortLabel')}
                value={type === 'all' ? undefined : t(TYPE_LABELS[type])}
                icon={<MdViewModule aria-hidden />}
                items={(Object.keys(TYPE_LABELS) as AddonTypeFilter[]).map(option =>
                    filterItem(option, t(TYPE_LABELS[option]), type === option, () => setType(option)),
                )}
            />
            <FilterPill
                title={t('filters.tags.title')}
                defaultLabel={t('filters.tags.shortLabel')}
                value={selectedTags.values().next().value}
                selectionCount={selectedTags.size}
                icon={<MdLabelOutline aria-hidden />}
                items={multiSelectItems(tags, selectedTags, setSelectedTags)}
            />
            <FilterPill
                title={t('filters.authors.title')}
                defaultLabel={t('filters.authors.shortLabel')}
                value={selectedCreators.values().next().value}
                selectionCount={selectedCreators.size}
                icon={<MdPersonOutline aria-hidden />}
                items={multiSelectItems(creators, selectedCreators, setSelectedCreators)}
            />
            <TooltipButton as="span" side="top" className={styles.trigger} tooltipText={resetLabel}>
                <button
                    className={styles.pill}
                    type="button"
                    aria-label={resetLabel}
                    disabled={activeFilters === 0}
                    onClick={() => {
                        setType('all')
                        setSelectedTags(new Set())
                        setSelectedCreators(new Set())
                    }}
                >
                    <MdFilterAltOff aria-hidden />
                </button>
            </TooltipButton>
        </div>
    )
}
