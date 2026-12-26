# PocketArr

Your media server in your pocket. Ask for movies and shows from Radarr and Sonarr in Telegram, Discord or WhatsApp.

**Status: first version.** Tested against pretend servers, not yet with real accounts.

- Search with posters, pick seasons and quality, and save your own default quality
- "Ready to watch" alerts, season by season
- Admin approval, weekly limits, and roles for admins, moderators and members
- One profile per person across all three apps
- Plain sentences: *season 2 of Severance in 4K*
- English, Hebrew, Arabic, Russian and Spanish

## Install

You need [Docker](https://docs.docker.com/get-docker/), and Radarr, Sonarr or Seerr.

1. Make an empty folder and put two files from this project in it: `docker-compose.yml`, and `.env.example` renamed to `.env`.
2. Open `.env` and fill in the address and API key of Radarr and Sonarr (**Settings → General** in each), or of Seerr.
   Keep `host.docker.internal` if they run on this computer.
3. Connect at least one chat app with the [connection guide](docs/CONNECT.md).
4. Open PowerShell in the folder and start it:

   ```powershell
   docker compose up -d
   ```

5. Get your admin code from the log and send it to your bot:

   ```powershell
   docker compose logs pocketarr
   ```

If a setting is missing or wrong, the log names it.

**If Docker says access to the image is denied,** the image is still private and you need to sign in once. Make a GitHub token (classic) with only the
`read:packages` permission, run this, and enter the token as the password:

```powershell
docker login ghcr.io -u your-github-name
```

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

To run it without Docker, install Node.js 24 or later, then run `npm ci` and `npm start`. In `.env`, write `localhost` instead of
`host.docker.internal`.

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

- `src/library`: Radarr, Sonarr and Seerr
- `src/core`: what the bot answers, the same for every app
- `src/adapters`: one file per chat app
- `src/lang`: one file per language

See the [plan](PLAN.md) for decisions and what is left.
