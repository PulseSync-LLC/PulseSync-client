import artwork from './preloader.svg?inline'

import * as styles from './preloader.module.scss'

export default function Preloader() {
    return (
        <div className={styles.preloader} role="progressbar" aria-label="PulseSync">
            <img src={artwork} width={82} height={173} alt="" />
        </div>
    )
}
