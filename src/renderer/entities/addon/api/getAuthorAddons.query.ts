import { gql } from '@apollo/client'

import type { TypedDocumentNode } from '@apollo/client'
import type { StoreAddon, StoreAddonRelease } from '@entities/addon/model/storeAddon.interface'

export type AuthorAddon = Pick<StoreAddon, 'id' | 'name' | 'type' | 'downloadCount'> & Pick<StoreAddonRelease, 'version' | 'avatarUrl' | 'bannerUrl'>

type AuthorAddonsData = {
    getPublicStoreAddons: {
        addons: AuthorAddon[]
        totalCount: number
        totalPages: number
    }
}

const getAuthorAddonsQuery: TypedDocumentNode<AuthorAddonsData, { userId: string; page: number }> = gql`
    query GetAuthorAddons($userId: String!, $page: Int!) {
        getPublicStoreAddons(submittedById: $userId, page: $page, pageSize: 6, sortBy: "publishedAt", sortOrder: "desc") {
            totalCount
            totalPages
            addons {
                id
                name
                type
                version
                avatarUrl
                bannerUrl
                downloadCount
            }
        }
    }
`

export default getAuthorAddonsQuery
