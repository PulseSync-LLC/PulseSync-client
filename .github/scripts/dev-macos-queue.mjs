import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const queueLimit = 5 * 60 * 1000
const pollInterval = 10 * 1000
const macJobName = 'Build optional dev macOS'

async function findMacJob(requireRunner = false) {
    const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GH_TOKEN } = process.env
    const endpoint = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`
    for (let attempt = 1; ; attempt++) {
        try {
            const response = await fetch(endpoint, {
                headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${GH_TOKEN}` },
                signal: AbortSignal.timeout(10_000),
            })
            if (!response.ok) throw new Error(`Actions jobs API returned HTTP ${response.status}`)
            const { jobs } = await response.json()
            const job = jobs.find(job => job.name === macJobName)
            if (requireRunner && !Number.isFinite(runnerStartedAt(job)))
                throw new Error('macOS runner start is not available in the Actions jobs API')
            return job
        } catch (error) {
            if (attempt === 3) throw error
            await sleep(2000)
        }
    }
}

function runnerStartedAt(job) {
    return job?.runner_id && ['in_progress', 'completed'].includes(job.status) ? Date.parse(job.started_at) : NaN
}

function queueDeadline(job, fallback) {
    const created = Date.parse(job?.created_at)
    return (Number.isFinite(created) ? created : fallback) + queueLimit
}

async function selectPlatforms() {
    const watchStarted = Date.now()
    let lastStatusCheck = watchStarted
    let deadline = watchStarted + queueLimit
    let macStarted = false
    while (true) {
        const job = await findMacJob().catch(error => {
            const retryUntil = macStarted ? lastStatusCheck + queueLimit : deadline
            if (Date.now() >= retryUntil) throw error
            return undefined
        })
        if (job) {
            lastStatusCheck = Date.now()
            deadline = queueDeadline(job, watchStarted)
        }
        const startedAt = runnerStartedAt(job)
        if (Number.isFinite(startedAt)) {
            if (startedAt >= deadline) return skip('macOS runner was assigned after the five-minute queue limit')
            macStarted = true
        }
        if (job?.status === 'completed') {
            const staged = job.steps?.some(step => step.name === 'Stage release output' && step.conclusion === 'success')
            if (macStarted && job.conclusion === 'success' && staged) return 'all'
            return skip(`macOS did not stage a successful build (${job.conclusion})`)
        }
        if (!macStarted && Date.now() >= deadline) return skip('macOS runner was not assigned within five minutes')
        if (macStarted && !job && Date.now() >= lastStatusCheck + queueLimit) return skip('macOS job status is no longer available')
        await sleep(pollInterval)
    }
}

function skip(reason) {
    console.warn(`::warning::${reason}. Publishing the dev update for Windows and Linux only.`)
    return 'windows+linux'
}

if (process.argv[2] === 'check') {
    const job = await findMacJob(true)
    const startedAt = runnerStartedAt(job)
    if (startedAt >= queueDeadline(job, startedAt)) {
        throw new Error('Skipping optional macOS build: runner was assigned after the five-minute queue limit')
    }
} else if (process.argv[2] === 'select') {
    const platforms = await selectPlatforms().catch(error => skip(`Unable to read macOS job status: ${error.message}`))
    appendFileSync(process.env.GITHUB_OUTPUT, `build_os=${platforms}\n`)
}
