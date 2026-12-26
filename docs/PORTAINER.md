# Installing with Portainer

> These steps follow Portainer's documentation (checked 2026-12-26). They have not been tried in Portainer yet,
> so a button may be named a little differently.

There are two files. Pick one:

| File | For |
|---|---|
| `portainer/docker-compose.yml` | Telegram, Discord, or WhatsApp through Meta |
| `portainer/docker-compose.whatsapp.yml` | The same, plus WhatsApp by QR code |

## Install

1. In Portainer, open your environment, then **Stacks**, then **Add stack**. Name it `pocketarr`.
2. Choose **Repository** and fill in:
   - **Repository URL:** `https://github.com/alicenir/PocketArr`
   - **Repository reference:** `refs/heads/main`
   - **Compose path:** the file you picked

   Or choose **Web editor** and paste the content of that file.
3. Under **Environment variables**, add what you need:

   | Name | Value |
   |---|---|
   | `WAHA_API_KEY` | **Needed for the WhatsApp file.** A long random text you make up |
   | `WAHA_IMAGE` | `devlikeapro/waha:arm`, only for the WhatsApp file on a Raspberry Pi or another ARM computer |
   | `PAGE_PASSWORD` | Optional: the password for the setup page |
   | `PAGE_PORT` | Optional: another port if 8485 is taken |

4. Press **Deploy the stack**.

## Set up

1. Open `http://your-server:8485` with the address of the computer that runs Portainer.
2. Without `PAGE_PASSWORD`, the page asks for a code: open the PocketArr container in Portainer, then **Logs**.
3. Fill in Radarr and Sonarr (or Seerr) and a chat app, press **Test** on each, then **Save**.
   If Radarr runs on the same server, its address is usually `http://host.docker.internal:7878`.
4. For WhatsApp by QR code, scan the code under **Status**. Read the
   [warning about using a spare number](CONNECT.md#whatsapp-option-a-qr-code-suggested-for-home-use) first.
5. Send the admin code under **Status** to your bot.

**The page has no HTTPS and can change all your keys.** Use it at home only, and don't open port 8485 to the internet.

## Update

Open the stack and redeploy it with **Re-pull image** turned on. Your settings stay in the volume `pocketarr`.
