import { app, dialog } from 'electron'

import { captureRendererTermination, flushErrorTracking } from '../../shared/errorTracking'
import { HandleErrorsElectron } from '../../shared/handlers/handleErrorsElectron'
import { initMainI18n, t } from '../../shared/i18n'
import logger from '../../shared/logger'

import type { WebContents } from 'electron'

export type RendererRecovery = (contents: WebContents) => Promise<void> | undefined

const firstLine = (message: string | Error) => {
    if (typeof message === 'string') {
        const [line] = message.split('\n')
        return line
    }
    return message.message.split('\n')[0]
}

export const toPlainError = (error: Error | any) => {
    if (error instanceof Error) {
        return `${error.name} ${firstLine(error.message)}`
    }
    return error
}

export const handleUncaughtException = (recoverRenderer: RendererRecovery) => {
    process.on('uncaughtException', async (error: Error) => {
        logger.main.error('Uncaught Exception:', toPlainError(error))
        HandleErrorsElectron.handleError('error_handler', 'uncaught_exception', error.name, error)
        await flushErrorTracking()
        process.exit(1)
    })

    process.on('unhandledRejection', reason => {
        const error = reason instanceof Error ? reason : new Error(String(reason))
        logger.main.error('Unhandled Rejection:', toPlainError(error))
        HandleErrorsElectron.handleError('error_handler', 'unhandled_rejection', error.name, error)
    })

    let quitting = false
    let attemptedRendererId: number | undefined
    let recoveryFailureShown = false
    app.on('before-quit', () => {
        quitting = true
    })

    const showRecoveryFailure = async () => {
        if (recoveryFailureShown || quitting) return
        recoveryFailureShown = true
        try {
            initMainI18n()
            const { response } = await dialog.showMessageBox({
                type: 'error',
                title: 'PulseSync',
                message: t('main.createWindow.recoveryFailed'),
                buttons: [t('main.createWindow.restartClient'), t('main.createWindow.exitClient')],
                defaultId: 0,
                cancelId: 1,
            })
            if (response === 0 && !quitting) app.relaunch()
        } catch (error) {
            logger.main.error('Could not show the renderer recovery dialog', error)
        }
        if (!quitting) app.quit()
    }

    app.on('render-process-gone', (_event, contents, details) => {
        captureRendererTermination(details)
        HandleErrorsElectron.handleError('error_handler', 'render_process_gone', 'render_process_gone', details, { capture: false })
        logger.renderer.error('Renderer process terminated', details)
        if (quitting || (details.reason !== 'crashed' && details.reason !== 'oom')) return

        if (attemptedRendererId === contents.id) {
            void showRecoveryFailure()
            return
        }

        const recovery = attemptedRendererId === undefined ? recoverRenderer(contents) : undefined
        if (recovery) {
            attemptedRendererId = contents.id
            void recovery.catch(error => {
                logger.renderer.error('Could not restore the main renderer', error)
                return showRecoveryFailure()
            })
            return
        }

        if (details.reason === 'crashed') app.relaunch()
        app.exit(0)
    })
}
