# Connecting Telegram, Discord and WhatsApp

> **Draft.** The steps on Telegram, Discord, Meta and WAHA follow their own documentation (checked 2026-12-26).
> Everything PocketArr does itself (setting names, invite codes, commands) is the design and may change while it is built.

- [Part 1](#part-1-for-the-person-who-runs-pocketarr) is for the one person who runs PocketArr. It is done once.
- [Part 2](#part-2-for-everyone-else) is for family and friends. It takes about a minute.

You can connect one app, two, or all three.

| | Telegram | Discord | WhatsApp (QR code) | WhatsApp (official) |
|---|---|---|---|---|
| Difficulty | Easy | Easy | Medium | Hard |
| Cost | Free | Free | Free, but needs a spare number | 1,000 free replies a month, then paid |
| Buttons | Yes | Yes | No, people reply with a number | Yes |
| Public web address needed | No | No | No | Yes, with HTTPS |
| Risk | None known | None known | WhatsApp may ban the number | None known |

**Not sure? Start with Telegram.**

---

# Part 1: For the person who runs PocketArr

Tokens and keys go in the file named `.env` in the PocketArr folder. **Treat each one like a password:**
never post it in a chat, a screenshot or on GitHub.

## Telegram

1. In Telegram, search for **@BotFather** and open the chat. Check for the blue verified mark, because there are imitations.
2. Send `/newbot`.
3. Send a **name**. This is what people see, for example `Our Movies`.
4. Send a **username**. It must be unique and end in `bot`, for example `cohen_movies_bot`.
5. BotFather replies with a **token**. It looks like `4839574812:AAFD39kkdpWt3ywyRZergyOLMaJhac60qc`.
6. Put it in `.env`:

   ```
   TELEGRAM_BOT_TOKEN=your-token
   ```

7. Restart PocketArr, open your bot in Telegram and press **Start**. It should answer.

**To use it in a group:** open the group, choose **Add members** and pick your bot. Leave BotFather's *privacy mode* on:
the bot then sees commands meant for it, not the group's whole conversation.

**If the token leaks:** send `/revoke` to BotFather, pick the bot, and put the new token in `.env`.

## Discord

You need a Discord server where you have the **Manage Server** permission. Creating your own is free.

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and sign in.
2. Press **Create App**, enter a name such as `PocketArr`, and press **Create**.
3. On **General Information**, copy the **Application ID**.
4. Open **Bot** on the left. Under **Token**, press **Reset Token** and copy it.
   Discord shows it only once. If you lose it, press Reset Token again.
5. Leave the **Privileged Gateway Intents** on that page off. PocketArr doesn't read people's messages.
6. Open **Installation** on the left:
   - Under **Installation Contexts**, keep **Guild Install** on and turn **User Install** off.
   - Under **Install Link**, choose **Discord Provided Link**.
   - Under **Default Install Settings**, for Guild Install add the scopes `applications.commands` and `bot`.
   - In the **Permissions** menu that appears, add **Send Messages** and **Embed Links**.
   - Save the changes.
7. Copy the **Install Link**, open it in your browser, choose **Add to server**, pick your server and approve.
8. Put both values in `.env`:

   ```
   DISCORD_APP_ID=your-application-id
   DISCORD_BOT_TOKEN=your-token
   ```

9. Restart PocketArr. In your server, type `/`. PocketArr's commands should be in the list.

## WhatsApp, option A: QR code (suggested for home use)

This uses [WAHA](https://waha.devlike.pro), a free program that runs beside PocketArr and links to WhatsApp the way
WhatsApp Web does.

> **Read this first.** WAHA is not made or approved by WhatsApp, and WhatsApp can ban numbers that use such tools.
> **Use a spare number, never your own.** Keep it to people who know you and expect the messages.

**You need** a spare phone number that can receive an SMS or call, a phone with WhatsApp registered to that number,
and [Docker](https://docs.docker.com/get-docker/).

1. Open PowerShell in an empty folder for WAHA and create its passwords:

   ```powershell
   docker run --rm -v "${PWD}:/app/env" devlikeapro/waha init-waha /app/env
   ```

   It creates a `.env` file and shows a dashboard **username**, **password** and **API key**.

2. Start WAHA:

   ```powershell
   docker run -d --restart unless-stopped --env-file "${PWD}/.env" -v "${PWD}/sessions:/app/.sessions" -p 127.0.0.1:3000:3000 --name waha devlikeapro/waha
   ```

   `127.0.0.1` keeps it reachable from this computer only. Don't open this port to the internet:
   anyone who gets in can send messages as that number.

3. Open <http://localhost:3000/dashboard>, sign in with the username and password, then enter the API key.
4. Start the session named **default** and wait until it says `SCAN_QR`. Press the camera icon to see the QR code.
   If it says *Click to reload QR*, stop the session and start it again.
5. On the spare phone, open WhatsApp and find **Linked devices** (Android: three-dot menu; iPhone: Settings).
   Tap **Link a device** and scan the code.
6. The session changes to `WORKING`.
7. Put these in **PocketArr's** `.env`. The key is `WAHA_API_KEY` from WAHA's own `.env`:

   ```
   WHATSAPP_MODE=waha
   WAHA_URL=http://host.docker.internal:3000
   WAHA_API_KEY=your-waha-key
   ```

8. Restart PocketArr. From your own phone, send `help` to the spare number. It should answer.

Keep WhatsApp installed and signed in on the spare phone. If the bot goes quiet, look at the dashboard first:
if the session isn't `WORKING`, repeat steps 4 and 5.

## WhatsApp, option B: Meta's official service

This follows WhatsApp's rules and has real buttons, but takes more work. Pick it if a ban would be a real problem.

**You need** a Facebook account, a phone number for the bot, and a public **HTTPS** address that reaches PocketArr.

1. Register at [Meta for Developers](https://developers.facebook.com/async/registration/).
2. In the [App Dashboard](https://developers.facebook.com/apps), press **Create App**. Enter a name and email, choose
   **Connect with customers through WhatsApp**, then choose or create a business portfolio and finish.
3. Press **Start using the API**. On **API Setup**, connect or create a WhatsApp Business account.
4. Send yourself the test message from that page and reply to it. Add your own number under **From** when the test works.
   Copy the **Phone number ID**.
5. The token on that page expires quickly, so make a longer one. In
   [Business Settings](https://business.facebook.com/latest/settings), open **System users** and add one. Press
   **Assign assets** and give it full control of your app and WhatsApp account. Then press **Generate token** with the
   permissions `business_management`, `whatsapp_business_messaging` and `whatsapp_business_management`.
   A 60-day token stops working after 60 days, so set a reminder to replace it.
6. Put these in `.env`, making up a long random text for the last one:

   ```
   WHATSAPP_MODE=cloud
   WHATSAPP_PHONE_NUMBER_ID=your-phone-number-id
   WHATSAPP_ACCESS_TOKEN=your-token
   WHATSAPP_VERIFY_TOKEN=your-random-text
   ```

7. Restart PocketArr. In the app's WhatsApp **Configuration** page, set the webhook address to
   `https://your-address/webhooks/whatsapp`, enter the same random text as the verify token, and subscribe to **messages**.
8. Send `help` to the bot's number. It should answer.

**Costs:** each number gets 1,000 free replies a month. After that Meta charges per message, and stops delivering
if there is no payment method. A "ready to watch" alert sent more than 24 hours after the person last wrote
needs a message template approved by Meta, and is charged. See [Meta's prices](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).

## Inviting people

1. As the admin, send the bot `/invite Dana`. You get a code that works once.
2. Send Dana the code, the bot's link or number, and [Part 2](#part-2-for-everyone-else).

---

# Part 2: For everyone else

You need an **invite code** from the person who runs the server. It works once and is only for you.

## Telegram

1. Open the bot's link, or search Telegram for the bot's username.
2. Press **Start**.
3. Send your code.
4. Try it: `/movie Dune` or `/series Severance`.

## Discord

1. Join the Discord server you were invited to.
2. Type `/join`, enter your code and press Enter. Only you can see it.
3. Try it: `/movie Dune` or `/series Severance`.

To get alerts, allow direct messages from that server's members in its privacy settings.

## WhatsApp

1. Save the bot's number in your contacts, for example as *Movies*.
2. Send it your code.
3. Try it: `movie Dune` or `series Severance`. There's no slash.
4. If you get a numbered list, reply with the number you want.

## Choosing the quality

- The first time you add something, you're asked which quality you want.
- Choose **Make default** and you won't be asked again. Movies and shows each have their own default.
- For one title only, choose **Change quality** before you add it.
- To change your default later, send `/quality` (on WhatsApp, `quality`).

## Using more than one app

Send `/link` in the app you already use (on WhatsApp, `link`). You get a code. Send that code to the bot in the other app.
Your defaults and requests are then the same in both.

---

# When something doesn't work

| What you see | What to try |
|---|---|
| The bot never answers | Check that PocketArr is running, and that the token was copied whole, without spaces |
| Telegram: silent in a group | Use a command that starts with `/`, such as `/movie Dune` |
| Discord: no commands after `/` | Restart Discord. Then check that `applications.commands` was added, and open the install link again |
| Discord: no alerts | Allow direct messages from server members |
| WhatsApp QR code: it stopped answering | Open the WAHA dashboard and scan the code again if it isn't `WORKING` |
| WhatsApp official: it stopped answering | The token may have expired, or the free replies are used up with no payment method |
| "This code isn't valid" | Codes work once. Ask for a new one |
