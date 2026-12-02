import {createTables} from "./database/sqlite.js"
import {EnvironmentVariable, isDebugEnabled, needEnvVariable, setupConfig} from "./util/config.js"
import {setupScraper} from "schedgeup-scraper"
import {setupMailServices} from "./google/mail.js"
import {discordClient, startDiscordClient} from "./discord/client.js"
import {startDaemon} from "./discord/daemon.js"
import {update} from "./discord/commands/update.js"
import {ConsoleLogger} from "./util/logging.js"
import {setupMessageQueue, shutdownMessageQueue} from "./queue/messageQueue.js"
import {markStarted, setEdition} from "./util/state.js"
import {registerNagJobs} from "./announcement/nagJobs.js"
import {setupGoogleServices} from "./google/clients.js"

start().then(() => {
    if (isDebugEnabled()) {
        console.log("[Debug] Startup finished, use /update in Discord to start update/delete daemon")
    } else {
        console.log("Startup finished, starting first update...")
        discordClient.guilds.fetch(needEnvVariable(EnvironmentVariable.GUILD_ID))
            .then(guild => {
                update(guild, new ConsoleLogger("[FirstUpdate]"))
                    .then(() => console.log("Finished first update and startup of update/delete daemon"))
                    .catch(async error => {
                        // Start the daemon anyway, so a failed first update (e.g. SchedgeUp is down) is tried again later
                        console.error(error)
                        await startDaemon()
                    })
            })
    }
})

async function start() {
    const edition = await findEdition()
    setEdition(edition)
    console.log("Starting forestilling-bot...")
    console.log("Edition: " + edition)

    setupConfig()
    await createTables()
    await startDiscordClient() // Populates discord client global
    await setupScraper()
    setupGoogleServices() // Populates google clients and auth, needs to be before mail setup
    await setupMailServices()
    registerNagJobs()
    // Starts processing jobs right away, so all handlers and everything they use must be set up before this
    setupMessageQueue()

    markStarted()
}

async function stop(code: number, signal?: string) {
    if (signal) console.warn("Received signal " + signal)
    console.log("Stopping forestilling-bot...")
    await shutdownMessageQueue()
    process.exit(code)
}

// An attempt to log unhandled rejections and errors more effectively
process.on("unhandledRejection", async error => {
    console.error("Unhandled promise rejection!")
    console.dir(error, {depth: 30})
    stop(110)
})

process.on("uncaughtException", async error => {
    console.error("Uncaught exception!")
    console.dir(error, {depth: 30})
    stop(111)
})

// Handle termination as gracefully as possible
process.on("SIGINT", ()  => stop(0, "SIGINT"))
process.on("SIGTERM", () => stop(0, "SIGTERM"))

/**
 * Execute git command to find the latest commit hash and message
 */
async function findEdition(): Promise<string> {
    const exec = (await import("child_process")).exec
    return await new Promise((resolve, reject) => {
        exec("git log -1 --oneline", function (error, stdout, stderr) {
            if (error) {
                reject(stderr)
            } else resolve(stdout)
        })
    }) as string
}
