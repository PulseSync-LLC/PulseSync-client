import artwork from './preloader.svg?inline'

import * as styles from './preloader.module.scss'

export default function Preloader({ status }: { status?: string }) {
    return (
        <div className={styles.preloader} role="progressbar" aria-label={status ?? 'PulseSync'}>
            <img src={artwork} width={82} height={173} alt="" />
            {status && <p>{status}</p>}
        </div>
    )
}
