import React, { useCallback, useEffectEvent, useId, useLayoutEffect, useRef } from 'react'
import ReactDOM from 'react-dom'

import cn from 'clsx'
import { AnimatePresence, motion } from 'framer-motion'

import ButtonV2 from '@shared/ui/buttonV2'

import { activateDialog } from './dialogFocus'

import * as styles from '@shared/ui/PSUI/CustomModalPS/CustomModalPS.module.scss'

import type { ReactNode } from 'react'

export interface ModalButton {
    key?: string
    text: string
    onClick: () => void
    variant?: 'primary' | 'secondary' | 'danger'
    disabled?: boolean
    initialFocus?: boolean
    className?: string
}

export interface CustomModalPSProps {
    className?: string
    backdropClassName?: string
    isOpen: boolean
    inline?: boolean
    allowNoChoice?: boolean
    onClose: () => void
    labelledBy?: string
    describedBy?: string
    title?: ReactNode
    text?: ReactNode
    subText?: ReactNode
    children?: ReactNode
    buttons?: ModalButton[]
}

const backdropVariants = {
    hidden: { opacity: 0 },
    visible: {
        opacity: 1,
        transition: { duration: 0.15, ease: 'easeOut' },
    },
    exit: {
        opacity: 0,
        transition: { duration: 0.15, ease: 'easeIn' },
    },
} as const

const modalVariants = {
    hidden: {
        opacity: 0,
        y: -8,
    },
    visible: {
        opacity: 1,
        y: 0,
        transition: { duration: 0.2, ease: 'easeOut' },
    },
    exit: {
        opacity: 0,
        y: -8,
        transition: { duration: 0.15, ease: 'easeIn' },
    },
} as const

const CustomModalPS: React.FC<CustomModalPSProps> = ({
    className,
    backdropClassName,
    isOpen,
    inline = false,
    onClose,
    labelledBy,
    describedBy,
    title,
    text,
    subText,
    children,
    allowNoChoice = true,
    buttons = [],
}) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return null
    }

    const isVertical = buttons.length > 2

    const titleId = useId()
    const descId = useId()
    const lastOpenTimeRef = useRef(0)
    const dialogRef = useRef<HTMLDivElement>(null)
    const initialButton =
        buttons.find(button => button.initialFocus && !button.disabled) ?? buttons.find(button => !button.disabled && button.variant !== 'danger')

    const protectedOnClose = useCallback(() => {
        if (allowNoChoice && Date.now() - lastOpenTimeRef.current > 500) {
            onClose()
        }
    }, [allowNoChoice, onClose])

    const closeOnEscape = useEffectEvent(protectedOnClose)
    useLayoutEffect(() => {
        if (!isOpen || !dialogRef.current) return
        lastOpenTimeRef.current = Date.now()
        return activateDialog(dialogRef.current, closeOnEscape, inline)
    }, [isOpen, inline])

    const renderButtons = () => {
        if (!buttons.length) return null

        const wrapperClass = cn(styles.buttonsWrapper, {
            [styles.buttonsVertical]: isVertical,
            [styles.buttonsHorizontal]: !isVertical,
        })

        return (
            <div className={wrapperClass}>
                {buttons.map(({ key, text: btnText, onClick, variant = 'primary', disabled, className }, index) => {
                    const variantClass = styles[`btn_${variant}` as keyof typeof styles] ?? styles.btn_primary

                    return (
                        <ButtonV2
                            key={key ?? `${btnText}-${index}`}
                            onClick={onClick}
                            disabled={disabled}
                            className={cn(styles.btnBase, variantClass, className)}
                            data-initial-focus={buttons[index] === initialButton ? true : undefined}
                        >
                            {btnText}
                        </ButtonV2>
                    )
                })}
            </div>
        )
    }

    const modal = (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    key="backdrop"
                    className={cn(styles.backdrop, backdropClassName)}
                    variants={backdropVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                    onClick={protectedOnClose}
                >
                    <motion.div
                        key="modal"
                        className={cn(styles.modal, className)}
                        variants={modalVariants}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        onClick={event => event.stopPropagation()}
                        ref={dialogRef}
                        tabIndex={-1}
                        role="dialog"
                        aria-modal={!inline}
                        aria-labelledby={title ? titleId : labelledBy}
                        aria-describedby={text || subText ? descId : describedBy}
                    >
                        {title && (
                            <div id={titleId} className={styles.title}>
                                {title}
                            </div>
                        )}

                        {(text || subText) && (
                            <div id={descId} className={styles.textBlock}>
                                {text && <p className={styles.description}>{text}</p>}
                                {subText && <p className={styles.subText}>{subText}</p>}
                            </div>
                        )}

                        {children}

                        {renderButtons()}
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    )

    return inline ? modal : ReactDOM.createPortal(modal, document.body)
}

export default CustomModalPS
