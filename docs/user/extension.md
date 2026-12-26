# Browser extension

The Kipi extension for Chrome fills portal forms your agent asked for, from your record and your secrets vault, only on the site each secret is saved for. Nothing is ever submitted for you.

> Note: Form fill needs a connection set to **Edit** with access to your whole record. Set it in **Account** ([Levels](./connect-an-agent.md#levels)).

## Set up the extension

1. Build the extension and load it in Chrome 116 or later. It isn't in the Chrome Web Store yet.
   ```sh
   # in a checkout set up as in Install Kipi
   cd apps/extension && vp build
   ```
   Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and pick the extension's `dist` folder.
2. In the extension's options, enter your Kipi address and choose **Connect**. Chrome asks you to let the extension reach that one site.
3. Keep a Kipi tab open and signed in. The extension uses your session there.

## Save a password or ID number

Press **Add → A password or ID**, or open **Settings → Passwords and IDs**, and say what it is:

- **Passport** or **National ID**: the number, the country that issued it, and when it expires. The number goes in the vault. The country and the date become a note, so Kipi can remind you.
- **Website login**: the site and the password.
- **Something else**: what it is, what to keep, and the site it's for, if there is one.

**When it fills in a form** is **Ask for my passkey each time** unless you change it.

| When                                  | What happens                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| **Ask for my passkey each time**      | The default. Each fill waits for your passkey.                                   |
| **Fill on its domain without asking** | Fills when you press **Fill**. Allowing this on a new domain needs your passkey. |
| **Never fill**                        | Never fills, and no agent can read it.                                           |

The page never shows a value. **Forget** removes a secret from the vault.

## Fill a form

1. Ask your agent to fill the form. It names each field by label, with a value or a secret's name. It never receives a secret's value.
2. Open the portal page and click the Kipi extension. It lists what your agent asked to fill, with secrets shown by name only.
3. Press **Fill**, or **Dismiss** to drop the request. For a secret set to ask, approve with your passkey in the window that opens.

- A request lasts **15 minutes** and fills once.
- It fills text, dates, dropdowns, radio buttons and checkboxes. A field it couldn't fill is named, so you can do that one yourself.
- A date whose day and month could be swapped (02/11/2026) stays out of a date picker. Ask your agent to send it as 2026-11-02.
- Secrets go only to their saved domain or its subdomains, over https. A lookalike domain is refused and flagged as likely phishing.
- Your passport or ID number fills on any site when you leave its **Address** empty, which is how it is saved from a photo. Start its name with `passport.`, `nid.`, `id.`, `visa.` or `license.` so Kipi knows it is one. Your passkey approves each site by name.
- If the page changes after you press **Fill**, nothing is filled. Open the extension on the page again and press **Fill**.
- A label shared by two forms fills only the form with the most named fields, and nothing on a tie.
- You submit the form yourself.

## Troubleshooting

- **"Open Kipi in a tab and sign in"**: The extension needs a signed-in Kipi tab. Open one and try again.
- **"Nothing to fill on this page"**: No request is waiting for this page, or it expired. Ask your agent again.
- **"Set your Kipi address"**: Enter it in the extension's options.
- **Chrome didn't grant access**: Choose **Connect** in the options again and allow the site.
