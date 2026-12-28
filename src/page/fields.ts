import { languages } from '../lang/index.ts';
import { vendor, type VendorId } from '../core/vendors.ts';
import { STEPS } from './steps.ts';

export interface Field {
  name: string;
  label: string;
  /** Never sent back to the browser. */
  secret?: boolean;
  placeholder?: string;
  hint?: string;
  options?: [value: string, label: string][];
  /** A choice of AI models, which can be loaded from the company. */
  models?: boolean;
  /** Shown only when another setting has this value. */
  when?: [name: string, value: string];
  /** For a choice: the steps that go with each value. */
  steps?: Record<string, string[]>;
}
export interface Group { id: string; title: string; section: 'server' | 'chat' | 'more'; help: string; steps?: string[]; canTest: boolean; fields: Field[] }

const server = (id: string, title: string, port: number, help: string): Group => {
  const name = id.toUpperCase();
  return {
    id, title, section: 'server', help, steps: STEPS[id]!, canTest: true,
    fields: [
      { name: `${name}_URL`, label: 'Address', placeholder: id === 'sabnzbd' ? `http://192.168.1.50:${port}` : `http://host.docker.internal:${port}` },
      { name: `${name}_API_KEY`, label: 'API key', secret: true },
      ...(id === 'seerr' || id === 'sabnzbd' ? [] : [{ name: `${name}_ROOT_FOLDER`, label: 'Root folder', placeholder: 'The first one', hint: `Only needed if ${title} has more than one.` }]),
    ],
  };
};

/** The settings of one AI company, shown when it is chosen. */
const ai = (id: VendorId, hint?: string, address?: string): Field[] => {
  const v = vendor(id);
  const when: Field['when'] = ['AI_VENDOR', id];
  return [
    ...(v.address ? [{ name: v.address, label: 'Address', placeholder: address!, when }] : []),
    { name: v.key, label: 'API key', secret: true, when, ...(v.address ? { hint: id === 'ollama' ? 'Ollama at home needs none.' : 'Leave empty if the service needs none.' } : {}) },
    { name: v.model, label: 'Model', when, ...(hint ? { hint } : {}), ...(id === 'other' ? {} : { models: true, options: [...(v.standard ? [] : [['', 'Choose a model'] as [string, string]]), ...v.models] }) },
  ];
};

export const GROUPS: Group[] = [
  server('radarr', 'Radarr', 7878, 'Finds and downloads movies.'),
  server('sonarr', 'Sonarr', 8989, 'Finds and downloads shows.'),
  server('seerr', 'Seerr', 5055, 'Optional. Sends requests through Seerr, formerly Overseerr and Jellyseerr.'),
  {
    id: 'holyarrs', title: 'HolyArrs', section: 'server', canTest: true, steps: STEPS.holyarrs!, help: 'Optional. One app that takes the place of Radarr, Sonarr and Seerr. Still new, and in beta.',
    fields: [
      { name: 'HOLYARRS_URL', label: 'Address', placeholder: 'http://host.docker.internal:6262' },
      { name: 'HOLYARRS_MOVIES_KEY', label: 'Key for movies', secret: true },
      { name: 'HOLYARRS_SHOWS_KEY', label: 'Key for shows', secret: true },
      { name: 'HOLYARRS_MOVIES_FOLDER', label: 'Folder for movies', placeholder: 'HolyArrs chooses', hint: 'Best left empty. To choose one, copy its path exactly from Library folders in HolyArrs.' },
      { name: 'HOLYARRS_SHOWS_FOLDER', label: 'Folder for shows', placeholder: 'HolyArrs chooses', hint: 'Best left empty. To choose one, copy its path exactly from Library folders in HolyArrs.' },
    ],
  },
  server('sabnzbd', 'SABnzbd', 8080, 'Optional. Pause, resume and delete downloads from the chat.'),
  {
    id: 'telegram', title: 'Telegram', section: 'chat', canTest: true, help: 'The easiest one: free, with real buttons, ready in two minutes.', steps: STEPS.telegram!,
    fields: [{ name: 'TELEGRAM_BOT_TOKEN', label: 'Bot token', secret: true }],
  },
  {
    id: 'discord', title: 'Discord', section: 'chat', canTest: true, help: 'For friends who share a Discord server. Free, about five minutes.', steps: STEPS.discord!,
    fields: [{ name: 'DISCORD_BOT_TOKEN', label: 'Bot token', secret: true }],
  },
  {
    id: 'language', title: 'Language', section: 'more', canTest: false, help: 'What the bot speaks at first. People can choose their own.',
    fields: [{ name: 'DEFAULT_LANGUAGE', label: 'Language', options: Object.entries(languages).map(([code, l]) => [code, l.languageName]) }],
  },
  {
    id: 'ai', title: 'AI assistant', section: 'more', canTest: true, help: 'Optional. Understands descriptions such as “the one where he is stuck on Mars”, and suggests titles, such as “five great mafia movies”. Only the text of the message is sent.',
    fields: [
      {
        name: 'AI_VENDOR', label: 'Company',
        options: [['claude', 'Claude (Anthropic)'], ['openai', 'OpenAI (ChatGPT)'], ['gemini', 'Google Gemini'], ['openrouter', 'OpenRouter (many companies, one key)'], ['ollama', 'Ollama (on your own computer)'], ['other', 'Another service']],
        steps: { claude: STEPS.claude!, openai: STEPS.openai!, gemini: STEPS.gemini!, openrouter: STEPS.openrouter!, ollama: STEPS.ollama!, other: STEPS.otherAi! },
      },
      ...ai('claude', 'Some models, such as Claude Opus 5.6, keep data for 30 days.'),
      ...ai('openai'),
      ...ai('gemini'),
      ...ai('openrouter'),
      ...ai('ollama', 'Bigger models understand more, but answer slower.', 'http://host.docker.internal:11434'),
      ...ai('other', 'Exactly as the service writes it.', 'https://api.groq.com/openai/v1'),
    ],
  },
];

export const FIELDS = new Map(GROUPS.flatMap((group) => group.fields.map((field) => [field.name, { group, field }] as const)));

/** Turns "RADARR_API_KEY is missing" into words that match the page. */
export const readable = (problem: string): string =>
  problem.startsWith('Set up Radarr') ? 'Fill in Radarr, Sonarr, Seerr or HolyArrs'
    : problem.startsWith('Set up a chat app') ? 'Fill in at least one chat app'
      : problem.replace(/\b[A-Z][A-Z_]{4,}\b/g, (name) => {
        const known = FIELDS.get(name);
        return known ? `${known.group.title}: ${known.field.label}` : name;
      });
