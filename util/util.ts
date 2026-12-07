import fs from "node:fs"
import appRootPath from "app-root-path"
import path from "node:path"

export function needNotNullOrUndefined<T>(object: T | null | undefined, errorContext: string) {
    if (object === null) {
        throw new Error("object needs to be not null and is in fact, null: " + errorContext)
    }

    if (object === undefined) {
        throw new Error("object needs to be not undefined and is in fact, undefined: " + errorContext)
    }

    return object
}

export const MAX_DISCORD_MESSAGE_LENGTH = 2000 // Discord enforced limit

/**
 * Cuts off the text if it is longer than maxLength, e.g. to fit the limits of Discord
 */
export function shortenText(text: string, maxLength: number) {
    const suffix = "... (forkortet)"
    return text.length <= maxLength ? text : text.slice(0, maxLength - suffix.length) + suffix
}

export function pickRandomFOHMessage() {
    const text = fs.readFileSync(path.join(appRootPath.toString(), "fohMessages.txt"), "utf8")
    const array = text.split(",\n")
    const randomIndex = Math.floor(Math.random() * array.length)
    return array[randomIndex]
}
