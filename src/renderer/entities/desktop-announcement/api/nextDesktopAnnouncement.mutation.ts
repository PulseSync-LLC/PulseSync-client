import { gql } from '@apollo/client'

export default gql`
    mutation NextDesktopAnnouncement($input: NextDesktopAnnouncementInput!) {
        nextDesktopAnnouncement(input: $input) {
            id
            deliveryVersion
            preview
            expiresAt
            content {
                category
                title
                blocks {
                    kind
                    text
                    url
                    alt
                }
                actions {
                    id
                    label
                    kind
                    target
                }
            }
        }
    }
`
