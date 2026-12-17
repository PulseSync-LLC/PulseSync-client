import React from 'react'

import clsx from 'clsx'

import Layout from '@widgets/layout'
import pageStyles from '@widgets/layout/pageStyles'
import UserProfileModal from '@widgets/userProfileModal/UserProfileModal'

type PageLayoutProps = {
    title: string
    titleDetail?: {
        label: string
        icon?: string
    }
    children: React.ReactNode
    containerRef?: React.Ref<HTMLDivElement>
    className?: string
    onNavigate?: () => void
}

const PageLayout: React.FC<PageLayoutProps> = ({ title, titleDetail, children, containerRef, className, onNavigate }) => {
    return (
        <Layout title={title} titleDetail={titleDetail} onNavigate={onNavigate}>
            <div className={pageStyles.page}>
                <div className={pageStyles.container}>
                    <div ref={containerRef} className={clsx(pageStyles.main_container, className)}>
                        {children}
                        <UserProfileModal />
                    </div>
                </div>
            </div>
        </Layout>
    )
}

export default PageLayout
