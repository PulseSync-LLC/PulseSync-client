import { useEffect, useState } from 'react'

import type { Provider } from '@entities/user/api/oauthProviders'

export interface PendingEmail {
    email: string
    resendAt: number
    expiresAt: number
}

export function useConnectionRequests() {
    const [pendingEmail, setPendingEmail] = useState<PendingEmail | null>(null)
    const [waiting, setWaiting] = useState<Provider | null>(null)

    useEffect(() => {
        if (!waiting) return
        const timer = window.setTimeout(() => setWaiting(null), 10 * 60_000)
        return () => window.clearTimeout(timer)
    }, [waiting])

    return { pendingEmail, setPendingEmail, waiting, setWaiting }
}

export type ConnectionRequests = ReturnType<typeof useConnectionRequests>
