import { gql } from '@apollo/client'

export default gql`
    mutation RecordDesktopAnnouncementEvent($input: DesktopAnnouncementEventInput!) {
        recordDesktopAnnouncementEvent(input: $input)
    }
`
