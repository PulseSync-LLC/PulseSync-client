import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@pulsesync/uikit/actions'
import { Input } from '@pulsesync/uikit/inputs'
import { useTranslation } from 'react-i18next'
import { MdPhotoCamera } from 'react-icons/md'

import { profileImageError, useProfileUploads } from '@features/settings/model/profileUploads'
import userContext from '@entities/user/model/context'
import CustomModalPS from '@shared/ui/PSUI/CustomModalPS'
import { Avatar, Banner } from '@shared/ui/PSUI/Image'

import ProfileImageCrop from './ProfileImageCrop'

import * as styles from './profileSettings.module.scss'

import type { UploadKind } from '@features/settings/model/profileUploads'
import type { useProfileNames } from '@widgets/modalContainer/modals/SettingsModal/model/useProfileNames'
import type { ChangeEvent } from 'react'

export default function ProfileSettings({ names }: { names: ReturnType<typeof useProfileNames> }) {
    const { user } = useContext(userContext)
    const { t } = useTranslation()
    const id = useId()
    const { avatar, banner } = useProfileUploads()
    const [crop, setCrop] = useState<{ file: File; kind: UploadKind } | null>(null)
    const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
    const returnFocus = useRef<HTMLInputElement | null>(null)
    const uploadAlert = useRef<HTMLParagraphElement>(null)
    const progress = avatar.progress ?? banner.progress
    const busy = names.loading || Boolean(progress)

    useLayoutEffect(() => {
        if (crop && notice && !notice.ok) uploadAlert.current?.focus()
        if (!crop && !busy && returnFocus.current) {
            returnFocus.current.focus()
            returnFocus.current = null
        }
    }, [crop, busy, notice])

    function cancelCrop() {
        setCrop(null)
        setNotice(null)
    }

    async function upload(kind: UploadKind, file: File) {
        setNotice(null)
        const result = await (kind === 'avatar' ? avatar : banner).upload(file)
        if (!result) return
        setNotice(result)
        if (result.ok) setCrop(null)
    }

    function selectImage(event: ChangeEvent<HTMLInputElement>, kind: UploadKind) {
        const input = event.currentTarget
        const file = input.files?.[0]
        if (!file || busy) return
        const message = profileImageError(kind, file)
        if (message) {
            input.value = ''
            return setNotice({ ok: false, message })
        }

        returnFocus.current = input
        setNotice(null)
        if (file.type === 'image/gif') {
            void (kind === 'avatar' ? avatar : banner).onChange(event)
            return
        }
        input.value = ''
        setCrop({ file, kind })
    }

    const feedback = (
        <>
            {progress && (
                <progress
                    className={styles.progress}
                    aria-label={t(avatar.progress ? 'header.uploadAvatar' : 'header.uploadBanner')}
                    value={progress.total ? progress.loaded : undefined}
                    max={progress.total}
                />
            )}
            {notice && (
                <p ref={uploadAlert} tabIndex={-1} className={notice.ok ? styles.hint : styles.error} role={notice.ok ? 'status' : 'alert'}>
                    {t(notice.message)}
                </p>
            )}
        </>
    )

    return (
        <section className={styles.panel} aria-labelledby={id}>
            <h2 className={styles.title} id={id}>
                {t('settingsModal.sections.profile')}
            </h2>
            <div className={styles.media}>
                <div className={styles.banner}>
                    <Banner hash={user.bannerHash} ext={user.bannerType} sizes="720px" alt="" allowAnimate />
                    <label className={styles.changeBanner}>
                        <MdPhotoCamera aria-hidden="true" />
                        {t('profile.settings.changeBanner')}
                        <input type="file" name="banner" accept="image/*" disabled={busy} onChange={event => selectImage(event, 'banner')} />
                    </label>
                </div>
                <div className={styles.identity}>
                    <label className={styles.avatar}>
                        <Avatar hash={user.avatarHash} ext={user.avatarType} sizes="80px" alt="" allowAnimate />
                        <span>
                            <MdPhotoCamera aria-hidden="true" />
                        </span>
                        <input
                            type="file"
                            name="avatar"
                            accept="image/*"
                            aria-label={t('profile.settings.changeAvatar')}
                            disabled={busy}
                            onChange={event => selectImage(event, 'avatar')}
                        />
                    </label>
                    <div className={styles.preview}>
                        <strong dir="auto">{names.nickname.trim() || user.nickname}</strong>
                        <span>@{names.username.trim().toLowerCase() || user.username}</span>
                    </div>
                </div>
                <p className={styles.hint}>{t('profile.settings.imageHint')}</p>
            </div>
            {!crop && feedback}
            <form
                className={styles.form}
                aria-labelledby={id}
                method="post"
                noValidate
                onSubmit={event => {
                    if (busy) event.preventDefault()
                    else void names.submit(event)
                }}
            >
                {(['username', 'nickname'] as const).map(field => {
                    const username = field === 'username'
                    const error = names.errors[field]
                    const fieldId = `${id}-${field}`
                    return (
                        <div key={field} className={styles.field}>
                            <label htmlFor={fieldId}>{t(username ? 'profile.settings.username' : 'profile.settings.nickname')}</label>
                            <Input
                                id={fieldId}
                                name={field}
                                autoComplete={field}
                                autoCapitalize={username ? 'none' : undefined}
                                autoCorrect={username ? 'off' : undefined}
                                spellCheck={false}
                                leftIcon={username ? '@' : undefined}
                                value={names[field]}
                                onChange={event => names.edit(field, username ? event.target.value.replace(/^@+/, '') : event.target.value)}
                                maxLength={username ? undefined : 64}
                                minLength={username ? 3 : 1}
                                readOnly={busy}
                                required
                                aria-invalid={Boolean(error)}
                                aria-describedby={`${fieldId}-hint`}
                            />
                            <span id={`${fieldId}-hint`} className={error ? styles.error : styles.hint}>
                                {t(error ?? (username ? 'profile.settings.usernameHint' : 'profile.settings.nicknameHint'))}
                            </span>
                        </div>
                    )
                })}
                {names.errors.form && (
                    <p role="alert" className={styles.error}>
                        {t(names.errors.form)}
                    </p>
                )}
                <div className={styles.actions}>
                    <Button type="button" variant="secondary" uppercase={false} disabled={busy || !names.dirty} onClick={names.reset}>
                        {t('common.reset')}
                    </Button>
                    <Button type="submit" uppercase={false} disabled={busy || !names.dirty} loading={names.loading}>
                        {t('changes.saveChanges')}
                    </Button>
                </div>
            </form>
            <CustomModalPS
                isOpen={Boolean(crop)}
                onClose={() => {
                    if (!busy) cancelCrop()
                }}
                className={styles.cropDialog}
                title={crop && t(crop.kind === 'avatar' ? 'profile.settings.crop.avatar' : 'profile.settings.crop.banner')}
            >
                {crop && (
                    <ProfileImageCrop
                        file={crop.file}
                        kind={crop.kind}
                        uploading={Boolean(progress)}
                        onCancel={cancelCrop}
                        onSave={file => void upload(crop.kind, file)}
                    />
                )}
                {crop && feedback}
            </CustomModalPS>
        </section>
    )
}
