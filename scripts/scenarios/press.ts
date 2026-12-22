import type { Locator, Page } from "playwright";

/** Clicks a button on a page the Worker renders, and answers the `confirm()` it opens. Those pages bind their buttons
 * in a script after the markup, so a click before the page has loaded does nothing and opens no dialog. */
export async function press(button: Locator, answer?: "accept" | "dismiss"): Promise<void> {
  const page = button.page();
  await button.waitFor();
  await page.waitForLoadState();
  if (answer === undefined) return button.click();
  await Promise.all([page.waitForEvent("dialog").then((dialog) => dialog[answer]()), button.click()]);
}

/** She comes back to the tab, and the overview checks what her agent did. It also checks on its own as the record
 * syncs, which takes "Check activity" off the page, so a click on that button could wait for one already gone. */
export const comeBack = (page: Page) => page.evaluate(`dispatchEvent(new Event("focus"))`);
