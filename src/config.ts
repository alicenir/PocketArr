import type { CloudConfig } from './adapters/cloud.ts';
import type { WahaConfig } from './adapters/waha.ts';
import { readAi, type AiConfig } from './core/vendors.ts';
import { languages } from './lang/index.ts';
import type { ArrConfig } from './library/arr.ts';

export interface Config {
  language: string;
  checkSeconds: number;
  radarr?: ArrConfig;
  sonarr?: ArrConfig;
  seerr?: { url: string; apiKey: string };
  sabnzbd?: { url: string; apiKey: string };
  telegram?: { token: string };
  discord?: { token: string };
  waha?: WahaConfig;
  cloud?: CloudConfig;
  ai?: AiConfig;
}

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Please fix these settings:\n- ${problems.join('\n- ')}`);
    this.problems = problems;
  }
}

export type Env = Record<string, string | undefined>;

/** Reads the settings and explains every mistake at once, by the setting's name. */
export function readConfig(env: Env): Config {
  const problems: string[] = [];
  const get = (name: string) => env[name]?.trim() || undefined;

  const server = (name: string): ArrConfig | undefined => {
    const url = get(`${name}_URL`);
    const apiKey = get(`${name}_API_KEY`);
    if (!url && !apiKey) return undefined;
    if (!url) problems.push(`${name}_URL is missing`);
    else if (!/^https?:\/\//.test(url) || !URL.canParse(url)) problems.push(`${name}_URL must start with http:// or https://`);
    if (!apiKey) problems.push(`${name}_API_KEY is missing`);
    return { url: url ?? '', apiKey: apiKey ?? '', rootFolder: get(`${name}_ROOT_FOLDER`) };
  };

  const radarr = server('RADARR');
  const sonarr = server('SONARR');
  const seerr = server('SEERR');
  const sabnzbd = server('SABNZBD');
  if (!radarr && !sonarr && !seerr) problems.push('Set up Radarr, Sonarr or Seerr, for example RADARR_URL and RADARR_API_KEY');

  const telegramToken = get('TELEGRAM_BOT_TOKEN');
  const discordToken = get('DISCORD_BOT_TOKEN');
  const need = (name: string) => {
    const value = get(name);
    if (!value) problems.push(`${name} is missing`);
    return value ?? '';
  };
  const mode = get('WHATSAPP_MODE')?.toLowerCase();
  if (mode && mode !== 'waha' && mode !== 'cloud') problems.push('WHATSAPP_MODE must be waha or cloud');
  const waha = mode === 'waha' ? { url: need('WAHA_URL'), apiKey: need('WAHA_API_KEY'), session: get('WAHA_SESSION') ?? 'default' } : undefined;
  if (waha?.url && !/^https?:\/\//.test(waha.url)) problems.push('WAHA_URL must start with http:// or https://');
  const templateName = get('WHATSAPP_TEMPLATE');
  const cloud = mode === 'cloud' ? {
    phoneNumberId: need('WHATSAPP_PHONE_NUMBER_ID'),
    accessToken: need('WHATSAPP_ACCESS_TOKEN'),
    verifyToken: need('WHATSAPP_VERIFY_TOKEN'),
    appSecret: need('WHATSAPP_APP_SECRET'),
    template: templateName ? { name: templateName, language: get('WHATSAPP_TEMPLATE_LANGUAGE') ?? 'en' } : undefined,
  } : undefined;
  if (!telegramToken && !discordToken && !mode) problems.push('Set up a chat app, for example with TELEGRAM_BOT_TOKEN, DISCORD_BOT_TOKEN or WHATSAPP_MODE');

  const checkSeconds = Number(get('CHECK_SECONDS') ?? 60);
  if (!(checkSeconds >= 10)) problems.push('CHECK_SECONDS must be a number, 10 or more');

  const language = get('DEFAULT_LANGUAGE') ?? 'en';
  if (!(language in languages)) problems.push(`DEFAULT_LANGUAGE must be one of: ${Object.keys(languages).join(', ')}`);
  // Without a key or a model it is simply off.
  const ai = readAi(get);
  if ('missing' in ai && ai.missing.startsWith('AI_VENDOR')) problems.push(ai.missing);

  if (problems.length) throw new ConfigError(problems);
  return {
    language,
    checkSeconds,
    ...(radarr && { radarr }),
    ...(sonarr && { sonarr }),
    ...(seerr && { seerr }),
    ...(sabnzbd && { sabnzbd }),
    ...(telegramToken && { telegram: { token: telegramToken } }),
    ...(discordToken && { discord: { token: discordToken } }),
    ...(!('missing' in ai) && { ai }),
    ...(waha && { waha }),
    ...(cloud && { cloud }),
  };
}
