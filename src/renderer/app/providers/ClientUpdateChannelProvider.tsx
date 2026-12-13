import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { useTranslation } from 'react-i18next'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

import type { ReactNode } from 'react'

type Channel = 'beta' | 'dev'
type ChannelState = {
    buildChannel: Channel
    effectiveChannel: Channel
    overrideChannel: Channel | null
}

function isChannel(value: unknown): value is Channel {
    return value === 'beta' || value === 'dev'
}

function useUpdateStatus() {
    const [status, setStatus] = useState<string | null>(null)
    const revision = useRef(0)

    const refreshStatus = useCallback(async () => {
        const request = ++revision.current
        try {
            const current = await desktopApi.updates.getStatus()
            if (request === revision.current) setStatus(current)
        } catch (error) {
            console.error('[Updates] Failed to read update status', error)
            if (request === revision.current) setStatus(null)
        }
    }, [])

    useEffect(() => {
        const update = (next: string) => {
            revision.current++
            setStatus(next)
        }

        const unsubscribe = [
            desktopApi.updates.onCheck(payload => {
                const data = payload as { checking?: boolean; updateAvailable?: boolean; kind?: string }
                if (data?.kind === 'renderer') return
                if (data?.checking) update('CHECKING')
                else if (data?.updateAvailable === false) update('IDLE')
            }),
            desktopApi.updates.onDownloadProgress(() => update('DOWNLOADING')),
            desktopApi.updates.onDownloadFinished(() => update('DOWNLOADED')),
            desktopApi.updates.onDownloadFailed(() => update('IDLE')),
            desktopApi.updates.onAvailable(({ kind }) => {
                // A renderer-only update can finish a manual check without a desktop download.
                if (kind === 'client') update('DOWNLOADED')
                else void refreshStatus()
            }),
        ]
        return () => {
            revision.current++
            unsubscribe.forEach(stop => stop())
        }
    }, [refreshStatus])

    return { status, refreshStatus }
}

function useChannelState() {
    const { t } = useTranslation()
    const { isExperimentEnabled, loading: experimentsLoading } = useExperiments()
    const [state, setState] = useState<ChannelState | null>(null)
    const [pending, setPending] = useState<'loading' | 'saving' | null>('loading')
    const inFlight = useRef(false)
    const { status, refreshStatus } = useUpdateStatus()
    const busy = status === 'CHECKING' || status === 'DOWNLOADING'
    const allowDevToBetaSwitch = !experimentsLoading && isExperimentEnabled(CLIENT_EXPERIMENTS.ClientDevToBetaSwitch, false)
    const betaBlocked = state?.effectiveChannel === 'dev' && !allowDevToBetaSwitch

    const refresh = useCallback(async () => {
        if (inFlight.current) return
        inFlight.current = true
        setPending('loading')
        try {
            const [buildChannel, effectiveChannel, overrideChannel] = await Promise.all([
                desktopApi.updates.getBuildChannel(),
                desktopApi.updates.getEffectiveChannel(),
                desktopApi.updates.getChannelOverride(),
                refreshStatus(),
            ])
            if (!isChannel(buildChannel) || !isChannel(effectiveChannel) || (overrideChannel !== null && !isChannel(overrideChannel))) {
                throw new Error('Invalid client update channel')
            }
            setState({ buildChannel, effectiveChannel, overrideChannel })
        } catch (error) {
            console.error('[Updates] Failed to load update channels', error)
            setState(null)
        } finally {
            inFlight.current = false
            setPending(null)
        }
    }, [refreshStatus])

    useEffect(() => {
        void refresh()
    }, [refresh])

    const select = useCallback(
        async (value: string) => {
            if (!state || !status || busy || inFlight.current || (value !== 'default' && !isChannel(value))) return
            const channel = value === 'default' || value === state.buildChannel ? null : value
            if (channel === state.overrideChannel || (betaBlocked && (channel ?? state.buildChannel) === 'beta')) return

            inFlight.current = true
            setPending('saving')
            try {
                const next = (await desktopApi.updates.setChannelOverride({ channel, allowDevToBetaSwitch })) as ChannelState
                setState(next)
                desktopApi.updates.check({ manual: true })
                toast.custom('success', t('common.successTitleShort'), t('header.updateChannel.saved', { channel: next.effectiveChannel }))
            } catch (error) {
                console.error('[Updates] Failed to switch update channel', error)
                toast.custom('error', t('common.errorTitleShort'), t('header.updateChannel.saveError'))
            } finally {
                inFlight.current = false
                setPending(null)
            }
        },
        [allowDevToBetaSwitch, betaBlocked, busy, state, status, t],
    )

    const options = useMemo(() => {
        if (!state || !status)
            return [{ value: 'unavailable', label: t(pending ? 'common.loading' : 'header.updateChannel.loadError'), selected: true, disabled: true }]
        return [
            {
                value: 'default',
                label: t('header.updateChannel.optionDefault', { channel: state.buildChannel }),
                selected: state.overrideChannel === null,
                disabled: betaBlocked && state.buildChannel === 'beta',
            },
            { value: 'beta', label: t('header.updateChannel.optionBeta'), selected: state.overrideChannel === 'beta', disabled: betaBlocked },
            { value: 'dev', label: t('header.updateChannel.optionDev'), selected: state.overrideChannel === 'dev', disabled: false },
        ]
    }, [betaBlocked, pending, state, status, t])

    return useMemo(
        () => ({ state, busy, pending, options, refresh, select, downloaded: status === 'DOWNLOADED' }),
        [busy, options, pending, refresh, select, state, status],
    )
}

const ClientUpdateChannelContext = createContext<ReturnType<typeof useChannelState> | null>(null)

export function ClientUpdateChannelProvider({ children }: { children: ReactNode }) {
    const value = useChannelState()
    return <ClientUpdateChannelContext.Provider value={value}>{children}</ClientUpdateChannelContext.Provider>
}

export function useClientUpdateChannel() {
    const context = useContext(ClientUpdateChannelContext)
    if (!context) throw new Error('ClientUpdateChannelProvider is missing')
    return context
}
