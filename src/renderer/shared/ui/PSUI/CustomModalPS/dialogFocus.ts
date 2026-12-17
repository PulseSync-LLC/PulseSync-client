type DialogEntry = { dialog: HTMLElement; opener: HTMLElement | null; inline: boolean }
const stack: DialogEntry[] = []
const background = new Set<HTMLElement>()

function syncBackground() {
    for (const element of background) element.inert = false
    background.clear()
    const active = stack.at(-1)
    let layer = active?.dialog.parentElement
    while (layer?.parentElement) {
        for (const sibling of layer.parentElement.children) {
            if (sibling !== layer && sibling instanceof HTMLElement && !sibling.inert) {
                sibling.inert = true
                background.add(sibling)
            }
        }
        // Inline details cover only the content in their parent, leaving app navigation available.
        if (active?.inline || layer.parentElement === document.body) break
        layer = layer.parentElement
    }
}

function tabbableElements(dialog: HTMLElement) {
    return Array.from(dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]')).filter(
        item =>
            item.tabIndex >= 0 &&
            !item.matches(':disabled') &&
            !item.closest('[inert]') &&
            item.getClientRects().length &&
            getComputedStyle(item).visibility === 'visible',
    )
}

export function activateDialog(dialog: HTMLElement, onEscape: () => void, inline = false) {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const entry = { dialog, opener, inline }
    stack.push(entry)
    const backdrop = dialog.parentElement!
    backdrop.inert = false
    syncBackground()
    const initial = dialog.querySelector<HTMLElement>('[data-initial-focus]:not(:disabled)')
    ;(initial ?? dialog).focus({ preventScroll: true })

    function keydown(event: KeyboardEvent) {
        if (stack.at(-1) !== entry || event.defaultPrevented) return
        if (event.key === 'Escape') {
            event.preventDefault()
            onEscape()
            return
        }
        if (inline || event.key !== 'Tab') return
        const items = tabbableElements(dialog)
        const active = document.activeElement
        if (!items.length || !items.includes(active as HTMLElement) || active === (event.shiftKey ? items[0] : items.at(-1))) {
            event.preventDefault()
            const next = event.shiftKey ? items.at(-1) : items[0]
            ;(next ?? dialog).focus()
        }
    }

    document.addEventListener('keydown', keydown)
    return () => {
        document.removeEventListener('keydown', keydown)
        const index = stack.indexOf(entry)
        const above = stack[index + 1]
        if (above?.opener && dialog.contains(above.opener)) above.opener = entry.opener
        stack.splice(index, 1)
        syncBackground()
        // AnimatePresence keeps the closing modal mounted for its exit animation.
        backdrop.inert = true
        background.delete(backdrop)
        if (!above && (!inline || document.activeElement === document.body || dialog.contains(document.activeElement))) {
            const target = entry.opener?.isConnected && !entry.opener.closest('[inert]') ? entry.opener : stack.at(-1)?.dialog
            target?.focus({ preventScroll: true })
        }
    }
}
