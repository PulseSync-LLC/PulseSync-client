import { appendFileSync, readFileSync } from 'node:fs'

const read = file => JSON.parse(readFileSync(`prepared/${file}`, 'utf8'))
const op = read('operation.json')
const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY, GITHUB_RUN_ATTEMPT, OPERATION_DIGEST, BUILD_NUMBER } = process.env
const repo = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}`
const lines = [
    `### Confirmed ${op.channel} release · attempt ${GITHUB_RUN_ATTEMPT}`,
    `[${op.source.slice(0, 8)}](${repo}/commit/${op.source}) · ${op.component || 'Client'} · S3 confirmed`,
]
if (op.github) lines.push(`[GitHub release ${op.github.tag}](${repo}/releases/tag/${encodeURIComponent(op.github.tag)})`)
if (op.github?.primaryRun)
    lines.push(`macOS synced with [Windows and Linux](${repo}/actions/runs/${op.github.primaryRun}) · release ID ${op.github.existingId}`)
if (op.states[op.channel]?.after.macosSync && op.targets.length)
    lines.push('macOS will use this release independently after a runner becomes available.')
if (op.targets.length) {
    lines.push('', '| Platform | Desktop | Host | Bootstrapper | Desktop API |', '|---|---|---|---|---|')
    for (const dist of op.targets) {
        const hybrid = dist.startsWith('darwin-') ? 'hybrid-' : ''
        const manifest = read(`s3/desktop-update-${hybrid}${dist}.json`)
        const { host, bootstrapper } = manifest.targets[dist]
        lines.push(`| ${dist} | ${manifest.desktopVersion} | ${host.version} | ${bootstrapper?.version ?? '—'} | ${manifest.desktopApi} |`)
    }
}
if (op.renderer) {
    lines.push('', `Renderer ${op.renderer.channel}/${BUILD_NUMBER} verified on pulsesync.dev and static.pulsesync.dev.`)
}
lines.push('', `Operation SHA-256 · ${OPERATION_DIGEST}`)
appendFileSync(GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
