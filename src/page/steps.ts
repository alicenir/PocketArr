/**
 * What to do outside PocketArr, step by step. Plain words with **bold**, `code` and [links](https://...).
 * docs/CONNECT.md has the same steps with more background.
 */
const arr = (name: string, port: number): string[] => [
  `Open ${name} in your browser and go to **Settings → General**.`,
  'Under **Security**, copy the **API Key**.',
  `Paste it below. For the address, use what fits:
- ${name} runs in Docker or on the same computer as PocketArr: \`http://host.docker.internal:${port}\`
- It runs on another computer or NAS: its address on your network, such as \`http://192.168.1.50:${port}\`
Don't use \`localhost\`. Inside Docker, that means PocketArr itself.`,
];

const COSTS = 'The company may charge for this. It is asked only when a message isn\'t simply a title, at most 100 times a day per person.';

export const STEPS: Record<string, string[]> = {
  radarr: arr('Radarr', 7878),
  sonarr: arr('Sonarr', 8989),
  seerr: [
    'Skip Seerr if you only use Radarr and Sonarr. Fill it in if you want requests to show up in Seerr too.',
    'Open Seerr in your browser and go to **Settings → General**.',
    'Copy the **API Key** and paste it below.',
    'For the address, use `http://host.docker.internal:5055` if Seerr runs on the same computer, or its address on your network, such as `http://192.168.1.50:5055`.',
    'Keep Radarr and Sonarr filled in as well. Without them the bot can\'t show what is downloading.',
  ],
  sabnzbd: [
    'Skip this if you don\'t use SABnzbd. Radarr and Sonarr must already send their downloads to it.',
    'Open SABnzbd in your browser, press the **gear** and open **General**.',
    'Copy the **API Key** and paste it below. Don\'t use the **NZB Key**, because it can only add downloads.',
    'For the address, use the number of the computer on your network, such as `http://192.168.1.50:8080`. SABnzbd often refuses names such as `host.docker.internal`.',
    'In the chat, send `/queue`. Admins and moderators see the buttons there.',
  ],
  telegram: [
    'In Telegram, search for **@BotFather** and open the chat. Look for the blue check mark, because there are imitations. Or [open it here](https://t.me/BotFather).',
    'Send `/newbot`.',
    'Send a **name** for your bot. People see this, for example `Our Movies`.',
    'Send a **username**. It must be free and end in `bot`, for example `our_movies_2026_bot`.',
    'BotFather answers with a long **token** with a `:` in it. Copy all of it and paste it below. Keep it secret: whoever has it controls your bot.',
  ],
  discord: [
    'You need a Discord server where you may add bots. Making your own is free.',
    'Open the [Discord Developer Portal](https://discord.com/developers/applications) and sign in. Press **Create App**, enter a name and press **Create**.',
    'Open **Bot** on the left. Under **Token**, press **Reset Token** and copy the token. Discord shows it only once.',
    'Paste it below and press **Test and save**.',
    'Press **Add it to your server** next to the result, pick your server and approve.',
    'In your server, type `/`. PocketArr\'s commands are in the list. If not, restart Discord.',
  ],
  waha: [
    '**Use a spare phone number, never your own.** The number you link becomes the bot, so you can\'t message it from the same phone. WhatsApp can also ban numbers used this way.',
    'WAHA is the helper program that links to WhatsApp. In Portainer, install PocketArr with the file `portainer/docker-compose.whatsapp.yml`. The fields below are then already filled in.',
    'Without Portainer, follow the [guide](https://github.com/alicenir/PocketArr/blob/main/docs/CONNECT.md#whatsapp-option-a-qr-code-suggested-for-home-use) to switch WAHA on.',
    'When a QR code appears here, open WhatsApp on the **spare** phone, go to **Linked devices** and tap **Link a device**. Then scan the code.',
    'From your own phone, write to the spare number.',
  ],
  cloud: [
    'This needs a Facebook account, a phone number for the bot, and a public HTTPS address that leads to port 8484 of PocketArr. The [guide](https://github.com/alicenir/PocketArr/blob/main/docs/CONNECT.md#whatsapp-option-b-metas-official-service) explains each part.',
    'In the [App Dashboard](https://developers.facebook.com/apps), press **Create App** and choose **Connect with customers through WhatsApp**.',
    'On **API Setup**, copy the **Phone number ID**.',
    'In [Business Settings](https://business.facebook.com/latest/settings), open **System users**, add one, give it your app and WhatsApp account, and press **Generate token**. The token on API Setup itself expires quickly.',
    'In the App Dashboard, open **App settings → Basic** and copy the **App secret**.',
    'Make up a long random text as the **verify token**. Fill everything in below, then press **Test and save**.',
    'On WhatsApp\'s **Configuration** page at Meta, enter `https://your-address/webhooks/whatsapp` and the same verify token. Subscribe to **messages**.',
  ],
  claude: [
    'You don\'t need any of this. The bot already understands titles and sentences like “season 2 of Severance in 4K”.',
    'Open the [Claude Console](https://platform.claude.com), create an API key and paste it below. ' + COSTS,
    'Choose a model and press **Test and save**. The test asks one short question.',
  ],
  openai: [
    'Open [API keys](https://platform.openai.com/api-keys) at OpenAI, create a key and paste it below.',
    'A ChatGPT subscription doesn\'t include this. ' + COSTS,
    'Choose a model and press **Test and save**. The test asks one short question.',
  ],
  gemini: [
    'Open [API keys](https://aistudio.google.com/apikey) in Google AI Studio, create a key and paste it below.',
    'Google may use what you send without a paid plan to improve its products. ' + COSTS,
    'Choose a model and press **Test and save**. The test asks one short question.',
  ],
  openrouter: [
    'OpenRouter passes messages on to models of many companies, with one account.',
    'Open [Keys](https://openrouter.ai/keys) at OpenRouter, create a key and paste it below. ' + COSTS,
    'Choose a model and press **Test and save**. The test asks one short question.',
  ],
  ollama: [
    'Free and private: the model runs on your own computer, and nothing is sent to a company. It needs a fairly strong computer, best with a graphics card.',
    'Install [Ollama](https://ollama.com/download) and download a model there first.',
    'For the address, use `http://host.docker.internal:11434` if Ollama runs on the same computer as PocketArr, or its address on your network. If there is no answer, switch on **Expose Ollama to the network** in Ollama\'s settings.',
    'Press **Load all models**, choose one and press **Test and save**. The first answer can take a minute.',
  ],
  otherAi: [
    'For services that work the same way as OpenAI, such as Groq, Mistral, DeepSeek or LM Studio. Their guides call this “OpenAI-compatible”.',
    'Copy the **base URL** from the service\'s guide. It often ends in `/v1`.',
    'Paste the key and the exact name of the model, and press **Test and save**. The test asks one short question.',
  ],
};
