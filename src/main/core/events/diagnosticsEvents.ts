import { randomUUID } from 'node:crypto'
import os from 'node:os'

import { app, ipcMain, shell } from 'electron'

import AdmZip from 'adm-zip'
import fs from 'original-fs'
import path from 'path'
import * as si from 'systeminformation'

import { DESKTOP_CORE_VERSION } from '@common/desktopRuntime/version'
import MainEvents from '@common/types/mainEvents'

import { HandleErrorsElectron } from '../../shared/handlers/handleErrorsElectron'
import { t } from '../../shared/i18n'
import logger from '../../shared/logger'
import { getYandexMusicAppDataPath, getYandexMusicLogsPath } from '../utils/appUtils'

import type { DesktopLogArchiveResult } from '@common/desktopApi/contract'

export const registerLoggingEvents = (): void => {
    const formatRendererLogMessage = (prefix: string, payload: Record<string, any> | null | undefined) => {
        const text = payload?.text ?? payload?.message ?? ''
        const details: string[] = []
        const type = payload?.type ? `type=${payload.type}` : null
        if (type) details.push(type)
        if (payload?.stack) details.push(`stack:\n${payload.stack}`)
        if (payload?.componentStack) details.push(`componentStack:\n${payload.componentStack}`)
        const detailText = details.length ? `\n${details.join('\n')}` : ''
        return `[${prefix}] ${text}${detailText}`.trim()
    }

    ipcMain.on(MainEvents.RENDERER_LOG, (_event, data: any) => {
        const message = formatRendererLogMessage('RENDERER_LOG', data)
        const level = data?.error ? 'error' : data?.info ? 'info' : 'log'
        logger.renderer[level](message)
    })

    ipcMain.on(MainEvents.LOG_ERROR, (_event, errorInfo: any) => {
        const message = formatRendererLogMessage('LOG_ERROR', errorInfo)
        logger.renderer.error(message)
        const errorMessage = errorInfo?.message ?? t('main.events.rendererError')
        const error = new Error(errorMessage)
        if (errorInfo?.stack) {
            const componentStack = errorInfo?.componentStack ? `\nComponentStack:\n${errorInfo.componentStack}` : ''
            error.stack = `${errorInfo.stack}${componentStack}`
        }
        HandleErrorsElectron.handleError('renderer-error', errorInfo?.type ?? 'unknown', 'error-boundary', error)
    })
}

export const registerLogArchiveEvent = (): void => {
    let pending: Promise<DesktopLogArchiveResult> | undefined

    const createArchive = async (): Promise<DesktopLogArchiveResult> => {
        try {
            const logDirPath = path.join(app.getPath('appData'), 'PulseSync', 'logs')
            const now = new Date()
            const year = now.getFullYear()
            const month = String(now.getMonth() + 1).padStart(2, '0')
            const day = String(now.getDate()).padStart(2, '0')
            const archiveName = `logs-${year}-${month}-${day}.zip`
            const archivePath = path.join(logDirPath, archiveName)
            const zip = new AdmZip()
            let partial = false
            const collect = async (label: string, add: () => Promise<void>): Promise<void> => {
                try {
                    await add()
                } catch (error) {
                    partial = true
                    logger.main.warn(`Could not collect ${label} for the log archive`, error)
                }
            }

            const addFile = async (source: string, entry: string): Promise<void> => {
                await collect(entry, async () => {
                    zip.addFile(entry, await fs.promises.readFile(source))
                })
            }
            const addLogs = async (directory: string, prefix: string): Promise<void> => {
                await collect(prefix || 'PulseSync logs', async () => {
                    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
                        const source = path.join(directory, entry.name)
                        const target = path.posix.join(prefix, entry.name)
                        if (entry.isDirectory()) await addLogs(source, target)
                        else if (entry.isFile() && !/\.zip$/iu.test(entry.name) && target !== 'system-info.json') await addFile(source, target)
                    }
                })
            }

            await addLogs(logDirPath, '')
            await addLogs(getYandexMusicLogsPath(), 'yandexmusic/logs')
            await addFile(path.join(app.getPath('userData'), 'pulsesync_settings.json'), 'pulsesync_settings.json')
            await addFile(path.join(getYandexMusicAppDataPath(), 'config.json'), 'yandexmusic/config.json')
            await collect('system information', async () => {
                const userInfo = os.userInfo()
                const [gpuData, osInfo, memInfo] = await Promise.all([si.graphics(), si.osInfo(), si.mem()])
                const systemInfo = {
                    appVersion: DESKTOP_CORE_VERSION,
                    osType: os.type(),
                    osRelease: os.release(),
                    cpu: os.cpus(),
                    gpu: gpuData.controllers,
                    freeMemory: os.freemem(),
                    arch: os.arch(),
                    platform: os.platform(),
                    osInfo,
                    memInfo,
                    userInfo: { username: userInfo.username, homedir: userInfo.homedir },
                }
                zip.addFile('system-info.json', Buffer.from(JSON.stringify(systemInfo, null, 4), 'utf8'))
            })

            if (!zip.getEntries().length) return 'failed'
            await fs.promises.mkdir(logDirPath, { recursive: true })
            const temporaryPath = path.join(logDirPath, `.${randomUUID()}.zip`)
            try {
                await fs.promises.writeFile(temporaryPath, zip.toBuffer(), { flag: 'wx' })
                await fs.promises.rename(temporaryPath, archivePath)
            } catch (error) {
                await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined)
                throw error
            }
            try {
                shell.showItemInFolder(archivePath)
            } catch (error) {
                logger.main.warn('Could not reveal the saved log archive', error)
            }
            return partial ? 'partial' : 'complete'
        } catch (error) {
            logger.main.error('Error while creating the log archive', error)
            return 'failed'
        }
    }

    const requestArchive = () =>
        (pending ??= createArchive().finally(() => {
            pending = undefined
        }))

    ipcMain.handle(MainEvents.GET_LOG_ARCHIVE, requestArchive)
    ipcMain.on(MainEvents.GET_LOG_ARCHIVE, () => {
        void requestArchive()
    })
}
