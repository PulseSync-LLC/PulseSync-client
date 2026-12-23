type UiReadyTask = () => void

let uiReady = false
let readyAt = 0
const pendingUiReadyTasks: UiReadyTask[] = []

export const isUiReady = (): boolean => uiReady
export const millisecondsSinceUiReady = (): number | null => (uiReady ? Math.round(performance.now() - readyAt) : null)

export const markUiNotReady = (): void => {
    uiReady = false
}

export const runWhenUiReady = (task: UiReadyTask): void => {
    if (uiReady) {
        task()
        return
    }

    pendingUiReadyTasks.push(task)
}

export const markUiReady = (): void => {
    readyAt = performance.now()
    if (uiReady) return

    uiReady = true
    const tasks = pendingUiReadyTasks.splice(0, pendingUiReadyTasks.length)
    for (const task of tasks) {
        try {
            task()
        } catch (error) {
            console.error('Failed to run pending UI-ready task:', error)
        }
    }
}
