import { pathToFileURL } from 'node:url'

import { ipcMain, shell } from 'electron'

import * as fsp from 'fs/promises'
import fs from 'original-fs'
import path from 'path'

import MainEvents from '../../../common/types/mainEvents'
import RendererEvents from '../../../common/types/rendererEvents'
import { t } from '../../shared/i18n'
import logger from '../../shared/logger'
import { sendToRenderer } from '../mod/download.helpers'
import { installWidget, recoverWidget, widgetStatus } from './installWidget'

import type { RendererEvent } from '../../../common/types/rendererEvents'
import type { BrowserWindow } from 'electron'

const WIDGET_INSTALL_DIR = (app: any) => path.join(app.getPath('appData'), 'PulseSync', 'obs-widget')

const sendWidgetFailure = (window: BrowserWindow, channel: RendererEvent, error: any, fallback: string) => {
    const message = error?.message || fallback
    sendToRenderer(window, channel, { error: message })
}

const removeWidget = async (window: BrowserWindow, installDir: string): Promise<boolean> => {
    try {
        logger.main.info(`Removing widget from: ${installDir}`)

        await fsp.rm(installDir + '.previous', { recursive: true, force: true })
        if (!fs.existsSync(installDir)) {
            logger.main.info('Widget directory does not exist, nothing to remove')
            return true
        }

        await fsp.rm(installDir, { recursive: true, force: true })
        logger.main.info('Widget removed successfully')
        return true
    } catch (error: any) {
        logger.main.error('Error removing widget:', error)
        sendWidgetFailure(window, RendererEvents.REMOVE_OBS_WIDGET_FAILURE, error, t('main.obsWidget.removeError'))
        return false
    }
}

export const obsWidgetManager = (window: BrowserWindow, app: any): void => {
    const widgetInstallDir = WIDGET_INSTALL_DIR(app)

    ipcMain.handle(MainEvents.OPEN_OBS_WIDGET_PREVIEW, async () => {
        const previewPath = path.join(widgetInstallDir, 'preview.html')

        try {
            if (!(await fsp.stat(previewPath)).isFile()) return false

            await shell.openExternal(pathToFileURL(previewPath).href)
            return true
        } catch (error) {
            logger.main.error('Error opening OBS widget preview:', error)
            return false
        }
    })

    let operation: 'download' | 'remove' | null = null
    ipcMain.on(MainEvents.DOWNLOAD_OBS_WIDGET, async () => {
        // Duplicate requests share completion events. A conflicting operation must fail independently.
        if (operation === 'download') return
        if (operation) return sendWidgetFailure(window, RendererEvents.DOWNLOAD_OBS_WIDGET_FAILURE, null, t('main.obsWidget.downloadError'))
        operation = 'download'
        try {
            await installWidget(
                widgetInstallDir,
                progress => sendToRenderer(window, RendererEvents.DOWNLOAD_OBS_WIDGET_PROGRESS, { progress }),
                error => logger.main.warn('Unable to clean up OBS widget files:', error),
            )
            sendToRenderer(window, RendererEvents.DOWNLOAD_OBS_WIDGET_SUCCESS, { message: t('main.obsWidget.installSuccess') })
        } catch (error) {
            logger.main.error('OBS Widget download failed:', error)
            sendWidgetFailure(window, RendererEvents.DOWNLOAD_OBS_WIDGET_FAILURE, error, t('main.obsWidget.downloadUnknownError'))
        } finally {
            operation = null
        }
    })

    ipcMain.on(MainEvents.REMOVE_OBS_WIDGET, async () => {
        if (operation === 'remove') return
        if (operation) return sendWidgetFailure(window, RendererEvents.REMOVE_OBS_WIDGET_FAILURE, null, t('main.obsWidget.removeError'))
        operation = 'remove'
        try {
            const success = await removeWidget(window, widgetInstallDir)

            if (success) {
                sendToRenderer(window, RendererEvents.REMOVE_OBS_WIDGET_SUCCESS, {
                    message: t('main.obsWidget.removeSuccess'),
                })
                logger.main.info('OBS Widget removal completed successfully')
            }
        } catch (error: any) {
            logger.main.error('OBS Widget removal failed:', error)
            sendWidgetFailure(window, RendererEvents.REMOVE_OBS_WIDGET_FAILURE, error, t('main.obsWidget.removeUnknownError'))
        } finally {
            operation = null
        }
    })

    ipcMain.handle(MainEvents.CHECK_OBS_WIDGET_INSTALLED, async (_event, mode) => {
        try {
            if (!operation) await recoverWidget(widgetInstallDir)
            const status = await widgetStatus(widgetInstallDir)
            return mode === 'status' ? status : status === 'installed'
        } catch (error) {
            logger.main.error('Error checking OBS widget installation:', error)
            return mode === 'status' ? 'incomplete' : false
        }
    })

    ipcMain.handle(MainEvents.GET_OBS_WIDGET_PATH, async () => {
        try {
            logger.main.info(`Returning widget path: ${widgetInstallDir}`)
            return widgetInstallDir
        } catch (error: any) {
            logger.main.error('Error getting OBS widget path:', error)
            return ''
        }
    })
}
