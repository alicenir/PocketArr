import { languages } from '../lang/index.ts';

export interface Field {
  name: string;
  label: string;
  /** Never sent back to the browser. */
  secret?: boolean;
  placeholder?: string;
  hint?: string;
  options?: [value: string, label: string][];
  /** Shown only when another setting has this value. */
  when?: [name: string, value: string];
}
export interface Group { id: string; title: string; section: 'server' | 'chat' | 'more'; help: string; link?: [label: string, url: string]; canTest: boolean; fields: Field[] }

const guide = 'https://github.com/alicenir/PocketArr/blob/main/docs/CONNECT.md';
const server = (id: string, title: string, port: number, help: string): Group => {
  const name = id.toUpperCase();
  return {
    id, title, section: 'server', help, canTest: true,
    fields: [
      { name: `${name}_URL`, label: 'Address', placeholder: `http://host.docker.internal:${port}` },
      { name: `${name}_API_KEY`, label: 'API key', secret: true },
      ...(id === 'seerr' ? [] : [{ name: `${name}_ROOT_FOLDER`, label: 'Root folder', placeholder: 'The first one', hint: `Only needed if ${title} has more than one.` }]),
    ],
  };
};
const waha: Field['when'] = ['WHATSAPP_MODE', 'waha'];
const cloud: Field['when'] = ['WHATSAPP_MODE', 'cloud'];

export const GROUPS: Group[] = [
  server('radarr', 'Radarr', 7878, 'For movies. The key is in Radarr under Settings → General.'),
  server('sonarr', 'Sonarr', 8989, 'For shows. The key is in Sonarr under Settings → General.'),
  server('seerr', 'Seerr', 5055, 'Only if you want requests to go through Seerr. Keep Radarr and Sonarr filled in to see downloads. The key is in Seerr under Settings → General.'),
  {
    id: 'telegram', title: 'Telegram', section: 'chat', canTest: true, help: 'The easiest one. Send /newbot to @BotFather in Telegram and paste the token it gives you.', link: ['Step by step', `${guide}#telegram`],
    fields: [{ name: 'TELEGRAM_BOT_TOKEN', label: 'Bot token', secret: true }],
  },
  {
    id: 'discord', title: 'Discord', section: 'chat', canTest: true, help: 'Create an app in the Discord Developer Portal, then copy the token from its Bot page.', link: ['Step by step', `${guide}#discord`],
    fields: [{ name: 'DISCORD_BOT_TOKEN', label: 'Bot token', secret: true }],
  },
  {
    id: 'whatsapp', title: 'WhatsApp', section: 'chat', canTest: true, help: 'Use a spare number for the QR code, never your own: WhatsApp may ban it.', link: ['Step by step', `${guide}#whatsapp-option-a-qr-code-suggested-for-home-use`],
    fields: [
      { name: 'WHATSAPP_MODE', label: 'Connect with', options: [['', 'Not used'], ['waha', 'QR code (WAHA)'], ['cloud', "Meta's official service"]] },
      { name: 'WAHA_URL', label: 'WAHA address', placeholder: 'http://waha:3000', when: waha },
      { name: 'WAHA_API_KEY', label: 'WAHA key', secret: true, hint: 'The same key that WAHA was started with.', when: waha },
      { name: 'WHATSAPP_PHONE_NUMBER_ID', label: 'Phone number ID', when: cloud },
      { name: 'WHATSAPP_ACCESS_TOKEN', label: 'Access token', secret: true, when: cloud },
      { name: 'WHATSAPP_APP_SECRET', label: 'App secret', secret: true, when: cloud },
      { name: 'WHATSAPP_VERIFY_TOKEN', label: 'Verify token', secret: true, hint: 'A long random text you make up. Enter the same one at Meta.', when: cloud },
      { name: 'WHATSAPP_TEMPLATE', label: 'Message template', hint: 'Optional. For alerts more than 24 hours after someone last wrote.', when: cloud },
      { name: 'WHATSAPP_TEMPLATE_LANGUAGE', label: 'Template language', placeholder: 'en', when: cloud },
    ],
  },
  {
    id: 'language', title: 'Language', section: 'more', canTest: false, help: 'What the bot speaks at first. People can choose their own.',
    fields: [{ name: 'DEFAULT_LANGUAGE', label: 'Language', options: Object.entries(languages).map(([code, l]) => [code, l.languageName]) }],
  },
  {
    id: 'ai', title: 'Claude', section: 'more', canTest: true, help: 'Optional, and billed by Anthropic. Understands descriptions such as “the one where he is stuck on Mars”. Only the message text is sent.', link: ['Get a key', 'https://platform.claude.com'],
    fields: [
      { name: 'ANTHROPIC_API_KEY', label: 'API key', secret: true },
      { name: 'AI_MODEL', label: 'Model', placeholder: 'claude-opus-5-6', hint: 'Claude Opus 5.6 keeps data for 30 days.' },
    ],
  },
];

export const FIELDS = new Map(GROUPS.flatMap((group) => group.fields.map((field) => [field.name, { group, field }] as const)));

/** Turns "RADARR_API_KEY is missing" into words that match the page. */
export const readable = (problem: string): string =>
  problem.startsWith('Set up Radarr') ? 'Fill in Radarr, Sonarr or Seerr'
    : problem.startsWith('Set up a chat app') ? 'Fill in at least one chat app'
      : problem.replace(/\b[A-Z][A-Z_]{4,}\b/g, (name) => {
        const known = FIELDS.get(name);
        return known ? `${known.group.title}: ${known.field.label}` : name;
      });
