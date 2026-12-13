import { useContext } from 'react'

import { useTranslation } from 'react-i18next'

import userContext from '@entities/user/model/context'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

export function useObsWidgetInstallation() {
    const { t } = useTranslation()
    const { widgetStatus, setWidgetStatus } = useContext(userContext)

    return () => {
        if (widgetStatus !== 'missing' && widgetStatus !== 'incomplete') return
        setWidgetStatus('installing')
        const id = toast.custom('loading', t('obsWidget.downloading'), t('layout.downloadProgressLabel'), { duration: Infinity }, 0)
        const unsubscribeProgress = desktopApi.widgets.onDownloadProgress(payload => {
            toast.update(id, {
                kind: 'loading',
                title: t('obsWidget.downloading'),
                msg: t('layout.downloadProgressLabel'),
                value: (payload as { progress: number }).progress,
            })
        })
        const unsubscribeSuccess = desktopApi.widgets.onDownloadSuccess(() => {
            cleanup()
            setWidgetStatus('installed')
            toast.custom('success', t('common.doneTitle'), t('obsWidget.installSuccess'), { id })
        })
        const unsubscribeFailure = desktopApi.widgets.onDownloadFailure(payload => {
            cleanup()
            setWidgetStatus(widgetStatus)
            toast.custom('error', t('common.errorTitle'), t('obsWidget.downloadError', { message: (payload as { error?: string }).error }), { id })
        })
        function cleanup() {
            unsubscribeProgress()
            unsubscribeSuccess()
            unsubscribeFailure()
        }
        desktopApi.widgets.downloadObs()
    }
}
