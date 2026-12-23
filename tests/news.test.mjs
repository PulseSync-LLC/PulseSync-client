import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ApolloClient, HttpLink, InMemoryCache } from '@apollo/client'

import { createNewsLoader } from '../src/renderer/app/providers/news/loadNews.ts'
import GET_VISIBLE_NEWS from '../src/renderer/entities/news/api/getVisibleNews.query.ts'

const card = { __typename: 'News', id: 1, slug: 'slug', title: 'title', description: 'description', image: 'image', date: 1, author: 'author' }
const result = title => ({ getVisibleNews: [{ ...card, title }] })

for (const warm of [false, true]) {
    test('news timeout and retry with ' + (warm ? 'warm' : 'empty') + ' Apollo cache', async t => {
        const requests = []
        const fetch = (_url, { signal, body }) => {
            assert.doesNotMatch(JSON.parse(body).query, /\bcontent\b/)
            const { promise, resolve } = Promise.withResolvers()
            requests.push({ signal, respond: title => resolve(Response.json({ data: result(title) })) })
            return promise
        }
        const client = new ApolloClient({ link: new HttpLink({ uri: 'https://example.invalid', fetch }), cache: new InMemoryCache() })
        if (warm) client.writeQuery({ query: GET_VISIBLE_NEWS, data: result('cached') })
        const states = []
        const loader = createNewsLoader(client, state => states.push(state))
        t.mock.timers.enable({ apis: ['setTimeout'] })
        const attempt = loader.refresh()
        assert.equal(states.at(-1).loading, true)
        t.mock.timers.tick(15_000)
        await attempt
        assert.equal(requests[0].signal.aborted, true)
        assert.equal(states.at(-1).loading, false)
        assert.match(states.at(-1).error.message, /timed out/)
        assert.deepEqual(states.at(-1).news, warm ? result('cached').getVisibleNews : [])
        const replaced = loader.refresh()
        const retry = loader.refresh()
        await replaced
        assert.equal(requests[1].signal.aborted, true)
        requests[2].respond('fresh')
        await retry
        requests[0].respond('stale')
        requests[1].respond('stale')
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(states.at(-1), { loading: false, error: null, news: result('fresh').getVisibleNews })
        assert.deepEqual(client.readQuery({ query: GET_VISIBLE_NEWS }), result('fresh'))
        const unmounted = loader.refresh()
        const count = states.length
        loader.cancel()
        await unmounted
        assert.equal(states.length, count)
        assert.equal(requests[3].signal.aborted, true)
        client.stop()
    })
}
