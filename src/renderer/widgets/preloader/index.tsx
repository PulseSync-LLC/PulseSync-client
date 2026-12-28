import logo from './preloader.svg?inline'
import spinner from './spinner.svg?inline'

import * as styles from './preloader.module.scss'

// React replaces the startup overlay. Keep the new spinner at the same angle.
const spinStart = document.querySelector('.startup-overlay .preloader-spinner')?.getAnimations()[0]?.startTime

function continueSpin(element: HTMLImageElement | null) {
    if (spinStart == null) return
    const animation = element?.getAnimations()[0]
    if (animation) animation.startTime = spinStart
}

export default function Preloader({ status }: { status?: string }) {
    return (
        <div className={styles.preloader} role="progressbar" aria-label={status ?? 'PulseSync'}>
            <div className="preloader-artwork">
                <img src={logo} width={82} height={82} alt="" />
                <img ref={continueSpin} className="preloader-spinner" src={spinner} width={43} height={43} alt="" />
            </div>
            {status && <p>{status}</p>}
        </div>
    )
}
