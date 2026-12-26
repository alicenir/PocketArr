# PocketArr

A bot for requesting movies and shows from Radarr and Sonarr by chat.

Status: all five steps below are built and tested against pretend servers. Not yet tried with real accounts.

## Decided

- Works with Telegram, Discord and WhatsApp.
- Comes with detailed instructions for connecting each app: [docs/CONNECT.md](docs/CONNECT.md).
- Quality can be chosen for each request, and one can be saved as the default.
- Separate default quality for movies and for shows, set by each person.
- With a default saved, "Get it" uses it right away. The button with the quality on it covers exceptions.
- The admin chooses which qualities other people can pick.
- New TypeScript code in one Docker container: a shared core with a small adapter per chat app.
- People join with a one-time invite code instead of a shared password, and can link their other chat apps.
- Connects directly to Radarr and Sonarr, or to Seerr. Both are supported.

- Approval for members is on at first, with limits of 10 movies and 5 shows per member in 7 days.
- Plain sentences are read by fixed rules. An AI is optional and only asked when those words aren't a title.
- The AI can also suggest titles. Claude, OpenAI, Gemini, OpenRouter, Ollama and compatible services all work. Every idea is looked up first, so only titles that can be added are shown.
- Languages: English, Hebrew, Arabic, Russian, Spanish.

### Build order

1. Telegram: search, season picker, quality defaults, working roles, a separate session per person, tests.
2. "Ready to watch" alerts, admin approval, request limits.
3. Discord: the same flow with slash commands and buttons, and one profile per person across apps.
4. WhatsApp: the same flow with numbered replies.
5. Hebrew and other languages, plain-language requests.

### Still to do

- Try it with real Telegram, Discord, WhatsApp, Radarr, Sonarr and Seerr.
- Try the Portainer files in Portainer.
- Maybe: manage people, invites and requests on the setup page. Chat covers this today.
- Have native speakers read the Hebrew, Arabic, Russian and Spanish texts.

### WhatsApp connection

Both are supported, and the person who runs PocketArr picks one.

- Suggested for home use: WAHA (unofficial, QR code) on a spare number. The number could be banned, so never a main number.
- Alternative: Meta's official Cloud API. Needs a business account and a public HTTPS address.
  1,000 free replies a month per number, then paid (checked 2026-12-26).

## Lessons from butlarr (https://github.com/TrimVis/butlarr)

Keep: poster cards with buttons for next, previous, quality and add.

Avoid:

- Role checks switched off by a leftover `and False` in `tg_handler/auth.py`.
- Titles with an apostrophe break the command parser.
- A series search with no results crashes.
- Search state saved per chat, so people in a group overwrite each other.

## API notes

- Sonarr, chosen seasons only: set `monitored` on each season and send `addOptions.monitor = "skip"`,
  which makes Sonarr use the season flags (seen in Sonarr's `EpisodeMonitoredService.cs`).
- Queue paging uses `page` and `pageSize`.
