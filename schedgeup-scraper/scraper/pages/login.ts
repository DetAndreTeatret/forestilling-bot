import {Page} from "puppeteer"
import {gotoWithRetries} from "../browser.js"
import {EnvironmentVariable, needEnvVariable} from "../../common/config.js"

const LOGIN_URL = "https://www.schedgeup.com/login"
const LOGIN_TIMEOUT = 1000 * 30

// css selectors

const emailInput = "#session_email"
const passwordInput = "#session_password"
const loginBtn = "input[type=\"submit\"]"

/**
 * @internal
 */
export async function loginSchedgeUp(page: Page) {
    console.log("Starting SchedgeUp login process...")
    // Must not create new pages on errors, since that would start a new login
    await gotoWithRetries(page, LOGIN_URL, [2000], LOGIN_TIMEOUT)

    console.log("Entering login info...")
    await page.type(emailInput, needEnvVariable(EnvironmentVariable.SCHEDGEUP_EMAIL))
    await page.type(passwordInput, needEnvVariable(EnvironmentVariable.SCHEDGEUP_PASS))
    console.log("Submitting login info...")
    await page.click(loginBtn)
    console.log("Wait for navigation after login...")
    await page.waitForNavigation({timeout: LOGIN_TIMEOUT})
    if (page.url().includes("login")) {
        throw new Error("Login failed!! :(")
    }
    console.log("Login successful!")
    return page
}
