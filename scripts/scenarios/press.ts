import type { Locator } from "playwright";

/** Clicks a button on a page the Worker renders, and answers the `confirm()` it opens. Those pages bind their buttons
 * in a script after the markup, so a click before the page has loaded does nothing and opens no dialog. */
export async function press(button: Locator, answer?: "accept" | "dismiss"): Promise<void> {
  const page = button.page();
  await button.waitFor();
  await page.waitForLoadState();
  if (answer === undefined) return button.click();
  await Promise.all([page.waitForEvent("dialog").then((dialog) => dialog[answer]()), button.click()]);
}
