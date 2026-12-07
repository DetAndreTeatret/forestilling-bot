import {ConsoleLogger} from "../util/logging.js"
import {discordClient} from "../discord/client.js"
import {DatabaseUser, fetchUser} from "../database/user.js"
import {sendNagMail} from "../google/mail.js"
import {Snowflake} from "discord.js"
import {needNaggingData} from "../database/announcement.js"
import {isAnnouncementMessageDeleted, naggingRules, stopAnnouncement} from "./announcement.js"
import {scrapeUsers} from "schedgeup-scraper"
import {addJob, quickPrettyMs, registerJobHandler, removeJobs} from "../queue/messageQueue.js"

// A job that starts a round of nagging, resulting in x amount of nag jobs being posted (and another of itself if necessary)
export interface NagInitiationJobData {
    // When is/was the deadline of the announcement, formatted as a readable string
    announcementDeadline: string
    // Related to which announcement (database entry id)
    announcement: number
    // Which number of nag is this
    step: number
}

// A job that does the actual nagging to a single user
interface NagJobData {
    // Which number of nag is this
    step: number
    // Related to which announcement (database entry id)
    announcement: number
    // The title of the announcement
    announcementTitle: string
    // When is/was the deadline of the announcement, formatted as a readable string
    announcementDeadline: string
    // Display name of the user who started the nagging in the first place...
    originalNagger: string
    // Who am I nagging
    userToNag: DatabaseUser | undefined
    // Snowflake as backup if no user??
    snowflakeBackup: Snowflake
    // Nag on discord?
    discord: boolean
    // Nag on mail?
    mail: boolean
    // Some needed context info for the nag
    announcementChannelID: Snowflake
    announcementMessageID: Snowflake
}

type NagJobDataTypes = NagInitiationJobData | NagJobData

const naggingLogger = new ConsoleLogger("[BullMQ]")

/**
 * Queue setup:
 *
 * Each step in the nagging is a nagging "initiation", the initiation job knows its step so it can fetch info about how the nag should be done
 * but does not do the actual nag per user. The initiation job results in posting of X amount of nag jobs based on who has answered yet and the
 * posting of another initiation job when the time comes for the next step.
 *
 * A nag job is just a task to send a message and/or a mail to a given user, the job does not need to know anything else than who to nag
 * and if a message and/or mail is to be sent.
 *
 * Step -2 is always a mail only nag, deployed as an initial reminder that an announcement has been created
 * Step -1 is always a Discord only nag, and is deployed at the time of the deadline, starting the automatic nagging process.
 * Step 0 and onwards are deployed automatically according to the nagging rules provided if people do not respond before the deadline
 */
export function registerNagJobs() {
    registerJobHandler<NagInitiationJobData>("initiateNagging", {
        process: initiateNagging,
        describe: (j, job) => {
            // job.delay returns the delay specified at job creation, so we have to calculate the expected delay from this point in time ourselves
            const scheduledExecute = job.delay - (Date.now() - job.timestamp)
            return `Next nag initiation for announcement with id ${j.announcement} at step ${j.step} should be started in ${quickPrettyMs(scheduledExecute)}`
        }
    })
    registerJobHandler<NagJobData>("nag", {
        process: nag,
        describe: j => `${j.originalNagger} is about to nag ${j.userToNag?.discordSnowflake ?? j.snowflakeBackup} on mail(${j.mail})/Discord(${j.discord}) in channel: ${j.announcementChannelID} -> message: ${j.announcementMessageID}`
    })
}

