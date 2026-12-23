import React, { useRef, useState } from 'react'

import rendererHttpClient from '@shared/api/http/client'
import toast from '@shared/ui/toast'

import type { HttpUploadProgress } from '@common/http/types'
import type { TFunction } from 'i18next'

type UploadKind = 'avatar' | 'banner'

type UploadProfileMediaParams = {
    kind: UploadKind
    file: File
    setProgress: (progress: HttpUploadProgress) => void
    isCurrent: () => boolean
    setUser: React.Dispatch<React.SetStateAction<any>>
    t: TFunction
}

const uploadConfig = {
    avatar: {
        endpoint: 'avatar',
        hashKey: 'avatarHash',
        typeKey: 'avatarType',
        successKey: 'header.avatarUploadSuccess',
        unknownKey: 'header.avatarUploadUnknownError',
        forbiddenKey: 'header.avatarUploadForbidden',
        retryKey: 'header.avatarUploadRetry',
        allowFileNotImageError: true,
        tooLargeKey: 'header.avatarFileTooLarge',
        maxFileSize: 5 * 1024 * 1024,
    },
    banner: {
        endpoint: 'banner',
        hashKey: 'bannerHash',
        typeKey: 'bannerType',
        successKey: 'header.bannerUploadSuccess',
        unknownKey: 'header.bannerUploadUnknownError',
        forbiddenKey: 'header.bannerUploadForbidden',
        retryKey: 'header.bannerUploadRetry',
        allowFileNotImageError: false,
        tooLargeKey: 'header.bannerFileTooLarge',
        maxFileSize: 5 * 1024 * 1024,
    },
} as const

type UploadProfileMediaResponse = {
    hash?: string
    message?: string
    ok?: boolean
    type?: string
}

export function useProfileUpload(kind: UploadKind, setUser: UploadProfileMediaParams['setUser'], t: TFunction) {
    const [progress, setProgress] = useState<HttpUploadProgress | null>(null)
    const attempt = useRef(0)

    async function onChange(event: React.ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0]
        if (!file) return
        const id = ++attempt.current
        const isCurrent = () => attempt.current === id
        setProgress({ loaded: 0 })
        try {
            await uploadProfileMedia({ kind, file, setProgress, isCurrent, setUser, t })
        } finally {
            if (isCurrent()) {
                attempt.current++
                setProgress(null)
            }
        }
    }

    return { progress, onChange }
}

async function uploadProfileMedia({ kind, file, setProgress, isCurrent, setUser, t }: UploadProfileMediaParams) {
    const currentConfig = uploadConfig[kind]

    if (file.size > currentConfig.maxFileSize) {
        toast.custom('error', t('header.uploadAttentionTitle'), t(currentConfig.tooLargeKey))
        return
    }

    const formData = new FormData()
    formData.append('file', file)

    try {
        const response = await rendererHttpClient.post<UploadProfileMediaResponse>(`/cdn/${currentConfig.endpoint}/upload`, {
            auth: true,
            body: formData,
            onUploadProgress: ({ loaded, total }) => {
                if (!isCurrent() || !Number.isFinite(loaded) || loaded < 0) return
                setProgress({ loaded, total })
            },
        })

        if (!isCurrent()) return
        const data = response.data

        if (response.ok && data?.ok) {
            setUser((prev: any) => ({
                ...prev,
                [currentConfig.hashKey]: data.hash,
                [currentConfig.typeKey]: data.type,
            }))
            toast.custom('success', t('common.doneTitle'), t(currentConfig.successKey))
            return
        }

        if (response.ok) {
            toast.custom('error', t('common.oopsTitle'), t(currentConfig.unknownKey))
            return
        }

        switch (data?.message) {
            case 'FILE_TOO_LARGE':
                toast.custom('error', t('header.uploadAttentionTitle'), t(currentConfig.tooLargeKey))
                break
            case 'FILE_NOT_ALLOWED':
                toast.custom(
                    'error',
                    t('header.uploadAttentionTitle'),
                    t(currentConfig.allowFileNotImageError ? 'header.fileNotImage' : currentConfig.retryKey),
                )
                break
            case 'UPLOAD_FORBIDDEN':
                toast.custom('error', t('header.accessDeniedTitle'), t(currentConfig.forbiddenKey))
                break
            default:
                toast.custom('error', t('common.oopsTitle'), t(currentConfig.retryKey))
                break
        }
    } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to upload profile media:', error)
        toast.custom('error', t('common.oopsTitle'), t(currentConfig.retryKey))
    }
}
