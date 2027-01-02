import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { useApolloClient } from '@apollo/client/react'

import { getProfilePrivacy, isProfilePrivacy, privacyFields, privacyFlags, updateProfilePrivacy } from '@entities/user/api/profilePrivacy'
import { getUserTokenAsync } from '@shared/lib/auth/getUserToken'

import type { ProfilePrivacy } from '@entities/user/api/profilePrivacy'

type Status = 'idle' | 'loading' | 'loadError' | 'ready' | 'saving' | 'saveError' | 'saved'

export function useProfilePrivacy(ownerId: string | null) {
    const client = useApolloClient()
    const sessionToken = useRef<string | null>(null)
    const request = useRef<AbortController | null>(null)
    const [status, setStatus] = useState<Status>('idle')
    const [saved, setSaved] = useState<ProfilePrivacy | null>(null)
    const [draft, setDraft] = useState<ProfilePrivacy | null>(null)

    useLayoutEffect(() => {
        setStatus('idle')
        setSaved(null)
        setDraft(null)
        return () => {
            request.current?.abort()
            request.current = null
            sessionToken.current = null
        }
    }, [ownerId])

    const input: Partial<ProfilePrivacy> = {}
    if (draft && saved) {
        for (const field of privacyFlags) {
            if (draft[field] !== saved[field]) input[field] = draft[field]
        }
        for (const field of privacyFields) {
            if (draft[field] !== saved[field]) input[field] = draft[field]
        }
    }
    const dirty = Object.keys(input).length > 0

    const run = useCallback(
        async (changes?: Partial<ProfilePrivacy>) => {
            if (!ownerId || request.current) return
            const controller = new AbortController()
            request.current = controller
            setStatus(changes ? 'saving' : 'loading')
            try {
                const authToken = await getUserTokenAsync()
                if (controller.signal.aborted) return
                if (!authToken) throw new Error('Session changed')
                const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
                const context = { authToken, queryDeduplication: false, fetchOptions: { signal } }
                let result: ProfilePrivacy | undefined
                // Access tokens rotate. Confirm the owner with the same token used for the write.
                if (!changes || sessionToken.current !== authToken) {
                    const { data } = await client.query({ query: getProfilePrivacy, fetchPolicy: 'no-cache', context })
                    signal.throwIfAborted()
                    if (data?.getMe?.id !== ownerId) throw new Error('Session changed')
                    result = data.getProfilePrivacy
                }
                if (changes) {
                    const { data } = await client.mutate({
                        mutation: updateProfilePrivacy,
                        variables: { input: changes },
                        fetchPolicy: 'no-cache',
                        context,
                    })
                    result = data?.updateProfilePrivacy
                }
                signal.throwIfAborted()
                if (!isProfilePrivacy(result)) throw new Error('Invalid privacy settings')
                if (changes) {
                    const fields = [...privacyFlags, ...privacyFields]
                    if (fields.some(field => changes[field] !== undefined && result[field] !== changes[field])) {
                        throw new Error('Privacy changes were not applied')
                    }
                }
                sessionToken.current = authToken
                setSaved(result)
                setDraft(result)
                setStatus(changes ? 'saved' : 'ready')
            } catch {
                if (!controller.signal.aborted) setStatus(changes ? 'saveError' : 'loadError')
            } finally {
                if (request.current === controller) request.current = null
            }
        },
        [client, ownerId],
    )

    function edit(changes: Partial<ProfilePrivacy>) {
        if (!draft || request.current) return
        setDraft({ ...draft, ...changes })
        setStatus('ready')
    }

    function reset() {
        setDraft(saved)
        setStatus('ready')
    }

    const refresh = useCallback(() => run(), [run])

    async function save() {
        if (dirty) await run(input)
    }

    return { status, draft, dirty, edit, reset, refresh, save }
}