async function initiateNagging(data: NagInitiationJobData) {
    const announcementData = await needNaggingData(data.announcement)

    const member = await discordClient.guild.members.fetch(announcementData.originalNagger)

    // If no-one is left to nag just stop the announcement and exit
    if (announcementData.nagWho.length <= 0) {
        await stopAnnouncement(data.announcement, false, "Alle som skal svare har svart!", naggingLogger)
        return
    }

    // No one can respond if the message is gone, so there is no point in nagging
    if (await isAnnouncementMessageDeleted(announcementData.announcementChannelID, announcementData.announcementMessageID)) {
        await stopAnnouncement(data.announcement, false, "Den orginale meldingen er slettet eller forsvunnet på en annen måte", naggingLogger)
        return
    }

    // The first two nags are always pre-determined
    if (data.step === -2) {
        announcementData.nagWho.forEach(snowflake => {
            fetchUser(undefined, snowflake).then(who => {
                addNagJob("nag", {
                    step: data.step,
                    announcement: data.announcement,
                    announcementTitle: announcementData.title,
                    announcementDeadline: data.announcementDeadline,
                    originalNagger: member.nickname ?? member.displayName,
                    userToNag: who,
                    snowflakeBackup: snowflake,
                    discord: false,
                    mail: true,
                    announcementChannelID: announcementData.announcementChannelID,
                    announcementMessageID: announcementData.announcementMessageID
                })
            })
        })
        return
    }
    if (data.step === -1) {
        announcementData.nagWho.forEach(snowflake => {
            fetchUser(undefined, snowflake).then(who => {
                addNagJob("nag", {
                    step: data.step,
                    announcement: data.announcement,
                    announcementTitle: announcementData.title,
                    announcementDeadline: data.announcementDeadline,
                    originalNagger: member.nickname ?? member.displayName,
                    userToNag: who,
                    snowflakeBackup: snowflake,
                    discord: true,
                    mail: false,
                    announcementChannelID: announcementData.announcementChannelID,
                    announcementMessageID: announcementData.announcementMessageID
                })
            })
        })
        addNagJob("initiateNagging", {
            announcementDeadline: data.announcementDeadline,
            announcement: data.announcement,
            step: 0
        }, new Date(Date.now() + naggingRules.Quick[0].hours * 60 * 60 * 1000))
        return
    }

    const nagAction = naggingRules.Quick[Math.min(data.step, naggingRules.Quick.length - 1)]
    announcementData.nagWho.forEach(snowflake => {
        fetchUser(undefined, snowflake).then(who => {
            addNagJob("nag", {
                step: data.step,
                announcement: data.announcement,
                announcementTitle: announcementData.title,
                announcementDeadline: data.announcementDeadline,
                originalNagger: member.nickname ?? member.displayName,
                userToNag: who,
                snowflakeBackup: snowflake,
                discord: nagAction.discord,
                mail: nagAction.mail,
                announcementChannelID: announcementData.announcementChannelID,
                announcementMessageID: announcementData.announcementMessageID
            })
        })
    })

    addNagJob("initiateNagging", {
        announcementDeadline: data.announcementDeadline,
        announcement: data.announcement,
        step: data.step + 1
    }, new Date(Date.now() + naggingRules.Quick[Math.min(data.step + 1, naggingRules.Quick.length - 1)].hours * 60 * 60 * 1000))
}

async function nag(data: NagJobData) {
    const naggerName = data.originalNagger

    const messageLink = `https://discord.com/channels/${discordClient.guild.id}/${data.announcementChannelID}/${data.announcementMessageID}`

    // If we can't send a mail for some reason we send a discord message, as long as this nag does not already send a Discord message
    if (data.mail) {
        if (!data.userToNag) {
            naggingLogger.logLine(">>> Cant send mail for context " + JSON.stringify(data) + "\nTrying to send Discord message instead")
            data.discord = true
        } else {
            const recipient =  (await scrapeUsers([data.userToNag._schedgeUpId]))[0]
            if (!recipient) throw new Error("Uh oh, cant find SchedgeUp user?!")
            if (recipient.emailAddress) {
                await sendNagMail(recipient.emailAddress, messageLink, naggerName, getNaggingMessageContent(data.step, "Mail", naggerName, data.announcementTitle, data.announcementDeadline, messageLink))
                await naggingLogger.logLine(">>> Sent Mail nag to " + data.userToNag.discordSnowflake + "//" + recipient.emailAddress)
            } else {
                naggingLogger.logLine(">>> " + data.userToNag.userId + " does not have a linked e-mail, defaulting to Discord")
                data.discord = true
            }
        }
    }

    if (data.discord) {
        const snowflake = data.userToNag?.discordSnowflake ?? data.snowflakeBackup
        await discordClient.users.send(snowflake, getNaggingMessageContent(data.step, "Discord", naggerName, data.announcementTitle, data.announcementDeadline, messageLink))

        await naggingLogger.logLine(">>> Sent Discord nag to " + snowflake)
    }
}

