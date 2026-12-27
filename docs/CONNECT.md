# Connecting Telegram and Discord

> The steps on Telegram and Discord follow their own documentation (checked 2026-12-26).
> Those for Discord have not been tried with a real account yet, so a button may be named a little differently.

- [Part 1](#part-1-for-the-person-who-runs-pocketarr) is for the one person who runs PocketArr. It is done once.
- [Part 2](#part-2-for-everyone-else) is for family and friends. It takes about a minute.

You can connect one app or both.

| | Telegram | Discord |
|---|---|---|
| Difficulty | Easy | Easy |
| Cost | Free | Free |
| Good for | Family and friends, one by one | Friends who share a Discord server |

**Not sure? Start with Telegram.**

---

# Part 1: For the person who runs PocketArr

First install PocketArr as described in the [README](../README.md).

Tokens and keys go on PocketArr's **setup page**, <http://localhost:8485>. Press **Test and save**.
**Treat each one like a password:** never post it in a chat, a screenshot or on GitHub.

## Becoming the admin

Connect at least one app below, then:

1. On the setup page, **Overview** shows a code of 8 characters. It is also in PocketArr's log.
2. Send that code to your bot in a private chat (in Discord: `/join` and the code).

The code works once. If it is too old, restart PocketArr and it makes a new one.

## Telegram

1. In Telegram, search for **@BotFather** and open the chat. Check for the blue verified mark, because there are imitations.
2. Send `/newbot`.
3. Send a **name**. This is what people see, for example `Our Movies`.
4. Send a **username**. It must be unique and end in `bot`, for example `cohen_movies_bot`.
5. BotFather replies with a **token**. It looks like `4839574812:AAFD39kkdpWt3ywyRZergyOLMaJhac60qc`.
6. On the setup page, paste it under **Telegram**. Press **Test and save**.
7. Press **Open the bot** next to the test result, then **Start** in Telegram. It should ask for a code.

**To use it in a group:** open the group, choose **Add members** and pick your bot. Leave BotFather's *privacy mode* on:
the bot then sees commands meant for it, not the group's whole conversation.

**If the token leaks:** send `/revoke` to BotFather, pick the bot, and put the new token on the setup page.

## Discord

You need a Discord server where you have the **Manage Server** permission. Creating your own is free.

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and sign in.
2. Press **Create App**, enter a name such as `PocketArr`, and press **Create**.
3. Open **Bot** on the left. Under **Token**, press **Reset Token** and copy it.
   Discord shows it only once. If you lose it, press Reset Token again.
4. Leave the **Privileged Gateway Intents** on that page off. PocketArr doesn't need them.
5. Open **Installation** on the left:
   - Under **Installation Contexts**, keep **Guild Install** on and turn **User Install** off.
   - Under **Install Link**, choose **Discord Provided Link**.
   - Under **Default Install Settings**, for Guild Install add the scopes `applications.commands` and `bot`.
   - In the **Permissions** menu that appears, add **Send Messages** and **Embed Links**.
   - Save the changes.
6. Copy the **Install Link**, open it in your browser, choose **Add to server**, pick your server and approve.
7. On the setup page, paste the token under **Discord**. Press **Test and save**.
8. In your server, type `/`. PocketArr's commands should be in the list.

## Inviting people

1. As the admin, send the bot `/invite Dana`. You get a code that works once, within 7 days.
   For a moderator or another admin, write `/invite Dana mod` or `/invite Dana admin`.
2. Send Dana the code, the bot's link, and [Part 2](#part-2-for-everyone-else).

## Running it day to day

| Command | What it does | Who |
|---|---|---|
| `/pending` | Requests waiting for a yes | Moderators, admins |
| `/people` | Change a role or remove someone | Admins |
| `/qualities` | Which qualities people can pick | Admins |
| `/settings` | Turn approval on or off, and set the weekly limits | Admins |

- **Approval is on at first.** Requests from members wait until a moderator or admin approves them.
- **Limits at first:** 10 movies and 5 shows per member in 7 days.
- Moderators and admins need no approval, have no limits, and can remove titles together with their files.

## Optional: smarter understanding

PocketArr understands sentences such as *season 2 of Severance in 4K* by itself. With an AI it can also handle descriptions,
such as *the one where he is stuck on Mars*, and suggest titles for messages such as *five great mafia movies* or
*something like Breaking Bad*. Choose one on the setup page, under **Extras → AI assistant**:

| Company | Where to get a key | Good to know |
|---|---|---|
| Claude | [Claude Console](https://platform.claude.com) | Used when you choose nothing else. Some models, such as Claude Opus 5.6, keep data for 30 days |
| OpenAI | [API keys](https://platform.openai.com/api-keys) | A ChatGPT subscription doesn't include this |
| Google Gemini | [AI Studio](https://aistudio.google.com/apikey) | Without a paid plan, Google may use what you send to improve its products |
| OpenRouter | [Keys](https://openrouter.ai/keys) | Models of many companies with one key |
| Ollama | None needed | Runs on your own computer. Free and private, but needs a fairly strong computer |
| Another service | At that service | Anything “OpenAI-compatible”, such as Groq, Mistral, DeepSeek or LM Studio |

- **Load all models** shows every model your key can use.
- Most companies charge for this. The AI is only asked when the message isn't simply a title, at most 100 times a day per person.
- **Test and save** asks one short question to see whether the model is good enough.
- Only the text of the message is sent, never the person's name or number.
- Each company keeps its own key, so you can switch back without pasting it again.
- If the AI doesn't answer, the bot goes on with its built-in rules.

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

## In your own words

In a private chat you can simply write what you want: *season 2 of Severance in 4K*, or *תוריד לי את הסרט Dune*.
In a group or server, start with `/ask`.

If a title isn't found in your language, try its English name.

## Choosing the quality

- The first time you add something, you're asked which quality you want.
- Choose **Make default** and you won't be asked again. Movies and shows each have their own default.
- For one title only, tap the quality under **Request Movie** before you add it.
- To change your default later, send `/quality`.

## Using more than one app

Send `/link` in the app you already use. You get a code. Send that code to the bot in the other app.
Your defaults and requests are then the same in both.

The other app must not have a profile yet. If it does, ask the admin to remove that one first.

## Alerts and requests

- You get a message when something is ready to watch. Shows are announced season by season.
- `/requests` shows what you asked for, and lets you cancel what isn't approved yet.
- `/queue` shows what is downloading. With SABnzbd connected, admins and moderators can also pause, resume or delete a download there.
- If someone already asked for a title, press **Tell me when it is ready**.

## Language

PocketArr speaks English, Hebrew, Arabic, Russian and Spanish. It starts in the language of your app where it can.
Change it with `/language`.

---

# When something doesn't work

| What you see | What to try |
|---|---|
| The bot never answers | Open the setup page. **Overview** shows which app or server isn't connected |
| Any app: "The media server isn't answering" | Check the Radarr, Sonarr or Seerr address and key. The log says which one fails when PocketArr starts |
| Setup page: "SABnzbd doesn't accept this name as an address" | Use the computer's IP address. Or in SABnzbd, open **Config → Special** and add the name to **host_whitelist** |
| No pause or delete buttons under `/queue` | Only admins and moderators see them, and only for downloads that are in SABnzbd. Once a download is being unpacked, it can no longer be paused |
| Telegram: silent in a group | Use a command that starts with `/`, such as `/movie Dune` |
| Discord: no commands after `/` | Restart Discord. Then check that `applications.commands` was added, and open the install link again |
| Discord: no alerts | Allow direct messages from server members |
| "This code isn't valid" | Codes work once. Ask for a new one |
