import { appendFileSync } from 'node:fs'

const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_SERVER_URL, GITHUB_STEP_SUMMARY, GH_TOKEN, RETRY_MACOS } = process.env
const { GITHUB_REF, GITHUB_REF_NAME, MACOS_PRIMARY_RUN } = process.env
if (!/^\d+:[12]$/u.test(RETRY_MACOS) || !/^[a-f0-9]{40}$/u.test(GITHUB_SHA)) throw new Error('Invalid macOS retry request')
if (
    MACOS_PRIMARY_RUN &&
    (!/^[1-9]\d*$/u.test(MACOS_PRIMARY_RUN) ||
        GITHUB_REF !== `refs/tags/${GITHUB_REF_NAME}` ||
        !/^v?\d+\.\d+\.\d+(?:-beta(?:\.[\w-]+)*)?(?:\+[\w.-]+)?$/u.test(GITHUB_REF_NAME))
)
    throw new Error('Invalid beta macOS retry request')
const [runId, attempt] = RETRY_MACOS.split(':')
const runUrl = `actions/runs/${runId}`
const inspect = process.argv.includes('--inspect')
const title = MACOS_PRIMARY_RUN ? `Sync beta macOS ${GITHUB_REF_NAME} for run ${MACOS_PRIMARY_RUN}` : 'Sync dev macOS'

async function api(path, method = 'GET') {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
        method,
        headers: GH_TOKEN ? { Authorization: `Bearer ${GH_TOKEN}` } : {},
        signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error(`GitHub ${method} ${path} returned ${response.status}`)
    if (method === 'GET') return response.json()
}

async function retry() {
    const run = await api(inspect ? `${runUrl}/attempts/${attempt}` : runUrl)
    if (
        String(run.id) !== runId ||
        run.path !== '.github/workflows/build-manual.yml' ||
        run.event !== 'workflow_dispatch' ||
        run.actor?.login !== 'github-actions[bot]' ||
        (MACOS_PRIMARY_RUN ? run.head_branch !== null && run.head_branch !== GITHUB_REF_NAME : run.head_branch !== 'dev') ||
        run.head_sha !== GITHUB_SHA ||
        run.display_title !== `${title} · ${GITHUB_SHA} · macos-26` ||
        run.status !== 'completed' ||
        run.conclusion !== 'failure' ||
        run.run_attempt !== Number(attempt)
    )
        return 'Skipped. The original sync is no longer eligible.'

    const { jobs } = await api(`${runUrl}/attempts/${attempt}/jobs?per_page=100`)
    const failed = jobs.filter(job => !['success', 'skipped'].includes(job.conclusion))
    const [job] = failed
    if (
        failed.length !== 1 ||
        job.name !== 'build (macos-26)' ||
        job.conclusion !== 'cancelled' ||
        job.runner_id !== 0 ||
        job.runner_name ||
        job.steps?.length !== 0
    )
        return 'Skipped. The job started or another job failed.'

    const annotations = await api(`check-runs/${job.id}/annotations`)
    const failures = annotations.filter(entry => entry.annotation_level === 'failure')
    if (failures.length !== 1 || !failures[0].message.includes('The job was not acquired by Runner of type hosted even after multiple attempts')) {
        return 'Skipped. GitHub did not report an unassigned hosted runner.'
    }
    if (inspect) return `Capacity failure confirmed for job ${job.id}. Read-only inspection, no rerun.`
    if (MACOS_PRIMARY_RUN) {
        const tag = await api(`commits/refs/tags/${encodeURIComponent(GITHUB_REF_NAME)}`)
        if (tag.sha !== GITHUB_SHA) return 'Skipped. The release tag moved.'
        if ((await api('releases/latest')).tag_name !== GITHUB_REF_NAME) return 'Skipped. A newer release superseded this build.'
    } else if ((await api('git/ref/heads/dev')).object.sha !== GITHUB_SHA) return 'Skipped. A newer dev push superseded this build.'

    // Rerun the registration job so the next attempt also has a check.
    // Only the macOS build and its publication depend on registration.
    const registration = jobs.find(entry => entry.name === 'Register macOS capacity check' && entry.conclusion === 'success')
    if (!registration) throw new Error('Missing macOS capacity check registration')
    await api(`actions/jobs/${registration.id}/rerun`, 'POST')
    return `GitHub could not allocate a macOS runner. Requested macOS attempt ${Number(attempt) + 1} of 3.`
}

const result = await retry()
console.log(result)
if (!inspect)
    appendFileSync(GITHUB_STEP_SUMMARY, `### [macOS sync](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/${runUrl}) · attempt ${attempt}\n\n${result}\n`)
