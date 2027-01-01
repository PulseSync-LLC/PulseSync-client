import { useCallback, useContext, useEffect, useRef, useState } from 'react'

import { CombinedGraphQLErrors } from '@apollo/client/errors'
import { useApolloClient, useMutation } from '@apollo/client/react'
import { useTranslation } from 'react-i18next'

import { useModalContext } from '@app/providers/modal'
import { createOAuthLink, getAuthorizationUrl, getOAuthProviders, unlinkOAuthProvider } from '@entities/user/api/oauthProviders'
import userContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type { ConnectionRequests } from '../../model/useConnectionRequests'
import type { AccountConnections, Provider } from '@entities/user/api/oauthProviders'

const requestContext = () => ({ queryDeduplication: false, fetchOptions: { signal: AbortSignal.timeout(20_000) } })

export function useConnections({ waiting, setWaiting }: ConnectionRequests) {
    const { user } = useContext(userContext)
    const { t } = useTranslation()
    const { Modals, getModalState, setModalState } = useModalContext()
    const result = getModalState(Modals.SETTINGS).connectionResult
    const client = useApolloClient()
    const [createLink, linking] = useMutation(createOAuthLink, { fetchPolicy: 'no-cache' })
    const [unlinkAccount, unlinking] = useMutation(unlinkOAuthProvider, { fetchPolicy: 'no-cache' })
    const [account, setAccount] = useState<AccountConnections | null>(null)
    const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
    const revision = useRef(0)
    const active = useRef(false)
    const busy = status === 'loading' || linking.loading || unlinking.loading

    const refresh = useCallback(async () => {
        const request = ++revision.current
        setStatus('loading')
        try {
            const { data } = await client.query({ query: getOAuthProviders, fetchPolicy: 'no-cache', context: requestContext() })
            if (request !== revision.current) return
            if (!data?.getMe || data.getMe.id !== user.id || !Array.isArray(data.getOAuthProviders)) {
                setAccount(null)
                setStatus('error')
                return
            }
            setAccount(data)
            setStatus('ready')
        } catch {
            if (request === revision.current) setStatus('error')
        }
    }, [client, user.id])

    useEffect(() => {
        active.current = true
        void refresh()
        return () => {
            active.current = false
            revision.current++
        }
    }, [refresh])

    useEffect(() => {
        if (!result) return
        setModalState(Modals.SETTINGS, { connectionResult: undefined })
        if (result === 'linked') {
            if (account || status === 'error') void refresh()
        } else {
            setWaiting(null)
            if (result === 'cancelled') toast.custom('info', t('settingsModal.sections.connections'), t('settingsModal.connections.cancelled'))
            else
                toast.custom(
                    'error',
                    t('common.errorTitle'),
                    t(result === 'taken' ? 'settingsModal.connections.taken' : 'settingsModal.connections.linkError'),
                )
        }
    }, [Modals.SETTINGS, account, refresh, result, setModalState, setWaiting, status, t])

    useEffect(() => {
        if (!waiting) return
        if (account?.getOAuthProviders.some(item => item.provider === waiting && item.linked)) {
            setWaiting(null)
            toast.custom(
                'success',
                t('common.doneTitle'),
                t('settingsModal.connections.connected', { provider: t(`settingsModal.connections.${waiting}`) }),
            )
            return
        }
        const onFocus = () => void refresh()
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
    }, [account, refresh, setWaiting, t, waiting])

    async function link(provider: Provider) {
        if (busy || waiting) return
        try {
            const { data } = await createLink({ variables: { provider, from: 'desktop' }, context: requestContext() })
            if (!active.current) return
            const url = getAuthorizationUrl(provider, data?.createOAuthLink?.url ?? '')
            desktopApi.system.openExternal(url)
            setWaiting(provider)
        } catch {
            if (active.current) toast.custom('error', t('common.errorTitle'), t('settingsModal.connections.linkError'))
        }
    }

    async function unlink(provider: Provider) {
        if (busy) return
        try {
            const { data } = await unlinkAccount({ variables: { provider }, context: requestContext() })
            if (!active.current) return
            if (!data?.unlinkOAuthProvider?.ok) throw new Error('Unlink failed')
            toast.custom(
                'success',
                t('common.doneTitle'),
                t('settingsModal.connections.disconnected', { provider: t(`settingsModal.connections.${provider}`) }),
            )
        } catch (error) {
            if (!active.current) return
            const last = CombinedGraphQLErrors.is(error) && error.errors.some(({ message }) => message.includes('last_provider'))
            toast.custom(
                'error',
                t('common.errorTitle'),
                t(last ? 'settingsModal.connections.lastProvider' : 'settingsModal.connections.unlinkError'),
            )
        }
        await refresh()
    }

    function updateEmail(email: string) {
        setAccount(previous => (previous?.getMe ? { ...previous, getMe: { ...previous.getMe, email } } : previous))
        if (status === 'loading') void refresh()
    }

    return { account, status, busy, refresh, link, unlink, updateEmail }
}
