import { createContext, useContext, useState } from 'react'

import { useTranslation } from 'react-i18next'

import userContext from '@entities/user/model/context'
import rendererHttpClient from '@shared/api/http/client'
import toast from '@shared/ui/toast'

import type { HttpUploadProgress } from '@common/http/types'
import type { ChangeEvent, ReactNode } from 'react'

export type UploadKind = 'avatar' | 'banner'

const uploadConfig = {
    avatar: {
        hashKey: 'avatarHash',
        typeKey: 'avatarType',
        successKey: 'header.avatarUploadSuccess',
        unknownKey: 'header.avatarUploadUnknownError',
        forbiddenKey: 'header.avatarUploadForbidden',
        retryKey: 'header.avatarUploadRetry',
        tooLargeKey: 'header.avatarFileTooLarge',
    },
    banner: {
        hashKey: 'bannerHash',
        typeKey: 'bannerType',
        successKey: 'header.bannerUploadSuccess',
        unknownKey: 'header.bannerUploadUnknownError',
        forbiddenKey: 'header.bannerUploadForbidden',
        retryKey: 'header.bannerUploadRetry',
        tooLargeKey: 'header.bannerFileTooLarge',
    },
} as const

type UploadProfileMediaResponse = {
    hash?: string
    message?: string
    ok?: boolean
    type?: string
}

export function profileImageError(kind: UploadKind, file: File) {
    if (file.size > 5 * 1024 * 1024) return uploadConfig[kind].tooLargeKey
    if (!file.size || !file.type.startsWith('image/')) return 'header.fileNotImage'
}

function useProfileUpload(kind: UploadKind) {
    const { user, setUser } = useContext(userContext)
    const { t } = useTranslation()
    const [progress, setProgress] = useState<HttpUploadProgress | null>(null)
    const config = uploadConfig[kind]

    async function upload(file: File) {
        if (progress) return
        const validationError = profileImageError(kind, file)
        if (validationError) return { ok: false, title: 'header.uploadAttentionTitle', message: validationError }

        const formData = new FormData()
        formData.append('file', file)
        let active = true
        setProgress({ loaded: 0 })
        try {
            const { ok, data } = await rendererHttpClient.post<UploadProfileMediaResponse>(`/cdn/${kind}/upload`, {
                auth: true,
                body: formData,
                timeoutMs: 60_000,
                onUploadProgress: ({ loaded, total }) => {
                    if (active && Number.isFinite(loaded) && loaded >= 0) setProgress({ loaded, total })
                },
            })

            if (ok && data?.ok && data.hash && data.type) {
                const { hash, type } = data
                setUser(prev => (prev.id === user.id ? { ...prev, [config.hashKey]: hash, [config.typeKey]: type } : prev))
                return { ok: true, title: 'common.doneTitle', message: config.successKey }
            }

            switch (data?.message) {
                case 'FILE_TOO_LARGE':
                    return { ok: false, title: 'header.uploadAttentionTitle', message: config.tooLargeKey }
                case 'FILE_NOT_ALLOWED':
                    return { ok: false, title: 'header.uploadAttentionTitle', message: 'header.fileNotImage' }
                case 'UPLOAD_FORBIDDEN':
                    return { ok: false, title: 'header.accessDeniedTitle', message: config.forbiddenKey }
                default:
                    return { ok: false, title: 'common.oopsTitle', message: ok ? config.unknownKey : config.retryKey }
            }
        } catch {
            return { ok: false, title: 'common.oopsTitle', message: config.retryKey }
        } finally {
            active = false
            setProgress(null)
        }
    }

    async function onChange(event: ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        const result = await upload(file)
        if (result) toast.custom(result.ok ? 'success' : 'error', t(result.title), t(result.message))
    }

    return { progress, onChange, upload }
}

const ProfileUploadsContext = createContext<Record<UploadKind, ReturnType<typeof useProfileUpload>> | null>(null)

export function ProfileUploadsProvider({ children }: { children: ReactNode }) {
    const avatar = useProfileUpload('avatar')
    const banner = useProfileUpload('banner')
    return <ProfileUploadsContext.Provider value={{ avatar, banner }}>{children}</ProfileUploadsContext.Provider>
}

export function useProfileUploads() {
    const uploads = useContext(ProfileUploadsContext)
    if (!uploads) throw new Error('ProfileUploadsProvider is missing')
    return uploads
}
