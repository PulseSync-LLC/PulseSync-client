import React, { useId, useState } from 'react'

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { MdChevronRight, MdDownload, MdSync } from 'react-icons/md'

import * as styles from '@pages/extension/extension.module.scss'

import type Addon from '@entities/addon/model/addon.interface'
import type { AddonUpdateProgress } from '@pages/extension/model/storeUpdates'
import type { TFunction } from 'i18next'

export type AddonUpdates = {
    addons: Addon[]
    filtered: boolean
    progress: AddonUpdateProgress | null
    disabled: boolean
    onUpdateAll: () => void
}

type Props = {
    updates: AddonUpdates
    renderAddonCard: (addon: Addon) => React.ReactNode
    t: TFunction
}

export default function AddonUpdatesGroup({ updates, renderAddonCard, t }: Props) {
    const { addons, filtered, progress, disabled, onUpdateAll } = updates
    const [expanded, setExpanded] = useState(false)
    const listId = useId()
    const reducedMotion = useReducedMotion()
    const transition = { duration: reducedMotion ? 0 : 0.18 }
    const label = t(filtered || addons.length === 1 ? 'layout.updateAction' : 'extensions.updates.updateAll')

    return (
        <AnimatePresence initial={false}>
            {addons.length > 0 || progress ? (
                <motion.div
                    key="updates"
                    className={styles.updatesGroup}
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={transition}
                >
                    <div className={styles.updatesHeader}>
                        <button
                            type="button"
                            className={styles.updatesToggle}
                            aria-expanded={expanded}
                            aria-controls={listId}
                            onClick={() => setExpanded(open => !open)}
                        >
                            <MdDownload size={18} aria-hidden />
                            <span aria-live="polite">{progress ? t('extensions.updates.progress', progress) : t('extensions.updates.title')}</span>
                            {!progress && <span className={styles.updatesCount}>({addons.length})</span>}
                            <MdChevronRight size={16} aria-hidden />
                        </button>
                        <button type="button" className={styles.updateAll} disabled={disabled || !!progress} onClick={onUpdateAll} aria-label={label}>
                            {progress ? <MdSync size={18} aria-hidden /> : label}
                        </button>
                    </div>
                    <div id={listId} inert={!expanded} aria-hidden={!expanded}>
                        <AnimatePresence initial={false}>
                            {expanded && (
                                <motion.div initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={transition}>
                                    <div className={styles.addonGroupCards}>{addons.map(renderAddonCard)}</div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>
                </motion.div>
            ) : null}
        </AnimatePresence>
    )
}
