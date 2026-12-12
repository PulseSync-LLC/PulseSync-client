import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

import { MAX_TRAY_PAGE_STATE_LENGTH } from '@common/background'
import { desktopApi } from '@shared/desktop/desktopApi'

import type { TrayPage } from '@common/background'
import type { RefObject } from 'react'

const focusGroup = '[data-tray-focus]'
const focusable = 'input, button, a[href], [tabindex]'

type SavedFocus = { group: string; index: number; selection: [number, number] | null }

type TrayPageSnapshot<State> = {
    state: State
    scrollTop: number
    focus: SavedFocus | null
}

const storageKey = (page: TrayPage, userId: string) => `desktop:tray:${page}:${userId}`

export function useCanPersistTraySearch(search: string) {
    const [available] = useState(() => {
        if (desktopApi.background?.trayPageState) return true
        const key = 'desktop:tray:probe'
        try {
            window.sessionStorage.setItem(key, '1')
            window.sessionStorage.removeItem(key)
            return true
        } catch {
            return false
        }
    })
    // Leave room for JSON escaping and the other fields in the snapshot.
    return available && search.length < MAX_TRAY_PAGE_STATE_LENGTH / 8
}

export function readTrayPageState<State>(
    page: TrayPage,
    userId: string,
    isPageState: (state: unknown) => state is State,
): TrayPageSnapshot<State> | null {
    try {
        const saved = desktopApi.background?.trayPageState?.(page, userId) ?? window.sessionStorage.getItem(storageKey(page, userId))
        const snapshot = saved ? (JSON.parse(saved) as TrayPageSnapshot<unknown> | null) : null
        if (!snapshot || !Number.isFinite(snapshot.scrollTop) || snapshot.scrollTop < 0 || !isPageState(snapshot.state)) return null
        const focus = snapshot.focus
        return {
            state: snapshot.state,
            scrollTop: snapshot.scrollTop,
            focus:
                focus && typeof focus.group === 'string' && Number.isSafeInteger(focus.index) && focus.index >= 0
                    ? {
                          group: focus.group,
                          index: focus.index,
                          selection:
                              Array.isArray(focus.selection) &&
                              focus.selection.length === 2 &&
                              focus.selection.every(value => Number.isSafeInteger(value) && value >= 0)
                                  ? focus.selection
                                  : null,
                      }
                    : null,
        }
    } catch {
        return null
    }
}

function restoreFocus(container: HTMLElement, focus: SavedFocus) {
    if (document.activeElement && document.activeElement !== document.body) return
    const group = Array.from(container.querySelectorAll<HTMLElement>(focusGroup)).find(element => element.dataset.trayFocus === focus.group)
    const target = group && controls(group)[focus.index]
    target?.focus({ preventScroll: true })
    if (target instanceof HTMLInputElement && target.selectionStart !== null && focus.selection) target.setSelectionRange(...focus.selection)
}

const controls = (group: HTMLElement) => (group.matches(focusable) ? [group] : Array.from(group.querySelectorAll<HTMLElement>(focusable)))

function saveFocus(container: HTMLElement): SavedFocus | null {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !container.contains(active)) return null
    const group = active.closest<HTMLElement>(focusGroup)
    if (!group?.dataset.trayFocus) return null
    const index = controls(group).indexOf(active)
    if (index < 0) return null
    return {
        group: group.dataset.trayFocus,
        index,
        selection:
            active instanceof HTMLInputElement && active.selectionStart !== null && active.selectionEnd !== null
                ? [active.selectionStart, active.selectionEnd]
                : null,
    }
}

export function useTrayPageState<State>(
    page: TrayPage,
    userId: string,
    containerRef: RefObject<HTMLDivElement | null>,
    remembered: TrayPageSnapshot<State> | null,
    ready: boolean,
    getState: () => State,
) {
    const pending = useRef(remembered)
    const save = useEffectEvent(() => {
        const container = containerRef.current
        if (!container) return
        try {
            const snapshot: TrayPageSnapshot<State> = {
                state: getState(),
                scrollTop: pending.current?.scrollTop ?? container.scrollTop,
                focus: pending.current?.focus ?? saveFocus(container),
            }
            const serialized = JSON.stringify(snapshot)
            if (desktopApi.background?.trayPageState?.(page, userId, serialized) == null) {
                window.sessionStorage.setItem(storageKey(page, userId), serialized)
            }
        } catch {
            // Session storage is optional when the renderer is on a restricted origin.
        }
    })

    useLayoutEffect(() => {
        try {
            desktopApi.background?.trayPageState?.(page, userId, null)
            window.sessionStorage.removeItem(storageKey(page, userId))
        } catch {}
        window.addEventListener('pagehide', save)
        return () => window.removeEventListener('pagehide', save)
    }, [page, userId])

    useLayoutEffect(() => {
        const container = containerRef.current
        const snapshot = pending.current
        if (!container || !snapshot) return
        if (snapshot.focus?.group === 'search') restoreFocus(container, snapshot.focus)
        if (!ready) return
        container.scrollTop = snapshot.scrollTop
        const frame = window.requestAnimationFrame(() => {
            if (pending.current !== snapshot) return
            pending.current = null
            if (snapshot.focus) restoreFocus(container, snapshot.focus)
        })
        return () => window.cancelAnimationFrame(frame)
    }, [containerRef, ready])

    return useCallback(() => {
        pending.current = null
    }, [])
}
