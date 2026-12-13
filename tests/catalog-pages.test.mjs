import assert from 'node:assert/strict'
import test from 'node:test'

import { catalogVariables, finishPage, requestMore, selectPages } from '../src/renderer/pages/store/lib/catalogPages.ts'

test('page two can be retried without losing ratings, server order or the first 50 results', () => {
    const key = 'stable:theme:downloads:desc'
    const addons = Array.from({ length: 50 }, (_, id) => ({ id: String(51 - id), myRating: 4 }))
    const first = finishPage(selectPages(undefined, key), key, 1, { addons, totalPages: 2 })
    const pending = requestMore(first)
    assert.equal(requestMore(pending), pending)
    const failed = finishPage(pending, key, 2)
    assert.equal(failed.status, 'error')
    assert.equal(failed.page, 1)
    assert.deepEqual(failed.addons, addons)
    const last = { id: '1' }
    const retry = finishPage(requestMore(failed), key, 2, { addons: [{ id: '2' }, last, last], totalPages: 2 })
    assert.equal(retry.status, 'ready')
    assert.equal(retry.page, 2)
    assert.deepEqual(retry.addons, [...addons, last])
    assert.equal(requestMore(retry), retry)
})

test('changing channels or filters discards an outstanding response and starts at page one', () => {
    const filters = { releaseChannel: 'stable', type: 'script', search: '  Тема  ', sortBy: 'downloads', sortOrder: 'desc' }
    const key = JSON.stringify(catalogVariables(filters))
    assert.deepEqual(catalogVariables(filters), { ...filters, search: 'Тема', pageSize: 50 })
    const payload = { addons: [{ id: 'old' }], totalPages: 2 }
    const pending = requestMore(finishPage(selectPages(undefined, key), key, 1, payload))
    for (const change of [{ releaseChannel: 'dev' }, { type: 'theme' }, { sortBy: 'name' }, { sortOrder: 'asc' }, { search: 'Рок' }]) {
        const other = JSON.stringify(catalogVariables({ ...filters, ...change }))
        const fresh = selectPages(pending, other)
        assert.deepEqual(fresh.addons, [])
        assert.equal(fresh.page, 0)
        assert.equal(finishPage(fresh, key, 1, payload), fresh)
        assert.equal(finishPage(fresh, other, 2, payload), fresh)
        const updated = finishPage(fresh, other, 1, { addons: [{ id: 'new' }], totalPages: 1 })
        assert.deepEqual(updated.addons, [{ id: 'new' }])
    }
})

test('missing data is retryable, an empty result is final', () => {
    const key = 'empty'
    const failed = finishPage(selectPages(undefined, key), key, 1)
    assert.equal(failed.status, 'error')
    const empty = finishPage(requestMore(failed), key, 1, { addons: [], totalPages: 0 })
    assert.equal(empty.status, 'ready')
    assert.deepEqual(empty.addons, [])
    assert.equal(requestMore(empty), empty)
})
