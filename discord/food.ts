import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    EmbedBuilder,
    Message,
    Snowflake
} from "discord.js"
import {renderDateYYYYMMDD} from "../util/date.js"
import {replyFoodMail} from "../google/mail.js"
import {fetchFoodOrderByUser, FoodOrder, NO_CONVERSATION_YET} from "../database/food.js"
import {DiscordMessageReplyLogger} from "../util/logging.js"
import {discordClient, postDebug, postUrgentDebug} from "./client.js"
import {shortenText} from "../util/util.js"

let messageCache: string | undefined = undefined
let sendingMessage = false

export async function receiveFoodOrderResponse(body: string, orderer: Snowflake) {
    const user = await discordClient.users.fetch(orderer)

    const embedBuilder = new EmbedBuilder()
    embedBuilder.setTitle("Du har mottatt svar på matbestilling!! :sunglasses:")
    // In the description since it has room for 4096 characters, a field only has room for 1024
    embedBuilder.setDescription("**Her er meldingen**\n" + shortenText(body, 4000))
    embedBuilder.setColor("Random")
    embedBuilder.setFooter({text: "Hvis du vil svare på meldingen, skriv svaret i denne chatten og send. Du vil bli spurt om bekreftelse før meldingen blir sendt"})

    try {
        await user.send({embeds: [embedBuilder]})
    } catch (error) {
        // The orderer might have blocked direct messages, so someone else has to pass the message on
        console.error(error)
        await postUrgentDebug("Klarte ikke å sende svar fra resturanten til <@" + orderer + ">!\n\n\"" + body + "\"")
        return
    }

    // The orderer has the message, so this should not make us handle the mail again
    await postDebug("Mail mottatt fra resturant!\n\n\"" + body + "\"").catch(console.error)
}

export async function handleFoodConversation(message: Message, foodOrder: FoodOrder) {
    if (foodOrder.mailConvoSubject === NO_CONVERSATION_YET && messageCache === undefined) {
        await message.reply(":warning: Resturangen har ikke svart på bestillingen enda :warning:" +
            "\n Er du sikker på at du skal sende en ny melding med en gang?")
    }

    await confirmMessage(message)
}

export async function handleFoodMessageButtons(interaction: ButtonInteraction) {
    const foodOrder = await fetchFoodOrderByUser(interaction.user.id)
    if (!foodOrder) {
        await interaction.reply({content: "Du har ikke bestilt mat i dag :thinking:, prøvde du å bekrefte en gammel melding kanskje?"})
        return
    }

    const idTokens = interaction.customId.split("-")

    if (idTokens[1] === "confirm") {
        if (messageCache !== undefined) {
            // Cleared before sending, so the same message can't be sent twice
            const message = messageCache
            messageCache = undefined
            sendingMessage = true
            const logger = new DiscordMessageReplyLogger(interaction)

            // Edge case:
            // If this message is sent before the restaurant replies we don't have any references yet to retain the original mail thread (TODO)
            // Therefore we manually inject a fitting subject here to signal that this mail belongs to the original mail.
            const subject = foodOrder.mailConvoSubject === NO_CONVERSATION_YET ? "Ekstra angående matbestilling fra Det Andre Teatret " + renderDateYYYYMMDD(new Date()) : foodOrder.mailConvoSubject

            try {
                await logger.logLine("Sender svar til resturanten...")
                await replyFoodMail(message, foodOrder.mailConvoIDs, subject)
            } catch (error) {
                console.error(error)
                // Let the user try again, unless they have written a new message in the meantime
                messageCache ??= message
                await logger.logWarning("Det skjedde en feil når meldingen skulle bli sendt...\nMeldingen kommer ikke fram til resturanten, prøv igjen senere eller ring resturanten direkte")
                return
            } finally {
                sendingMessage = false
            }

            // The mail is sent, so errors from here on should not tell the user to try again
            try {
                await logger.logLine("Meldingen din ble sendt! Hvis resturanten svarer igjen får du melding i denne kanalen.")
                await disableButtons(interaction, "Melding sendt")
                await postDebug("Matbestiller sendte svar til resturanten:\n\n" + message)
            } catch (error) {
                console.error(error)
            }
        } else if (sendingMessage) {
            await interaction.reply("Meldingen blir allerede sendt, vent litt :hourglass:")
        } else {
            await interaction.reply("Du har ikke skrevet en melding å sende enda :thinking:, prøvde du kanskje å bekrefte en gammel melding?")
            return
        }
    } else if (idTokens[1] === "cancel") {
        if (messageCache === undefined) {
            await interaction.reply("Ingen melding å avbryte :thinking:, prøvde du kanskje å avbryte en gammel melding?")
            return
        }
        messageCache = undefined
        await disableButtons(interaction, "Melding avbrutt!")
        await interaction.reply("Avbrutt! Hvis du vil sende en ny melding kan den skrives nå :pen_ballpoint:")
    } else {
        throw new Error("received invalid button id in food dm conversation")
    }

}

async function disableButtons(interaction: ButtonInteraction, message: string) {
    const usedBuilder = new ActionRowBuilder<ButtonBuilder>()
    usedBuilder.addComponents(
        new ButtonBuilder().setCustomId("dummy1").setStyle(ButtonStyle.Secondary).setLabel(message).setDisabled(true),
        new ButtonBuilder().setCustomId("dummy2").setStyle(ButtonStyle.Secondary).setLabel(message).setDisabled(true))

    await interaction.message.edit({components: [usedBuilder]})
}

async function confirmMessage(message: Message) {
    messageCache = message.content

    const embedBuilder = new EmbedBuilder()
    embedBuilder.setTitle("Bekreft sending av melding")
    embedBuilder.setColor("Orange")
    // In the description since it has room for 4096 characters, a field only has room for 1024
    embedBuilder.setDescription("**Ønsker du å sende følgende melding til resturanten?**\n\"" + message.content + "\"")

    const buttons = new ActionRowBuilder<ButtonBuilder>()
    const confirmButton = new ButtonBuilder().setLabel("Bekreft").setStyle(ButtonStyle.Success).setCustomId("foodOrder-confirm")
    const cancelButton = new ButtonBuilder().setLabel("Avbryt").setStyle(ButtonStyle.Danger).setCustomId("foodOrder-cancel")
    buttons.addComponents(confirmButton, cancelButton)

    await message.reply({embeds: [embedBuilder], components: [buttons]})
}
