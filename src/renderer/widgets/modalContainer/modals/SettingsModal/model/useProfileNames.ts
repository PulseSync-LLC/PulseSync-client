import { useCallback, useContext, useState } from 'react'

import { CombinedGraphQLErrors } from '@apollo/client/errors'
import { useMutation } from '@apollo/client/react'
import { useTranslation } from 'react-i18next'

import updateUserInfo from '@entities/user/api/updateUserInfo.mutation'
import userContext from '@entities/user/model/context'
import toast from '@shared/ui/toast'

import type { ProfileNames } from '@entities/user/api/updateUserInfo.mutation'
import type { FormEvent } from 'react'

type FormErrors = Partial<Record<keyof ProfileNames | 'form', string>>

function getSaveError(error: unknown): FormErrors {
    if (CombinedGraphQLErrors.is(error)) {
        for (const { message } of error.errors) {
            if (message.includes('USERNAME_TAKEN')) return { username: 'profile.settings.usernameTaken' }
            if (message.includes('INVALID_USERNAME')) return { username: 'profile.settings.usernameInvalid' }
            if (message.includes('INVALID_NICKNAME')) return { nickname: 'profile.settings.nicknameInvalid' }
        }
    }
    return { form: 'profile.settings.saveFailed' }
}

export function useProfileNames() {
    const { user, setUser } = useContext(userContext)
    const { t } = useTranslation()
    const [update, { loading }] = useMutation(updateUserInfo)
    const [draft, setDraft] = useState<Partial<ProfileNames>>({})
    const [errors, setErrors] = useState<FormErrors>({})

    const username = draft.username ?? user.username
    const nickname = draft.nickname ?? user.nickname
    const input: Partial<ProfileNames> = {}
    const nextUsername = username.trim().replace(/^@+/, '').toLowerCase()
    const nextNickname = nickname.trim().replace(/\s+/g, ' ')
    if (draft.username !== undefined && nextUsername !== user.username.toLowerCase()) input.username = nextUsername
    if (draft.nickname !== undefined && nextNickname !== user.nickname) input.nickname = nextNickname
    const dirty = Object.keys(input).length > 0

    const reset = useCallback(() => {
        setDraft({})
        setErrors({})
    }, [])

    function edit(field: keyof ProfileNames, value: string) {
        setDraft(prev => ({ ...prev, [field]: value }))
        setErrors(prev => ({ ...prev, [field]: undefined, form: undefined }))
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!dirty || loading) return

        const form = event.currentTarget
        function showErrors(messages: FormErrors) {
            setErrors(messages)
            if (!form.isConnected) {
                toast.custom(
                    'error',
                    t('common.oopsTitle'),
                    t(messages.username ?? messages.nickname ?? messages.form ?? 'profile.settings.saveFailed'),
                )
                return
            }
            const field = messages.username ? 'username' : messages.nickname ? 'nickname' : null
            if (field) form.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus()
        }

        const invalid: FormErrors = {}
        if (input.username !== undefined) {
            if (!/^[a-z0-9._]{3,32}$/.test(input.username)) invalid.username = 'profile.settings.usernameInvalid'
            else if (/^[._]|[._]$|[._]{2}/.test(input.username)) invalid.username = 'profile.settings.usernameSeparators'
        }
        if (input.nickname !== undefined && (!input.nickname || input.nickname.length > 64)) invalid.nickname = 'profile.settings.nicknameInvalid'
        if (invalid.username || invalid.nickname) return showErrors(invalid)

        setErrors({})
        try {
            const { data } = await update({ variables: { input }, context: { fetchOptions: { signal: AbortSignal.timeout(30_000) } } })
            const saved = data?.updateUserInfo
            if (!saved || saved.id !== user.id) return showErrors({ form: 'profile.settings.saveFailed' })

            setUser(prev => (prev.id === saved.id ? { ...prev, username: saved.username, nickname: saved.nickname } : prev))
            reset()
            toast.custom('success', t('common.doneTitle'), t('profile.settings.saved'))
        } catch (error) {
            showErrors(getSaveError(error))
        }
    }

    return { username, nickname, dirty, loading, errors, edit, submit, reset }
}
