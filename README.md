# PocketArr

Your media server in your pocket. Ask for movies and shows from Radarr and Sonarr, or HolyArrs, in Telegram or Discord.

**Status: first version.** In use with Telegram, Radarr, Sonarr, Seerr and Claude. Discord, SABnzbd, HolyArrs and the AI services other than Claude are tested only against pretend servers so far.

- Pick from a list or go straight to a card with banner, rating, cast and trailer. Choose seasons and quality, and save your own default
- Optional, with an AI (Claude, OpenAI, Gemini, OpenRouter, Ollama on your own computer, and others): describe a title you forgot, or ask for ideas such as *five great mafia movies* and get each one with its poster, story and trailer
- A title comes with its wide banner and logo, and ideas and downloads are drawn as pictures too
- A message when your download starts, which follows the progress by itself
- See everything that is downloading, with the size and time left. With SABnzbd connected, also the speed, and buttons to pause, resume or delete downloads
- "Ready to watch" alerts, season by season
- A message when a download fails or gets stuck, with a button that looks for another version
- Admin approval, weekly limits, and roles for admins, moderators and members
- One profile per person across both apps
- Plain sentences: *season 2 of Severance in 4K*
- A setup page in the browser, with a test for every connection
- English, Hebrew, Arabic, Russian and Spanish

## Install

You need [Docker](https://docs.docker.com/get-docker/), and Radarr, Sonarr, Seerr or HolyArrs.

Using Portainer? Follow the [Portainer steps](docs/PORTAINER.md) instead.

1. Put `docker-compose.yml` from this project in an empty folder.
2. Open PowerShell in that folder and start PocketArr:

   ```powershell
   docker compose up -d
   ```

3. Look at the log. It shows a code for the setup page:

   ```powershell
   docker compose logs pocketarr
   ```

4. Open <http://localhost:8485>, enter the code and choose a password.
5. Follow the quick start. It connects your servers and a chat app with step-by-step instructions, and makes you the admin.
   The [connection guide](docs/CONNECT.md) shows where to get each key and token.

### The setup page

- It shows whether each server and chat app is connected, and what is wrong if one isn't.
- Only the computer that runs PocketArr can open it. To use it from other devices at home, remove `127.0.0.1:` from the
  `8485` line in `docker-compose.yml`. **Never open it to the internet:** it can change all your keys and has no HTTPS.
- Saved keys are never shown again, only replaced. They are stored unencrypted in PocketArr's database, so keep backups private.
- **Forgot the password?** Add `PAGE_PASSWORD=a-new-password` to a file named `.env` next to `docker-compose.yml`, and run
  `docker compose up -d` again.
- You can also put any setting in `.env`, see `.env.example`. Those win over the page.

**To update:**

```powershell
docker compose pull
```

```powershell
docker compose up -d
```

**To build the image yourself** instead of downloading it, get the whole project and run:

```powershell
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

To run it without Docker, install Node.js 24 or later, then run `npm ci` and `npm start`. Use `localhost` instead of
`host.docker.internal` in addresses.

**Backup:** everything PocketArr remembers is in one database, in the Docker volume `pocketarr` (or the `data` folder without Docker).

## Development

GitHub tests every pull request and checks that the image starts. Changes on `main` are published as the `latest` image,
and a tag such as `v0.1.0` as that version.

```powershell
npm ci
```

```powershell
npm test
```

```powershell
npm run typecheck
```

- `src/library`: Radarr, Sonarr, Seerr, HolyArrs and SABnzbd
- `src/core`: what the bot answers, the same for every app
- `src/adapters`: one file per chat app
- `src/lang`: one file per language
- `src/page`: the setup page
- `src/runtime.ts`: starts the bot, and starts it again when settings change

See the [plan](PLAN.md) for decisions and what is left.

## License

[MIT](LICENSE). Use, change and share it freely, as long as you keep the license text.
