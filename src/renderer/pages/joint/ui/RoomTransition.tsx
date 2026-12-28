import { type ReactNode, useRef } from 'react'

import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'framer-motion'

import * as styles from '../joint.module.scss'

interface Props {
    children: ReactNode
    scrollIntoView?: boolean
    id?: string
}

const collapsed = { height: 0, opacity: 0 }
const expanded = { height: 'auto', opacity: 1 }

function useTransition() {
    const reduced = useReducedMotion()
    const present = useIsPresent()
    return {
        initial: collapsed,
        animate: expanded,
        exit: collapsed,
        transition: { duration: reduced ? 0 : 0.2, ease: 'easeOut' as const },
        inert: !present,
        className: styles.reveal,
    }
}

export function RoomRow({ children }: { children: ReactNode }) {
    const transition = useTransition()
    return <motion.li {...transition}>{children}</motion.li>
}

function Panel({ children, id, scrollIntoView }: Props) {
    const ref = useRef<HTMLDivElement>(null)
    const transition = useTransition()
    return (
        <motion.div
            {...transition}
            id={id}
            ref={ref}
            onAnimationComplete={() => {
                if (!scrollIntoView || transition.inert) return
                ref.current?.scrollIntoView({ block: 'nearest', behavior: transition.transition.duration ? 'smooth' : 'instant' })
            }}
        >
            {children}
        </motion.div>
    )
}

export function RoomSection({ children, ...props }: Props) {
    return <AnimatePresence initial={false}>{children && <Panel {...props}>{children}</Panel>}</AnimatePresence>
}
