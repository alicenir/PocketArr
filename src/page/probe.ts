import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../config.ts';
import { Arr } from '../library/arr.ts';
import { Sabnzbd } from '../library/sabnzbd.ts';
import { SeerrLibrary } from '../library/seerr.ts';

export interface Result { ok: boolean; text: string; link?: [label: string, url: string]; qr?: boolean; expired?: boolean }

/** Other addresses for the tests. */
export interface Hosts { telegram: string; discord: string; meta: string; anthropic?: string }
export const HOSTS: Hosts = { telegram: 'https://api.telegram.org', discord: 'https://discord.com/api', meta: 'https://graph.facebook.com/v23.0' };

const no = (text: string): Result => ({ ok: false, text });

async function getJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

/** Explains a failure without repeating the address, which can hold a token. */
function explain(error: unknown, name: string, url: string): string {
  const { message } = error as Error;
  if (/answered 401|answered 403/.test(message)) return `${name} answered, but the key is wrong.`;
  if (/not JSON/.test(message)) return `Something answered, but it isn't ${name}. Check the address.`;
  if (/answered (\d+)/.test(message)) return `${name} answered with error ${/answered (\d+)/.exec(message)![1]}. Check the address.`;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(url)) return `No answer from ${name}. In Docker, “localhost” means PocketArr itself. Use host.docker.internal, or the computer's address on your network.`;
  return `No answer from ${name}. Check the address and the port, and that ${name} is running.`;
}

const CHECKS: Record<string, (get: (name: string) => string, hosts: Hosts) => Promise<Result>> = {
  radarr: (get) => arr('movie', 'Radarr', get),
  sonarr: (get) => arr('series', 'Sonarr', get),

  async seerr(get) {
    if (!get('SEERR_URL') || !get('SEERR_API_KEY')) return no('Fill in the address and the key first.');
    try {
      const library = new SeerrLibrary({ url: get('SEERR_URL'), apiKey: get('SEERR_API_KEY') });
      const found = await Promise.all(library.kinds().map((kind) => library.qualities(kind)));
      return found.some((q) => q.length) ? { ok: true, text: 'Connected to Seerr.' } : no('Connected, but Seerr has no Radarr or Sonarr set up.');
    } catch (error) {
      return no(explain(error, 'Seerr', get('SEERR_URL')));
    }
  },

  async sabnzbd(get) {
    if (!get('SABNZBD_URL') || !get('SABNZBD_API_KEY')) return no('Fill in the address and the key first.');
    try {
      const sabnzbd = new Sabnzbd({ url: get('SABNZBD_URL'), apiKey: get('SABNZBD_API_KEY') });
      await sabnzbd.queue();
      return { ok: true, text: `Connected to SABnzbd ${await sabnzbd.version()}.` };
    } catch (error) {
      if (/refuses this host name/.test((error as Error).message)) return no("SABnzbd doesn't accept this name as an address. Use the computer's number on your network, such as http://192.168.1.50:8080.");
      return no(explain(error, 'SABnzbd', get('SABNZBD_URL')));
    }
  },

  async telegram(get, hosts) {
    if (!get('TELEGRAM_BOT_TOKEN')) return no('Fill in the token first.');
    const { status, body } = await getJson(`${hosts.telegram}/bot${encodeURIComponent(get('TELEGRAM_BOT_TOKEN')).replace('%3A', ':')}/getMe`);
    if (!body.ok) return no(status === 401 || status === 404 ? "Telegram doesn't know this token. Copy it again from @BotFather." : `Telegram answered with error ${status}.`);
    return { ok: true, text: `Connected as @${body.result.username}.`, link: ['Open the bot', `https://t.me/${body.result.username}`] };
  },

  async discord(get, hosts) {
    if (!get('DISCORD_BOT_TOKEN')) return no('Fill in the token first.');
    const { status, body } = await getJson(`${hosts.discord}/v10/applications/@me`, { Authorization: `Bot ${get('DISCORD_BOT_TOKEN')}` });
    if (status !== 200) return no(status === 401 ? "Discord doesn't know this token. Press Reset Token on the Bot page and copy the new one." : `Discord answered with error ${status}.`);
    // Send Messages and Embed Links.
    const query = new URLSearchParams({ client_id: String(body.id), scope: 'bot applications.commands', permissions: '18432' });
    return { ok: true, text: `Connected as ${body.name}.`, link: ['Add it to your server', `https://discord.com/oauth2/authorize?${query}`] };
  },

  async whatsapp(get, hosts) {
    if (get('WHATSAPP_MODE') === 'cloud') {
      if (!get('WHATSAPP_PHONE_NUMBER_ID') || !get('WHATSAPP_ACCESS_TOKEN')) return no('Fill in the phone number ID and the access token first.');
      const { status, body } = await getJson(`${hosts.meta}/${encodeURIComponent(get('WHATSAPP_PHONE_NUMBER_ID'))}?fields=display_phone_number`, { Authorization: `Bearer ${get('WHATSAPP_ACCESS_TOKEN')}` });
      if (status !== 200) return no(`Meta answered with error ${status}. Check the phone number ID, and whether the token has expired.`);
      return { ok: true, text: `Meta accepts the token for ${body.display_phone_number}. Whether messages arrive depends on the webhook, so send one to be sure.` };
    }
    if (get('WHATSAPP_MODE') !== 'waha') return no('Choose how to connect first.');
    if (!get('WAHA_URL') || !get('WAHA_API_KEY')) return no('Fill in the address and the key first.');
    const { status, body } = await getJson(`${get('WAHA_URL').replace(/\/+$/, '')}/api/sessions/${encodeURIComponent(get('WAHA_SESSION') || 'default')}`, { 'X-Api-Key': get('WAHA_API_KEY') });
    if (status === 401 || status === 403) return no('WAHA answered, but the key is wrong.');
    if (status !== 200) return no(`WAHA answered with error ${status}. Its session may not be started yet.`);
    if (body.status === 'WORKING') return { ok: true, text: 'Connected to the phone.' };
    if (body.status === 'SCAN_QR_CODE') return { ok: false, text: 'Scan this code with the spare phone: WhatsApp → Linked devices → Link a device.', qr: true };
    if (body.status === 'FAILED' || body.status === 'STOPPED') return { ok: false, text: 'The phone is not linked, and the last QR code ran out.', expired: true };
    return no(`WAHA is busy (${String(body.status).toLowerCase()}). Try again in a moment.`);
  },

  async ai(get, hosts) {
    if (!get('ANTHROPIC_API_KEY')) return no('Fill in the key first.');
    const client = new Anthropic({ apiKey: get('ANTHROPIC_API_KEY'), timeout: 10_000, maxRetries: 0, ...(hosts.anthropic ? { baseURL: hosts.anthropic } : {}) });
    try {
      // Costs nothing.
      const model = await client.models.retrieve(get('AI_MODEL') || 'claude-opus-5-6');
      return { ok: true, text: `Connected. Uses ${model.display_name}.` };
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) return no("Anthropic doesn't know this key.");
      if (error instanceof Anthropic.NotFoundError) return no('This key works, but there is no model with that name.');
      return no('No answer from Anthropic. Try again later.');
    }
  },
};

