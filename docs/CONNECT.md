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
4. Leave the **Privileged Gateway Intents** on that page off. PocketArr only needs one of them, and only if you want [a channel where it answers everything](#a-channel-where-it-answers-everything).
5. Open **Installation** on the left:
   - Under **Installation Contexts**, keep **Guild Install** on and turn **User Install** off.
   - Under **Install Link**, choose **Discord Provided Link**.
   - Under **Default Install Settings**, for Guild Install add the scopes `applications.commands` and `bot`.
   - In the **Permissions** menu that appears, add **View Channels**, **Send Messages**, **Embed Links** and **Attach Files**.
   - Save the changes.
6. Copy the **Install Link**, open it in your browser, choose **Add to server**, pick your server and approve.
7. On the setup page, paste the token under **Discord**. Press **Test and save**.
8. In your server, type `/`. PocketArr's commands should be in the list.
9. Connect your own account, because the bot doesn't know yet who you are in Discord:
   - **You already use the bot in Telegram:** send it `/link` there. In Discord, type `/join` and that code within 15 minutes.
   - **You start with Discord:** type `/join` and the admin code from the setup page.
10. On the setup page, press **Send a test message**. Alerts come as a private message from the bot, not in a channel.

### A channel where it answers everything

Normally you mention the bot in a channel, or use a command. You can also choose a channel where plain words are enough. Make one just for this, such as `#movies`, because the bot answers every message there.

1. In the [Discord Developer Portal](https://discord.com/developers/applications), pick your bot and open **Bot**.
2. Under **Privileged Gateway Intents**, turn on **Message Content Intent** and save. With it on, Discord shows PocketArr the messages in every channel it can see. It answers only in the channels you choose, and doesn't keep the others.
3. Restart PocketArr, or press **Test and save** under **Discord** on the setup page.
4. In that channel, type `/listen`. Only admins can do this. Type it again to stop.

Messages that mention or answer another person are left alone.

## HolyArrs instead of Radarr, Sonarr and Seerr

[HolyArrs](https://holyarrs.com) is one app that does the work of all three. **It is new and in beta**, so its makers suggest
running it next to what you have. These steps follow its documentation for version 1.4.19 and have not been tried yet.

1. Install HolyArrs with its [own guide](https://docs.holyarrs.com/start/install/). While you try it, give it its own folders,
   so that two apps don't manage the same files.
2. In HolyArrs, open **Settings → API Keys** and find the card **Requests from Seerr and Overseerr**.
3. Switch on **Answer Seerr and Overseerr**.
4. Press **Make key** next to **Movies** and copy the key. HolyArrs shows it only once. Do the same next to **Shows**.
5. On PocketArr's setup page, open **Servers → HolyArrs**. Paste both keys and the address, such as `http://192.168.1.50:6262`,
   without `/radarr` or `/sonarr`.
   Leave the two folder fields empty, so HolyArrs chooses.
6. Press **Test and save**. From now on the bot uses HolyArrs. You can leave the other servers filled in.

**To go back:** press **Remove** under HolyArrs. The bot uses Radarr, Sonarr and Seerr again.

Good to know:

- With only one of the two keys, the other kind still goes to Radarr or Sonarr. Seerr isn't used at all.
- Requests that are still open when you switch wait on the server they were made on. Their alerts come only when you go back.
- People choose their default quality again. Qualities you hid with `/qualities` have to be hidden again for HolyArrs.
- **Remove** in the chat leaves the files, unless you switch on **Let these apps delete files** on the same card in HolyArrs.
- There is no trailer button, director or cast, because HolyArrs doesn't pass them on.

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
4. To ask in your own words, start with `@` and the bot's name, and pick the bot from the list. Or write it a private message.

To get alerts, allow direct messages from that server's members in its privacy settings.

## In your own words

In a private chat you can simply write what you want: *season 2 of Severance in 4K*, or *תוריד לי את הסרט Dune*.
In a Telegram group, start with `/ask`.
In a Discord channel, mention the bot first: `@PocketArr five great mafia movies`. Or use `/ask`. In a channel where an admin typed `/listen`, you can simply write.

If a title isn't found in your language, try its English name.

## Choosing the quality

- The first time you add something, you're asked which quality you want.
- Choose **Make default** and you won't be asked again. Movies and shows each have their own default.
- For one title only, tap the quality under **Request Movie** before you add it.
- To change your default later, send `/quality`.

## Using more than one app

Send `/link` in the app you already use. You get a code. Send that code to the bot in the other app. In Discord, type `/join` before it.
Your defaults and requests are then the same in both.

The other app must not have a profile yet. If it does, ask the admin to remove that one first.

## Alerts and requests

- When your download starts, you get a message that follows its progress. In Discord it appears in the channel where you asked, or privately if the bot can't write there.
- You get a message when something is ready to watch. Shows are announced season by season.
- If your download fails or stays stuck for 10 minutes, you get a message with a **Try another version** button. It removes that download, and Radarr or Sonarr look for a different one. Admins get the message too, with the explanation Radarr or Sonarr give.
- `/requests` shows what you asked for, and lets you cancel what isn't approved yet.
- `/queue` shows what is downloading. With SABnzbd connected, it also shows the speed of the download that is running now, and admins and moderators can pause, resume or delete a download there.
- If someone already asked for a title, press **Tell me when it is ready**.

## Language

PocketArr speaks English, Hebrew, Arabic, Russian and Spanish. It starts in the language of your app where it can.
Change it with `/language`.

---

# When something doesn't work

| What you see | What to try |
|---|---|
| The bot never answers | Open the setup page. **Overview** shows which app or server isn't connected |
| Any app: "The media server isn't answering" | Check the address and key of Radarr, Sonarr, Seerr or HolyArrs. The log says which one fails when PocketArr starts |
| Setup page: "SABnzbd doesn't accept this name as an address" | Use the computer's IP address. Or in SABnzbd, open **Config → Special** and add the name to **host_whitelist** |
| Setup page: "HolyArrs doesn't answer other apps yet" | Switch on **Answer Seerr and Overseerr** in HolyArrs, under **Settings → API Keys** |
| "No movie Library folder has this path" | On the setup page, under **Servers → HolyArrs**, empty **Folder for movies** and **Folder for shows**, then press **Test and save** |
| No pause or delete buttons under `/queue` | Only admins and moderators see them, and only for downloads that are in SABnzbd. Once a download is being unpacked, it can no longer be paused |
| Every version of a title gets stuck | The files arrive, but Radarr or Sonarr can't take them in. The message to admins says why. In Radarr or Sonarr, open **Activity → Queue** and hover over the warning icon |
| Telegram: silent in a group | Use a command that starts with `/`, such as `/movie Dune` |
| Discord: no commands after `/` | Restart Discord. Then check that `applications.commands` was added, and open the install link again |
| Discord: no answer to a message in a channel | Start with `@` and pick the bot from the list, or use `/ask`. To do without, see [A channel where it answers everything](#a-channel-where-it-answers-everything). In the channel's settings, the bot also needs **View Channel** and **Send Messages** |
| Discord: no alerts | Allow direct messages from server members |
| Discord: the download progress comes as a private message | In the channel's settings, allow the bot to **View Channel**, **Send Messages** and **Attach Files** |
| "This code isn't valid" | Codes work once. Ask for a new one |
