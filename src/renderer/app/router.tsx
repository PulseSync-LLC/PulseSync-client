import React, { lazy, Suspense, useContext } from 'react'

import { createHashRouter, Navigate } from 'react-router'

import { CLIENT_EXPERIMENTS, useExperiments } from '@app/providers/experiments'
import { useFriends } from '@app/providers/FriendsProvider'
import { useListening } from '@app/providers/ListeningProvider'
import HomePage from '@pages/home'
import Preloader from '@widgets/preloader'
import UserContext from '@entities/user/model/context'
import ErrorBoundary from '@shared/ui/errorBoundary/errorBoundary'

const Dev = lazy(() => import('@pages/dev'))
const AuthPage = lazy(() => import('@pages/auth'))
const CallbackPage = lazy(() => import('@pages/auth/callback'))
const UsersPage = lazy(() => import('@pages/users'))
const FriendsPage = lazy(() => import('@pages/friends'))
const ExtensionPage = lazy(() => import('@pages/extension'))
const JointPage = lazy(() => import('@pages/joint'))
const StorePage = lazy(() => import('@pages/store'))

function withErrorBoundary(node: React.ReactNode, waitForAuthorization = true) {
    const route = waitForAuthorization ? <WaitForAuthorization>{node}</WaitForAuthorization> : node
    return (
        <ErrorBoundary>
            <Suspense fallback={<Preloader />}>{route}</Suspense>
        </ErrorBoundary>
    )
}

function WaitForAuthorization({ children }: { children: React.ReactNode }) {
    const { loading } = useContext(UserContext)
    return loading ? <Preloader /> : children
}

function RequireAuthorized({ children }: { children: React.ReactNode }) {
    const { isAutonomousMode } = useContext(UserContext)

    if (isAutonomousMode) {
        return <Navigate to="/home" replace />
    }

    return <>{children}</>
}

function StoreRoute() {
    const { isAutonomousMode } = useContext(UserContext)
    const { isExperimentEnabled, loading } = useExperiments()
    const storeEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.ClientExtensionStoreAccess, false)

    if (loading) {
        return null
    }

    if (isAutonomousMode || !storeEnabled) {
        return <Navigate to="/home" replace />
    }

    return <StorePage />
}

function UsersRoute() {
    const { isAutonomousMode } = useContext(UserContext)
    const { isExperimentEnabled, loading } = useExperiments()
    const usersPageEnabled = isExperimentEnabled(CLIENT_EXPERIMENTS.ClientUsersPageAccess, false)

    if (loading) {
        return null
    }

    if (isAutonomousMode || !usersPageEnabled) {
        return <Navigate to="/home" replace />
    }

    return <UsersPage />
}

function JointRoute() {
    const { isExperimentEnabled, loading } = useExperiments()
    const listening = useListening()
    if (loading || listening.loading) return null
    if (!isExperimentEnabled(CLIENT_EXPERIMENTS.ClientListenTogether, false) || !listening.available) return <Navigate to="/home" replace />
    return <JointPage />
}

function FriendsRoute() {
    const { available, loading } = useFriends()
    if (loading) return null
    if (!available) return <Navigate to="/home" replace />
    return <FriendsPage />
}

export function createAppRouter() {
    return createHashRouter([
        { path: '/', element: <Navigate to="/home" replace /> },
        { path: '/home', element: withErrorBoundary(<HomePage />, false) },
        {
            path: '/extensions',
            element: withErrorBoundary(
                <RequireAuthorized>
                    <ExtensionPage />
                </RequireAuthorized>,
            ),
        },
        { path: '/auth', element: withErrorBoundary(<AuthPage />) },
        { path: '/dev', element: withErrorBoundary(<Dev />) },
        { path: '/auth/callback', element: withErrorBoundary(<CallbackPage />) },
        { path: '/users', element: withErrorBoundary(<UsersRoute />) },
        { path: '/friends', element: withErrorBoundary(<FriendsRoute />) },
        {
            path: '/:contactId',
            element: withErrorBoundary(
                <RequireAuthorized>
                    <ExtensionPage />
                </RequireAuthorized>,
            ),
        },
        { path: '/store', element: withErrorBoundary(<StoreRoute />) },
        { path: '/joint', element: withErrorBoundary(<JointRoute />) },
    ])
}
