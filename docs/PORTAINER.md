# Installing with Portainer

> These steps follow Portainer's documentation (checked 2026-12-26). They have not been tried in Portainer yet,
> so a button may be named a little differently.

## Install

1. In Portainer, open your environment, then **Stacks**, then **Add stack**. Name it `pocketarr`.
2. Choose **Repository** and fill in:
   - **Repository URL:** `https://github.com/alicenir/PocketArr`
   - **Repository reference:** `refs/heads/main`
   - **Compose path:** `portainer/docker-compose.yml`

   Or choose **Web editor** and paste the content of [that file](../portainer/docker-compose.yml).
3. Under **Environment variables**, add what you need. All of them are optional:

   | Name | Value |
   |---|---|
   | `PAGE_PASSWORD` | The password for the setup page |
   | `PAGE_PORT` | Another port if 8485 is taken |

4. Press **Deploy the stack**.

## Set up

1. Open `http://your-server:8485` with the address of the computer that runs Portainer.
2. Without `PAGE_PASSWORD`, the page asks for a code: open the PocketArr container in Portainer, then **Logs**.
3. Follow the quick start. It connects your servers and a chat app with step-by-step instructions, and makes you the admin.
   If Radarr runs on the same server, its address is usually `http://host.docker.internal:7878`.

**The page has no HTTPS and can change all your keys.** Use it at home only, and don't open port 8485 to the internet.

## Update

Open the stack and redeploy it with **Re-pull image** turned on. Your settings stay in the volume `pocketarr`.

### If your stack was made with the WhatsApp file

PocketArr no longer supports WhatsApp. Stacks that use `portainer/docker-compose.whatsapp.yml` from the repository keep
updating, now without WhatsApp. If you pasted the file into the web editor, replace it with the content of
[`portainer/docker-compose.yml`](../portainer/docker-compose.yml). Keep the name of the stack, so your settings stay.

If a container named `waha` is left over, you can remove it, together with its volume. On the phone that was linked, open
WhatsApp, then **Linked devices**, and log that device out.
