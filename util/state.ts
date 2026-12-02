// Shared runtime state. Kept out of main.ts so that importing it does not start the bot.
export let EDITION: string
export let STARTING = true

export function setEdition(edition: string) {
    EDITION = edition
}

export function markStarted() {
    STARTING = false
}
