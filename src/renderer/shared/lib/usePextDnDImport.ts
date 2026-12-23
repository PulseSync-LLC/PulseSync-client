import { useEffect } from 'react'

import { useTranslation } from 'react-i18next'

import { useModalContext } from '@app/providers/modal'
import { desktopApi } from '@shared/desktop/desktopApi'
import toast from '@shared/ui/toast'

const PEXT_EXT = '.pext'

const isPext = (value: string): boolean => value.toLowerCase().endsWith(PEXT_EXT)

const hasFilePayload = (event: DragEvent): boolean => {
    const types = event.dataTransfer?.types
    return !!types && Array.from(types).includes('Files')
}

const getFileNames = (event: DragEvent): string[] => {
    const byFiles = event.dataTransfer?.files ? Array.from(event.dataTransfer.files).map(file => file.name) : []
    const byItems = event.dataTransfer?.items
        ? Array.from(event.dataTransfer.items)
              .filter(item => item.kind === 'file')
              .map(item => item.getAsFile()?.name || '')
        : []
    return Array.from(new Set([...byFiles, ...byItems].filter(Boolean)))
}

const isUnsupportedPayload = (event: DragEvent): boolean => {
    const names = getFileNames(event)
    return names.some(name => !isPext(name))
}

const getUriValues = (event: DragEvent): string[] => {
    const uriList = event.dataTransfer?.getData('text/uri-list') || ''
    const plainText = event.dataTransfer?.getData('text/plain') || ''
    return [uriList, plainText]
        .flatMap(raw => raw.split(/\r?\n/))
        .map(value => value.trim())
        .filter(value => value.length > 0 && !value.startsWith('#'))
}

const setDropEffect = (event: DragEvent, effect: DataTransfer['dropEffect']): void => {
    event.preventDefault()
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = effect
    }
}

export function usePextDnDImport(): void {
    const { t } = useTranslation()
    const { Modals, openModal, closeModal, setModalState } = useModalContext()

    useEffect(() => {
        if (typeof window === 'undefined') return

        const onDrag = (event: DragEvent): void => {
            if (!hasFilePayload(event)) {
                if (event.dataTransfer?.types.includes('text/uri-list')) setDropEffect(event, 'copy')
                return
            }
            const supported = !isUnsupportedPayload(event)
            setDropEffect(event, supported ? 'copy' : 'none')
            setModalState(Modals.PEXT_DND_MODAL, { isValidFileType: supported })
            openModal(Modals.PEXT_DND_MODAL)
        }

        const onDragEnd = (): void => {
            closeModal(Modals.PEXT_DND_MODAL)
        }

        const onDrop = async (event: DragEvent): Promise<void> => {
            closeModal(Modals.PEXT_DND_MODAL)
            if (isUnsupportedPayload(event)) {
                setDropEffect(event, 'none')
                return
            }

            if (!hasFilePayload(event) && !event.dataTransfer?.types.includes('text/uri-list')) return
            const file = Array.from(event.dataTransfer?.files ?? []).find(entry => isPext(entry.name))
            const uri = getUriValues(event).find(value => value.toLowerCase().startsWith('file://') && isPext(value))
            const source = file ?? uri
            if (!source) return
            setDropEffect(event, 'copy')

            try {
                const result = await desktopApi.addons.importPext(source, uri)
                if (!result.success) throw new Error(result.reason)
            } catch (error) {
                console.error('Failed to import dropped .pext file:', error)
                toast.custom('error', t('common.errorTitle'), t('extensions.importPextFailed'))
            }
        }

        window.addEventListener('dragenter', onDrag, true)
        window.addEventListener('dragover', onDrag, true)
        window.addEventListener('drop', onDrop, true)
        window.addEventListener('dragleave', onDragEnd, true)

        return () => {
            window.removeEventListener('dragenter', onDrag, true)
            window.removeEventListener('dragover', onDrag, true)
            window.removeEventListener('drop', onDrop, true)
            window.removeEventListener('dragleave', onDragEnd, true)
        }
    }, [Modals, closeModal, openModal, setModalState, t])
}
