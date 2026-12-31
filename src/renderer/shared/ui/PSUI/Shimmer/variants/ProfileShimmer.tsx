import * as styles from '@shared/ui/PSUI/Shimmer/variants/ProfileShimmer.module.scss'

export default function ProfileShimmer() {
    return (
        <div className={styles.shell}>
            <div className={styles.statusBar}>
                <div className={styles.statusText} />
                <div className={styles.statusIcon} />
            </div>

            <div className={styles.banner}>
                <div className={styles.profileMetaContainer}>
                    <div className={styles.identity}>
                        <div className={styles.avatar} />
                        <div className={styles.identityText}>
                            <div className={styles.dateLine} />
                            <div className={styles.nameRow}>
                                <div className={styles.nameLine} />
                                <div className={styles.badgesRow}>
                                    <div className={styles.badgeSmall} />
                                    <div className={styles.badgeSmall} />
                                    <div className={styles.badgeSmall} />
                                </div>
                            </div>
                            <div className={styles.usernameLine} />
                        </div>
                    </div>
                    <div className={styles.buttons}>
                        <div className={styles.buttonFull} />
                    </div>
                </div>
            </div>
        </div>
    )
}
