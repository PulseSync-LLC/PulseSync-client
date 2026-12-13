import assert from 'node:assert/strict'
import { test } from 'node:test'

import { activateDialog } from '../src/renderer/shared/ui/PSUI/CustomModalPS/dialogFocus.ts'

class Element {
    children = []
    inert = false
    tabIndex = 0
    isConnected = true
    constructor(parentElement, initial = false) {
        this.parentElement = parentElement
        parentElement?.children.push(this)
        this.initial = initial
    }
    querySelector() {
        return this.children.find(item => item.initial && !item.disabled)
    }
    querySelectorAll() {
        return this.children
    }
    closest() {
        return this.inert ? this : this.parentElement?.closest()
    }
    matches() {
        return this.disabled
    }
    getClientRects() {
        return [1]
    }
    contains(node) {
        return this === node || this.children.some(child => child.contains(node))
    }
    focus() {
        if (!this.closest()) document.activeElement = this
    }
}

test('dialog keeps keyboard focus, honours the safe button, and restores focus after stacked and inline prompts', t => {
    const body = new Element()
    globalThis.HTMLElement = Element
    globalThis.document = Object.assign(new EventTarget(), { body })
    globalThis.getComputedStyle = () => ({ visibility: 'visible' })
    t.after(() => {
        delete globalThis.HTMLElement
        delete globalThis.document
        delete globalThis.getComputedStyle
    })
    const key = (key, shiftKey = false) => document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, shiftKey }))
    const app = new Element(body)
    const opener = new Element(app)
    const hidden = new Element(body)
    hidden.inert = true
    opener.focus()
    const backdrop = new Element(app)
    const dialog = new Element(backdrop)
    const confirm = new Element(dialog)
    const cancel = new Element(dialog, true)
    const disabled = new Element(dialog)
    disabled.disabled = true
    const escape = t.mock.fn()
    const close = activateDialog(dialog, escape)
    assert.equal(document.activeElement, cancel)
    assert.equal(app.inert, false)
    assert.equal(opener.inert, true)
    opener.focus()
    assert.equal(document.activeElement, cancel)
    assert.equal(key('Tab'), false)
    assert.equal(document.activeElement, confirm)
    assert.equal(key('Tab', true), false)
    assert.equal(document.activeElement, cancel)

    const overlay = new Element(body)
    const nested = new Element(overlay)
    const closeNested = activateDialog(nested, () => {})
    assert.equal(app.inert, true)
    assert.equal(document.activeElement, nested)
    key('Tab')
    key('Escape')
    assert.equal(escape.mock.callCount(), 0)
    assert.equal(document.activeElement, nested)
    closeNested()
    assert.equal(document.activeElement, cancel)
    key('Escape')
    assert.equal(escape.mock.callCount(), 1)
    close()
    assert.equal(document.activeElement, opener)
    assert.equal(opener.inert, false)
    assert.equal(hidden.inert, true)
    assert.equal(backdrop.inert, true)
})

test('local addon warning exposes its title, both descriptions and the cancel action as initial focus', async t => {
    const { registerHooks } = await import('node:module')
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { default: ReactDOM } = await import('react-dom')
    const hooks = registerHooks({
        load(url, context, next) {
            return url.endsWith('.scss') ? { format: 'module', source: 'export {}', shortCircuit: true } : next(url, context)
        },
    })
    t.after(() => {
        hooks.deregister()
        delete globalThis.window
        delete globalThis.document
    })
    t.mock.module('react-i18next', { exports: { useTranslation: () => ({ t: key => key }) } })
    t.mock.module('../src/renderer/app/providers/modal/index.tsx', {
        exports: { useModalContext: () => ({ Modals: {}, closeModal() {}, isModalOpen: () => true, getModalState: () => ({ addonName: 'addon' }) }) },
    })
    const { default: Modal } = await import('../src/renderer/widgets/modalContainer/modals/UntrustedLocalAddonModal.tsx')
    globalThis.window = new EventTarget()
    globalThis.document = new EventTarget()
    t.mock.method(ReactDOM, 'createPortal', node => node)
    const html = renderToStaticMarkup(createElement(Modal))
    assert.doesNotMatch(html, /aria-hidden="true"/)
    assert.match(html, /role="dialog"/)
    const [, title] = html.match(/aria-labelledby="([^"]+)"/)
    const [, description, caption] = html.match(/aria-describedby="([^"]+) ([^"]+)"/)
    assert.ok(html.includes('id="' + title + '">extensions.untrustedLocal.title'))
    assert.ok(html.includes('id="' + description + '">extensions.untrustedLocal.description'))
    assert.ok(html.includes('id="' + caption + '">extensions.untrustedLocal.caption'))
    assert.match(html, /data-initial-focus="true">common.cancel/)
})
