import './i18n'

import { ApolloProvider } from '@apollo/client/react'

import AppPage from '@app/AppShell'
import { ModalProvider } from '@app/providers/modal'
import BrowserDownloadBanner from '@widgets/browserDownloadBanner'
import ModalContainer from '@widgets/modalContainer/ModalContainer'
import client from '@shared/api/apolloClient'
import ErrorBoundary from '@shared/ui/errorBoundary/errorBoundary'
import { ToastStack } from '@shared/ui/toast'

function App() {
    if (!window.pulsesyncDesktop) {
        return <BrowserDownloadBanner />
    }

    return (
        <>
            <ToastStack />
            <ErrorBoundary>
                <ApolloProvider client={client}>
                    <ModalProvider>
                        <ModalContainer />
                        <AppPage />
                    </ModalProvider>
                </ApolloProvider>
            </ErrorBoundary>
        </>
    )
}

export default App
