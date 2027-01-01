import { useId, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import Cropper from 'react-easy-crop'
import { useTranslation } from 'react-i18next'

import * as styles from './profileImageCrop.module.scss'

import type { RefObject } from 'react'
import type { Area } from 'react-easy-crop'

interface ProfileImageCropProps {
    file: File
    kind: 'avatar' | 'banner'
    uploading: boolean
    onCancel: () => void
    onSave: (file: File) => void
}

const cropSettings = {
    avatar: { aspect: 1, maxWidth: 1024 },
    banner: { aspect: 1000 / 277, maxWidth: 2000 },
}

async function exportCrop(image: HTMLImageElement, area: Area, kind: ProfileImageCropProps['kind']) {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, cropSettings[kind].maxWidth / area.width)
    canvas.width = Math.round(area.width * scale)
    canvas.height = Math.round(area.height * scale)
    const context = canvas.getContext('2d')
    if (!context || !canvas.width || !canvas.height) throw new Error('Invalid crop')

    context.imageSmoothingQuality = 'high'
    context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.92))
    if (!blob?.size || blob.type !== 'image/webp') throw new Error('WebP export failed')
    return new File([blob], `${kind}.webp`, { type: blob.type })
}

export default function ProfileImageCrop({ file, kind, uploading, onCancel, onSave }: ProfileImageCropProps) {
    const { t } = useTranslation()
    const hintId = useId()
    const zoomId = useId()
    const [source, setSource] = useState('')
    const [crop, setCrop] = useState({ x: 0, y: 0 })
    const [zoom, setZoom] = useState(1)
    const [ready, setReady] = useState(false)
    const [error, setError] = useState<'decode' | 'export' | null>(null)
    const [exporting, setExporting] = useState(false)
    const imageRef = useRef<HTMLImageElement | null>(null)
    const cropperRef = useRef<RefObject<HTMLDivElement> | null>(null)
    const areaRef = useRef<Area | null>(null)
    const errorRef = useRef<HTMLParagraphElement>(null)
    const busy = exporting || uploading
    const disabled = busy || !ready || error === 'decode'
    const zoomLabel = `${Math.round(zoom * 100)}%`

    useLayoutEffect(() => {
        const url = URL.createObjectURL(file)
        setSource(url)
        setReady(false)
        setCrop({ x: 0, y: 0 })
        setZoom(1)
        setError(null)
        return () => {
            URL.revokeObjectURL(url)
            imageRef.current = null
            areaRef.current = null
        }
    }, [file])

    useLayoutEffect(() => {
        if (error) errorRef.current?.focus()
    }, [error])

    function updateArea(_: Area, pixels: Area) {
        if (!areaRef.current) {
            cropperRef.current?.current?.focus()
            setReady(true)
        }
        areaRef.current = pixels
    }

    async function save() {
        const image = imageRef.current
        const area = areaRef.current
        if (disabled || !image || !area) return
        setExporting(true)
        setError(null)
        try {
            const result = await exportCrop(image, area, kind)
            if (image === imageRef.current) onSave(result)
        } catch {
            if (image === imageRef.current) setError('export')
        } finally {
            setExporting(false)
        }
    }

    return (
        <div className={styles.editor}>
            <div className={styles.stage} inert={busy} hidden={error === 'decode'}>
                {source && error !== 'decode' && (
                    <Cropper
                        key={source}
                        image={source}
                        classes={{ cropAreaClassName: styles.cropArea }}
                        crop={crop}
                        zoom={zoom}
                        aspect={cropSettings[kind].aspect}
                        minZoom={1}
                        maxZoom={3}
                        onCropChange={setCrop}
                        onZoomChange={setZoom}
                        onCropAreaChange={updateArea}
                        setImageRef={ref => {
                            imageRef.current = ref.current
                        }}
                        setCropperRef={ref => {
                            cropperRef.current = ref
                        }}
                        cropperProps={{ role: 'group', 'aria-label': file.name, 'aria-describedby': hintId }}
                        mediaProps={{ onError: () => setError('decode') }}
                    />
                )}
            </div>
            <p id={hintId} className={styles.hint} hidden={error === 'decode'}>
                {t('profile.settings.crop.hint')}
            </p>
            <div className={styles.zoom}>
                <label htmlFor={zoomId}>{t('profile.settings.crop.zoom')}</label>
                <input
                    id={zoomId}
                    type="range"
                    min={1}
                    max={3}
                    step={0.01}
                    value={zoom}
                    aria-valuetext={zoomLabel}
                    onChange={event => setZoom(event.currentTarget.valueAsNumber)}
                    disabled={disabled}
                />
                <span>{zoomLabel}</span>
            </div>
            {error && (
                <p ref={errorRef} tabIndex={-1} className={styles.error} role="alert">
                    {t('profile.settings.crop.error')}
                </p>
            )}
            <div className={styles.actions}>
                <Button type="button" variant="secondary" uppercase={false} disabled={busy} onClick={onCancel}>
                    {t('common.cancel')}
                </Button>
                <Button type="button" uppercase={false} disabled={disabled} loading={busy} onClick={() => void save()}>
                    {t('profile.settings.crop.upload')}
                </Button>
            </div>
        </div>
    )
}