async function arr(kind: 'movie' | 'series', name: string, get: (name: string) => string): Promise<Result> {
  const prefix = name.toUpperCase();
  if (!get(`${prefix}_URL`) || !get(`${prefix}_API_KEY`)) return no('Fill in the address and the key first.');
  try {
    const found = await new Arr(kind, { url: get(`${prefix}_URL`), apiKey: get(`${prefix}_API_KEY`), rootFolder: get(`${prefix}_ROOT_FOLDER`) || undefined }).about();
    if (found.name === '?') return no(`Something answered, but it isn't ${name}. Check the address.`);
    if (found.name !== name) return no(`This is ${found.name}, not ${name}. The addresses may be swapped.`);
    if (!found.folder) return no(`Connected, but ${name} has no root folder yet. Add one in its settings.`);
    return { ok: true, text: `Connected to ${name} ${found.version}. Saves in ${found.folder}.` };
  } catch (error) {
    return no(explain(error, name, get(`${prefix}_URL`)));
  }
}

const NAMES: Record<string, string> = { telegram: 'Telegram', discord: 'Discord', whatsapp: 'WhatsApp' };

/** Really connects, with settings that may not be saved yet. */
export async function probe(group: string, settings: Env, hosts: Hosts = HOSTS): Promise<Result> {
  const check = CHECKS[group];
  if (!check) return no('There is nothing to test here.');
  try {
    return await check((name) => settings[name]?.trim() ?? '', hosts);
  } catch {
    return no(`No answer from ${NAMES[group] ?? 'the server'}. Check the address and the internet connection.`);
  }
}
