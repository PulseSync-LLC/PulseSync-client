import { useId, useRef, useState } from 'react'

import { MdMoreHoriz } from 'react-icons/md'

import * as styles from './roomActionMenu.module.scss'

import type { KeyboardEvent, ReactNode } from 'react'

export interface RoomActionMenuItem {
    key: string
    label: string
    icon: ReactNode
    disabled?: boolean
    onClick: () => void
    danger?: boolean
}

interface Props {
    label: string
    items: RoomActionMenuItem[]
    header?: boolean
}

function enabledItems(menu: HTMLDivElement) {
    return Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
}

export default function RoomActionMenu({ label, items, header }: Props) {
    const menuId = useId()
    const trigger = useRef<HTMLButtonElement>(null)
    const menu = useRef<HTMLDivElement>(null)
    const [open, setOpen] = useState(false)

    function closeAndRestoreFocus() {
        menu.current?.hidePopover()
        trigger.current?.focus({ preventScroll: true })
    }

    function handleMenuKey(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
            }
            closeAndRestoreFocus()
            return
        }

        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const buttons = enabledItems(event.currentTarget)
        const active = buttons.findIndex(button => button === document.activeElement)
        const last = buttons.length - 1
        let next = 0
        if (event.key === 'ArrowDown') next = active === last ? 0 : active + 1
        if (event.key === 'ArrowUp') next = active <= 0 ? last : active - 1
        if (event.key === 'End') next = last
        buttons[next]?.focus()
    }

    return (
        <>
            <button
                ref={trigger}
                type="button"
                className={styles.trigger}
                data-header={header}
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={menuId}
                popoverTarget={menuId}
            >
                <MdMoreHoriz size={22} aria-hidden="true" />
            </button>
            <div
                ref={menu}
                id={menuId}
                className={styles.menu}
                role="menu"
                aria-label={label}
                tabIndex={-1}
                popover="auto"
                onToggle={event => {
                    setOpen(event.newState === 'open')
                    if (event.newState === 'open') {
                        const panel = event.currentTarget
                        const first = enabledItems(panel)[0] ?? panel
                        first.focus({ preventScroll: true })
                    }
                }}
                onKeyDown={handleMenuKey}
                onBlur={event => {
                    if (event.relatedTarget && event.relatedTarget !== trigger.current && !event.currentTarget.contains(event.relatedTarget)) {
                        event.currentTarget.hidePopover()
                    }
                }}
            >
                {items.map(item => (
                    <button
                        key={item.key}
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className={styles.item}
                        data-danger={item.danger}
                        disabled={item.disabled}
                        onClick={() => {
                            closeAndRestoreFocus()
                            item.onClick()
                        }}
                    >
                        <span className={styles.icon} aria-hidden="true">
                            {item.icon}
                        </span>
                        <span>{item.label}</span>
                    </button>
                ))}
            </div>
        </>
    )
}