function getNaggingMessageContent(step: number, medium: "Discord" | "Mail", naggerName: string, announcementTitle: string, deadline: string, messageLink: string) {
    let answer
    if (step === -2) {
        // This is a message sent 24h or closer to the announcement post to remind people that they need to respond
        answer = "Hei!\n\n" + naggerName + " har lagt ut en kunngjøring " + (medium === "Mail" ? "på Discord" : "her på Discord") + "med tittel " + announcementTitle + " som de har spurt om svar fra deg på.\n" +
            "De har satt fristen til " + deadline + ", lykke til!"
    } else if (step === -1) {
        answer = "Heisann!\n\nKunngjøringen til " + naggerName + " med tittel " + announcementTitle + " har nå nådd fristen sin før masing begynner, og den savner fortsatt et svar fra deg.\n" +
            "Du kommer til å fortsette å få påminnelser helt til du har svart eller til " + naggerName + " avslutter masingen manuelt..."
    } else {
        answer = "Heisann på deisann!\n\nKunngjøringen til " + naggerName + " med tittel " + announcementTitle + " hadde svarfrist " + deadline + ", og savner fortsatt svar fra deg!\n" +
            "Du kommer til å fortsette å få påminnelser helt til du har svart eller til " + naggerName + " avslutter masingen manuelt..."
    }

    if (medium === "Mail") {
        answer += "\n\nSvar til denne epostadressen leses ikke, hvis du har spørsmål bør du kontakte " + naggerName + " direkte :)\n\n*************\n\n\nMvh\nDet Andre Teatrets store robothjerne\n\nDET ANDRE TEATRET\n- nesten som et ordentlig teater, bare litt morsommere -\n\nwww.detandreteatret.no\nfacebook.com/detandreteatret\n\n\"Det er viktig å kle av seg på scenen iblant\"\n- Mats Eldøen\n\n"
    }

    if (medium === "Discord") {
        answer += "\n\nDu kan trykke her for å se kunngjøringen: " + messageLink
    }

    if (!answer) throw new Error("Could not generate nagging message content for step " + step + " and medium " + medium)

    return answer
}

export function deleteNagJobs(announcementId: number) {
    removeJobs(job => (job.data as NagJobDataTypes).announcement === announcementId).catch(console.error)
}

/**
 * Add a job to the queue, if a deadline is provided the job will be delayed until the given date.
 * No jobs will be run between 2000 and 0800, if any deadline lands in this time range it is postponed until 0800.
 */
export function addNagJob(name: "initiateNagging", data: NagInitiationJobData, deadline?: Date): void
export function addNagJob(name: "nag", data: NagJobData, deadline?: Date): void
export function addNagJob(name: "initiateNagging" | "nag", data: NagJobDataTypes, deadline?: Date) {
    let delay
    if (deadline) {
        const deadlineClone = new Date(deadline)
        // No nags between 2000 and 0800
        if (deadlineClone.getHours() >= 19 || deadlineClone.getHours() <= 7) {
            // If 2000-2400 bump the day
            if (deadlineClone.getHours() >= 19) {
                deadlineClone.setDate(deadlineClone.getDate() + 1)
            }
            deadlineClone.setHours(8)
            deadlineClone.setMinutes(0)
            deadlineClone.setSeconds(0)
        }
        delay = Number(deadlineClone) - Number(new Date())
    }

    addJob(name, data, delay)
}
