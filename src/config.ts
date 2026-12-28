import { readAi, type AiConfig } from './core/vendors.ts';
import { languages } from './lang/index.ts';
import type { ArrConfig } from './library/arr.ts';

export interface Config {
  language: string;
  checkSeconds: number;
  /** Radarr and Sonarr, or HolyArrs in their place. */
  radarr?: ArrConfig;
  sonarr?: ArrConfig;
  seerr?: { url: string; apiKey: string };
  sabnzbd?: { url: string; apiKey: string };
  telegram?: { token: string };
  discord?: { token: string };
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

/** HolyArrs in the place of Radarr and Sonarr, as far as there is a key for each. */
export function readHolyarrs(get: (name: string) => string | undefined): { movie?: ArrConfig; series?: ArrConfig } {
  // People may copy the address with the ending that is meant for other apps.
  const base = (get('HOLYARRS_URL') ?? '').replace(/\/+$/, '').replace(/\/(radarr|sonarr)$/i, '');
  const side = (path: string, name: string): ArrConfig | undefined => {
    const apiKey = get(`HOLYARRS_${name}_KEY`);
    return apiKey ? { url: `${base}/${path}`, apiKey, rootFolder: get(`HOLYARRS_${name}_FOLDER`), holyarrs: true } : undefined;
  };
  const [movie, series] = [side('radarr', 'MOVIES'), side('sonarr', 'SHOWS')];
  return { ...(movie && { movie }), ...(series && { series }) };
}

/** Reads the settings and explains every mistake at once, by the setting's name. */
export function readConfig(env: Env): Config {
  const problems: string[] = [];
  const get = (name: string) => env[name]?.trim() || undefined;

  const checkUrl = (name: string, url: string | undefined): void => {
    if (!url) problems.push(`${name}_URL is missing`);
    else if (!/^https?:\/\//.test(url) || !URL.canParse(url)) problems.push(`${name}_URL must start with http:// or https://`);
  };
  const server = (name: string): ArrConfig | undefined => {
    const url = get(`${name}_URL`);
    const apiKey = get(`${name}_API_KEY`);
    if (!url && !apiKey) return undefined;
    checkUrl(name, url);
    if (!apiKey) problems.push(`${name}_API_KEY is missing`);
    return { url: url ?? '', apiKey: apiKey ?? '', rootFolder: get(`${name}_ROOT_FOLDER`) };
  };

  const holy = readHolyarrs(get);
  if (get('HOLYARRS_URL') || holy.movie || holy.series) {
    checkUrl('HOLYARRS', get('HOLYARRS_URL'));
    if (!holy.movie && !holy.series) problems.push('HOLYARRS_MOVIES_KEY or HOLYARRS_SHOWS_KEY is missing');
  }
  const [oldRadarr, oldSonarr, oldSeerr] = [server('RADARR'), server('SONARR'), server('SEERR')];
  const radarr = holy.movie ?? oldRadarr;
  const sonarr = holy.series ?? oldSonarr;
  // Seerr would send the requests to the old servers.
  const seerr = holy.movie || holy.series ? undefined : oldSeerr;
  const sabnzbd = server('SABNZBD');
  if (!radarr && !sonarr && !seerr) problems.push('Set up Radarr, Sonarr, Seerr or HolyArrs, for example RADARR_URL and RADARR_API_KEY');

  const telegramToken = get('TELEGRAM_BOT_TOKEN');
  const discordToken = get('DISCORD_BOT_TOKEN');
  if (!telegramToken && !discordToken) problems.push('Set up a chat app, for example with TELEGRAM_BOT_TOKEN or DISCORD_BOT_TOKEN');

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
  };
}
