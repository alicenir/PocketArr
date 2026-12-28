# PocketArr

A bot for requesting movies and shows from Radarr and Sonarr by chat.

Status: all five steps below are built and tested against pretend servers. Not yet tried with real accounts.

## Decided

- Works with Telegram and Discord. WhatsApp was supported at first and removed on 2026-12-27.
- Comes with detailed instructions for connecting each app: [docs/CONNECT.md](docs/CONNECT.md).
- Quality can be chosen for each request, and one can be saved as the default.
- Separate default quality for movies and for shows, set by each person.
- With a default saved, "Get it" uses it right away. The button with the quality on it covers exceptions.
- The admin chooses which qualities other people can pick.
- New TypeScript code in one Docker container: a shared core with a small adapter per chat app.
- People join with a one-time invite code instead of a shared password, and can link their other chat apps.
- Connects directly to Radarr and Sonarr, or to Seerr. Both are supported.
- HolyArrs can take the place of all three (added 2026-12-28), through the addresses where it answers like Radarr and Sonarr. While it is filled in, the others are not used. Requests and hidden qualities belong to the server they were made on, because the ids differ.

- Approval for members is on at first, with limits of 10 movies and 5 shows per member in 7 days.
- Plain sentences are read by fixed rules. An AI is optional and only asked when those words aren't a title.
- The AI can also suggest titles. Claude, OpenAI, Gemini, OpenRouter, Ollama and compatible services all work. Every idea is looked up first, so only titles that can be added are shown.
- Languages: English, Hebrew, Arabic, Russian, Spanish.

### Build order

1. Telegram: search, season picker, quality defaults, working roles, a separate session per person, tests.
2. "Ready to watch" alerts, admin approval, request limits.
3. Discord: the same flow with slash commands and buttons, and one profile per person across apps.
4. WhatsApp: the same flow with numbered replies. Removed later.
5. Hebrew and other languages, plain-language requests.

### Still to do

- Try it with real Discord, SABnzbd and HolyArrs.
- Maybe: read trailer, director and cast from HolyArrs' own API. The Radarr and Sonarr one leaves them out.
- Try the Portainer files in Portainer.
- Maybe: manage people, invites and requests on the setup page. Chat covers this today.
- Have native speakers read the Hebrew, Arabic, Russian and Spanish texts.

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
- HolyArrs, chosen seasons only: leave `addOptions.monitor` out. There, "skip" means that nothing is wanted or looked for
  (seen in `arrapi/add_choices.go`, version 1.4.19).
- HolyArrs, folder: `rootFolderPath` is left empty unless one is set, so HolyArrs takes its default or the first usable one.
- HolyArrs, deleting a download: `DELETE /queue/{id}` before it is deleted in SABnzbd. HolyArrs shows a download that just
  disappears for 10 minutes to an hour, then counts it as failed and gets another (seen in `downloads/vanish_check.go`).
- Queue paging uses `page` and `pageSize`.
