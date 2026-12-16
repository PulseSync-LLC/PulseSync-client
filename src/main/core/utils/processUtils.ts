import process from 'process'

import { t } from '../../shared/i18n'
import { showBackgroundNotification } from '../backgroundNotifications'

export function checkCLIArguments(isAppDev: boolean): boolean {
    const args = process.argv.slice(1)
    if (args.length > 0 && !isAppDev) {
        if (
            args.some(arg => {
                return arg.startsWith('pulsesync://') || arg.endsWith('.pext')
            })
        ) {
            return false
        }
        if (args.includes('--updated')) {
            showBackgroundNotification(t('main.process.updateCompleteTitle'), t('main.process.updateCompleteBody'))
            return true
        }
    }
    return false
}
