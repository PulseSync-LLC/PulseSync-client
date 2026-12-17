import React from 'react'

import { useTranslation } from 'react-i18next'

import ProgressBar from '@shared/ui/ProgressBar'

import * as style from '@entities/user/ui/LevelProgress/levelProgress.module.scss'

interface LevelProgressProps {
    totalPoints: number
    currentLevel: number
    progressInCurrentLevel: number
    currentLevelThreshold: number
}

const LevelProgress: React.FC<LevelProgressProps> = ({ totalPoints, currentLevel, progressInCurrentLevel, currentLevelThreshold }) => {
    const { t } = useTranslation()
    const levelLabel = t('levelProgress.level', { level: currentLevel })

    return (
        <div className={style.level_progress}>
            <div className={style.level_header}>
                <span>{levelLabel}</span>
                <span>{t('levelProgress.totalPoints', { totalPoints })}</span>
            </div>
            <div className={style.progress_bar}>
                <ProgressBar
                    key={currentLevel}
                    className={style.progress_fill}
                    label={levelLabel}
                    value={progressInCurrentLevel}
                    max={currentLevelThreshold}
                />
                <div className={style.progress_content}>
                    <div className={style.level_box}>{currentLevel}</div>
                    <div className={style.points}>
                        ⭐ {progressInCurrentLevel}/{currentLevelThreshold}
                    </div>
                    <div className={style.level_box}>{currentLevel + 1}</div>
                </div>
            </div>
        </div>
    )
}

export default LevelProgress
