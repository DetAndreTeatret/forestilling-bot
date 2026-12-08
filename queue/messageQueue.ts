import {ConsoleLogger} from "../util/logging.js"
import {Redis} from "ioredis"
import {Job, JobsOptions, JobType, Queue, Worker} from "bullmq"
import {inspect} from "util"

export interface JobHandler<Data> {
    process(data: Data, job: Job<Data>): Promise<void>
    describe?(data: Data, job: Job<Data>): string
}

const connection = new Redis({maxRetriesPerRequest: null})
const queue = new Queue<unknown, void, string>("mainQueue", {connection})
let worker: Worker<unknown, void, string> | undefined
const handlers = new Map<string, JobHandler<unknown>>()
const messageQueueLogger = new ConsoleLogger("[BullMQ]")

queue.on("error", error => messageQueueLogger.logWarning("Queue error: " + error))

/**
 * Register a handler for jobs with the given name. Must be called before {@link setupMessageQueue}.
 */
export function registerJobHandler<Data>(name: string, handler: JobHandler<Data>) {
    if (handlers.has(name)) throw new Error("A job handler is already registered for job " + name)
    handlers.set(name, handler as JobHandler<Data>)
}

export function setupMessageQueue() {
    queue.getJobs().then(jobs => Promise.all(jobs.map(async job => {
        if (await job.isCompleted()) return
        messageQueueLogger.logLine(">>> " + await jobToString(job) + " <<<")
    }))).catch(error => messageQueueLogger.logWarning("Could not list jobs at startup: " + error))
    worker = new Worker("mainQueue", async (job) => {
        const handler = handlers.get(job.name)
        if (!handler) throw new Error("No handler registered for job " + job.name)
        await handler.process(job.data, job)
    }, {
        connection: connection,
        autorun: true, // TODO
        removeOnFail: {count: 1000},
        removeOnComplete: {count: 500}
    })
    worker.on("error", error => messageQueueLogger.logWarning("Worker error: " + error))
    messageQueueLogger.logLine("Done setting up message queue stuff")
    // queue.drain(true)
}

export async function shutdownMessageQueue() {
    await messageQueueLogger.logLine("Closing workers and queues")
    await worker?.close()
    await queue.close()
}

/**
 * Add a job to the queue, if a delay (in ms) is provided the job will be delayed accordingly.
 * Extra options can be given, e.g. a jobId (a job with an existing id is not added again) or retry attempts.
 */
export async function addJob<Data>(name: string, data: Data, delay?: number, options?: Pick<JobsOptions, "jobId" | "attempts" | "backoff">) {
    const job = await queue.add(name, data, {...options, delay: delay ?? 1})
    messageQueueLogger.logLine("Added new " + name + " job to be executed " + (delay ? "in " + quickPrettyMs(job.delay) : "ASAP"))
    return job
}

/**
 * Get all jobs with one of the given statuses, or every job if no status is given
 */
export async function getAllJobs(...statuses: JobType[]) {
    return queue.getJobs(statuses)
}

/**
 * Remove all jobs matching the predicate. Jobs that are currently running can't be removed, and are left to finish.
 */
export async function removeJobs(predicate: (job: Job<unknown>) => boolean) {
    const jobs = await queue.getJobs()
    await Promise.all(jobs.filter(predicate).map(job => job.remove().catch(error => messageQueueLogger.logWarning("Could not remove job " + job.id + ": " + error))))
}

export async function jobToString(job: Job<unknown>) {
    if (!job || !job.name) return inspect(job, {depth: 30})
    const state = await job.getState()
    const jobStateBlob = `State: ${state},${state === "failed" ? " Failed reason: " + job.failedReason : ""}, Data: ${JSON.stringify(job.data)}\n         >>>`
    const handler = handlers.get(job.name)
    if (handler?.describe) return jobStateBlob + handler.describe(job.data, job)
    return jobStateBlob + "Mysterious job! " + job.name + "/" + job.id
}

export function quickPrettyMs(ms: number) {
    if (ms === 0) return 0
    const sec = Math.floor(ms / 1000)
    if (sec === 0) return ms + "ms"
    const min = Math.floor(sec / 60)
    if (min === 0) return sec + "s"
    const hours = Math.floor(min / 60)
    if (hours === 0) return `${min}m ${sec % 60}s`
    const days = Math.floor(hours / 60)
    if (days === 0) return `${hours}h ${min % 60}m`
    return `${days}d ${hours % 60}h`
}
