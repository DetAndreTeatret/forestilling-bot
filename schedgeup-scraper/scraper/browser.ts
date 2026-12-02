import puppeteer, {Browser, Page} from "puppeteer"
import {loginSchedgeUp} from "./pages/login.js"
import {Mutex} from "async-mutex"

let schedgeUpPage: Page | undefined
let browser: Browser

/**
 * @internal
 */
export async function startBrowser() {
    console.log("Starting puppeteer browser...")
    // The old browser might already be dead, that should not stop us from starting a new one
    if (browser) await browser.close().catch(e => console.warn("Could not close old browser: " + e))
    browser = await puppeteer.launch({
        headless: true,
    })

}

/**
 * Creates a new logged in page, replacing the current one. If this fails there is no current page,
 * and the next scrape will try to create a new one.
 * @internal
 */
export async function createPage() {
    // Not awaited, closing a broken page might take a while
    schedgeUpPage?.close().catch(() => {})
    schedgeUpPage = undefined

    const page = await browser.newPage()
    try {
        await setupPage(page)
        await loginSchedgeUp(page)
    } catch (e) {
        page.close().catch(() => {})
        throw e
    }

    schedgeUpPage = page
    return page
}

async function setupPage(page: Page) {
    // Stop images/css/fonts from loading
    await page.setRequestInterception(true)
    page.on("request", (req) => {
        if (
            req.resourceType() === "image" ||
            req.resourceType() === "font" ||
            req.resourceType() === "stylesheet"
        ) {
            req.abort()
        } else {
            req.continue()
        }
    })

    // Forward relevant console info from browser console to node console
    page.on("console", message => {
        if (message.type() === "info" || message.type() === "dir") {
            console.info("[Puppeteer INFO]" + message.text())
        }
    })

    page.on("error", error => {
        console.warn("[Puppeteer] Page crashed: " + error)
    })

    // Minimize display size
    await page.setViewport({
        width: 640,
        height: 480,
    })

    page.setDefaultNavigationTimeout(1000 * 60)
}

const mutex = new Mutex()

/**
 * The returned page should not be stored locally, since the page object might change during navigation retries
 * @internal
 */
export function currentPage() {
    if (!schedgeUpPage) throw new Error("SchedgeUp page is not initialized...")
    return schedgeUpPage
}

/**
 * Runs the given scrape alone on the shared page, the lock is always released afterwards, also on errors.
 * @internal
 */
export async function withSchedgeUpPage<T>(scrape: () => Promise<T>): Promise<T> {
    return await mutex.runExclusive(async () => {
        if (!schedgeUpPage) await recoverPage()
        return await scrape()
    })
}

/**
 * Create a new page, also restarts the browser if that is not enough
 */
async function recoverPage() {
    try {
        await createPage()
    } catch (e) {
        console.warn("Could not create a new page, browser is re-initialized!\n" + e)
        await startBrowser()
        await createPage()
    }
}

/**
 * Try to load the url, with a wait in ms before each retry.
 * @internal
 */
export async function gotoWithRetries(page: Page, url: string, retryDelays: number[], timeout?: number) {
    for (let i = 0; ; i++) {
        console.log("Navigating to " + url + "...")
        try {
            await page.goto(url, {waitUntil: "networkidle2", timeout: timeout})
            return
        } catch (e) {
            if (i >= retryDelays.length) throw e
            console.log("Page navigation error! Retry " + (i + 1) + "...")
            await new Promise(resolve => setTimeout(resolve, retryDelays[i]))
        }
    }
}

/**
 * Navigate to the url, replaces the current page (and then the browser) if it does not load.
 * @internal
 */
export async function navigateToUrl(page: Page, url: string) {
    try {
        await gotoWithRetries(page, url, [0, 2000, 5000])
        return
    } catch (e) {
        console.warn("Seems like this page does not work anymore, page is re-initialized!\n" + e)
    }

    try {
        await gotoWithRetries(await createPage(), url, [])
        return
    } catch (e) {
        console.warn("Ok? Last effort, browser & page is re-initialized!\n" + e)
    }

    try {
        await startBrowser()
        await gotoWithRetries(await createPage(), url, [])
    } catch (e) {
        // Forget the page, so the next scrape starts with a new one
        schedgeUpPage?.close().catch(() => {})
        schedgeUpPage = undefined
        throw new Error("Error with navigating to new page persists after multiple retries... \n", {cause: e})
    }
}
