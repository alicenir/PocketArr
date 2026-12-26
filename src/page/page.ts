import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Web, WebRequest, WebResponse } from '../adapters/web.ts';
import type { Env } from '../config.ts';
import { randomCode } from '../core/store.ts';
import { readAi } from '../core/vendors.ts';
import type { AppName, Runtime } from '../runtime.ts';
import { FIELDS, GROUPS, readable, type Group } from './fields.ts';
import { HOSTS, models, probe, type Hosts, type Result } from './probe.ts';

const HOUR = 3_600_000;
const SIGNED_IN = 12 * HOUR;
const MAX_WRONG = 10;
const FRESH = 15_000;
const COOKIE = 'pocketarr';

const SAFE = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): WebResponse => ({ status, text: JSON.stringify(body), type: 'application/json', headers: { ...SAFE, ...headers } });
const hash = (password: string, salt: string) => scryptSync(password, salt, 32);

export interface PageOptions { password?: string | undefined; log: (message: string) => void; hosts?: Hosts }

/** The setup and status page. Everything except the sign-in itself needs a password. */
export class Page {
  readonly #runtime: Runtime;
  readonly #fixedPassword: string | undefined;
  readonly #hosts: Hosts;
  readonly #sessions = new Map<string, number>();
  #wrong: number[] = [];
  readonly #checked = new Map<string, { at: number; key: string; result: Promise<Result> }>();
  /** Proves that the first visitor can read the log. null once there is a password. */
  readonly #firstCode: string | null;

  constructor(runtime: Runtime, web: Web, options: PageOptions) {
    this.#runtime = runtime;
    this.#fixedPassword = options.password?.trim() || undefined;
    this.#hosts = options.hosts ?? HOSTS;
    this.#firstCode = this.#hasPassword() ? null : randomCode(8);
    if (this.#firstCode) options.log(`Open the setup page (port 8485) and enter this code to choose a password: ${this.#firstCode}`);

    const file = (name: string, type: string) => {
      const text = readFileSync(new URL(name, import.meta.url));
      return () => ({ status: 200, text, type, headers: SAFE });
    };
    web.routes.set('/', file('index.html', 'text/html; charset=utf-8'));
    web.routes.set('/app.js', file('app.js', 'text/javascript; charset=utf-8'));
    web.routes.set('/style.css', file('style.css', 'text/css; charset=utf-8'));
    web.routes.set('/icon.png', file('icon.png', 'image/png'));
    web.routes.set('/logo.png', file('logo.png', 'image/png'));
    web.routes.set('/api/state', (r) => (this.#isIn(r) ? json(this.#state()) : json({ enter: this.#hasPassword() ? 'password' : 'code' })));
    web.routes.set('/api/enter', (r) => this.#post(r, (body) => this.#enter(body)));
    web.routes.set('/api/leave', (r) => this.#inside(r, 'POST', () => {
      this.#sessions.delete(this.#cookie(r));
      return json({}, 200, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0` });
    }));
    web.routes.set('/api/status', (r) => this.#inside(r, 'GET', async () => json(await this.#status())));
    web.routes.set('/api/test', (r) => this.#inside(r, 'POST', async (body) => json(await probe(String(body.group), this.#runtime.settings(this.#merged(body.values)), this.#hosts, true))));
    web.routes.set('/api/models', (r) => this.#inside(r, 'POST', async (body) => json(await models(this.#runtime.settings(this.#merged(body.values)), this.#hosts))));
    web.routes.set('/api/save', (r) => this.#inside(r, 'POST', async (body) => {
      const { saved, problems } = await this.#runtime.save(this.#changes(body.values));
      this.#checked.clear();
      return json({ saved, problems: problems.map(readable), state: this.#state() });
    }));
    web.routes.set('/api/qr', (r) => this.#inside(r, 'GET', () => this.#qr()));
    web.routes.set('/api/new-qr', (r) => this.#inside(r, 'POST', () => this.#newQr()));
  }

  // Signing in

  #hasPassword(): boolean { return !!this.#fixedPassword || !!this.#runtime.store.setting<object | null>('page_password', null); }

  #matches(password: string): boolean {
    const salt = 'compare';
    if (this.#fixedPassword) return timingSafeEqual(hash(password, salt), hash(this.#fixedPassword, salt));
    const saved = this.#runtime.store.setting<{ salt: string; hash: string } | null>('page_password', null);
    return !!saved && timingSafeEqual(hash(password, saved.salt), Buffer.from(saved.hash, 'hex'));
  }

  #enter(body: any): WebResponse {
    const password = String(body.password ?? '').slice(0, 200);
    this.#wrong = this.#wrong.filter((at) => at > Date.now() - HOUR / 4);
    if (this.#wrong.length >= MAX_WRONG) return json({ error: 'Too many wrong tries. Wait 15 minutes.' }, 429);
    if (!this.#hasPassword()) {
      if (String(body.code ?? '').replace(/[\s-]/g, '').toUpperCase() !== this.#firstCode) return this.#refuse("This code isn't right. Look for the newest one in PocketArr's log.");
      if (password.length < 10) return json({ error: 'Choose a password with at least 10 characters.' }, 400);
      const salt = randomBytes(16).toString('hex');
      this.#runtime.store.setSetting('page_password', { salt, hash: hash(password, salt).toString('hex') });
    } else if (!this.#matches(password)) {
      return this.#refuse("This password isn't right.");
    }
    const id = randomBytes(32).toString('hex');
    for (const [old, until] of this.#sessions) if (until < Date.now()) this.#sessions.delete(old);
    this.#sessions.set(id, Date.now() + SIGNED_IN);
    return json({}, 200, { 'Set-Cookie': `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SIGNED_IN / 1000}` });
  }

  #refuse(error: string): WebResponse {
    this.#wrong.push(Date.now());
    return json({ error }, 403);
  }

  #cookie(request: WebRequest): string { return new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`).exec(request.headers.cookie ?? '')?.[1] ?? ''; }
  #isIn(request: WebRequest): boolean { return (this.#sessions.get(this.#cookie(request)) ?? 0) > Date.now(); }

  async #inside(request: WebRequest, method: 'GET' | 'POST', work: (body: any) => WebResponse | Promise<WebResponse>): Promise<WebResponse> {
    if (!this.#isIn(request)) return json({ error: 'Please sign in again.' }, 401);
    if (method === 'POST') return this.#post(request, work);
    return request.method === 'GET' ? work(null) : json({ error: 'Not allowed.' }, 405);
  }

  /** Other websites can't send JSON here without the browser asking first, and we never say yes. */
  async #post(request: WebRequest, work: (body: any) => WebResponse | Promise<WebResponse>): Promise<WebResponse> {
    if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) return json({ error: 'Not allowed.' }, 405);
    const { origin, host } = request.headers;
    if (origin && URL.parse(origin)?.host !== host) return json({ error: 'Not allowed.' }, 403);
    const body = JSON.parse(request.body.toString()) as unknown;
    return typeof body === 'object' && body ? work(body) : json({ error: 'Not allowed.' }, 400);
  }

  // Settings

  /** Only fields we know. Text is saved, null forgets the saved value. */
  #changes(values: unknown): Record<string, string | null> {
    const changes: Record<string, string | null> = {};
    for (const [name, value] of Object.entries((values ?? {}) as Record<string, unknown>)) {
      if (!FIELDS.has(name) || (value !== null && typeof value !== 'string')) continue;
      changes[name] = value?.trim().slice(0, 1000) || null;
    }
    return changes;
  }

  #merged(values: unknown): Record<string, string> {
    const all: Record<string, string | null> = { ...this.#runtime.saved(), ...this.#changes(values) };
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== null));
  }

  #state() {
    const settings = this.#runtime.settings();
    return {
      running: this.#runtime.isRunning,
      hasAdmin: this.#runtime.store.admins() > 0,
      problems: this.#runtime.problems.map(readable),
      groups: GROUPS.map((group) => ({
        ...group,
        isUsed: this.#isUsed(group, settings),
        fields: group.fields.map((field) => ({
          ...field,
          isSet: !!settings[field.name],
          // Secrets go in but never come out.
          value: field.secret ? '' : settings[field.name] ?? '',
          fixed: this.#runtime.isFixed(field.name),
        })),
      })),
    };
  }

  #isUsed(group: Group, settings: Env): boolean {
    if (group.id === 'whatsapp') return !!settings.WHATSAPP_MODE;
    if (group.id === 'ai') return !('missing' in readAi((name) => settings[name]?.trim() || undefined));
    return group.fields.some((f) => f.secret && !!settings[f.name]);
  }

  // Status

  async #status() {
    const settings = this.#runtime.settings();
    const used = GROUPS.filter((g) => g.canTest && this.#isUsed(g, settings));
    const services = await Promise.all(used.map(async (group) => {
      const result = await this.#look(group.id, group.fields.map((f) => settings[f.name] ?? '').join('\n'));
      const problem = result.ok && group.section === 'chat' ? this.#runtime.appProblem(group.id as AppName) : null;
      return { id: group.id, title: group.title, ...result, ...(problem === 'connecting' ? { ok: false, waiting: true, text: 'Connecting…' } : problem ? { ok: false, text: `The bot isn't answering here yet: ${problem}` } : {}) };
    }));
    return { running: this.#runtime.isRunning, services, adminCode: this.#runtime.adminCode() };
  }

  /** Several open pages must not mean several times the traffic. */
  #look(group: string, key: string): Promise<Result> {
    const known = this.#checked.get(group);
    if (known && known.key === key && known.at > Date.now() - FRESH) return known.result;
    const result = probe(group, this.#runtime.settings(), this.#hosts);
    this.#checked.set(group, { at: Date.now(), key, result });
    return result;
  }

  #waha(path: (session: string) => string, method = 'GET'): Promise<Response | null> {
    const { WAHA_URL: url, WAHA_API_KEY: key, WAHA_SESSION: session } = this.#runtime.settings();
    if (!url || !key) return Promise.resolve(null);
    return fetch(url.replace(/\/+$/, '') + path(encodeURIComponent(session?.trim() || 'default')), { method, headers: { 'X-Api-Key': key, Accept: 'image/png' }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  }

  /** WAHA stops making codes after a few minutes. Starting its session again gives new ones. */
  async #newQr(): Promise<WebResponse> {
    const response = await this.#waha((session) => `/api/sessions/${session}/restart`, 'POST');
    this.#checked.delete('whatsapp');
    return response?.ok ? json({}) : json({ error: 'WAHA did not start again. Look at its log.' }, 502);
  }

  async #qr(): Promise<WebResponse> {
    const response = await this.#waha((session) => `/api/${session}/auth/qr`);
    if (!response?.ok || !response.headers.get('content-type')?.startsWith('image/png')) return { status: 404, headers: SAFE };
    return { status: 200, text: Buffer.from(await response.arrayBuffer()), type: 'image/png', headers: SAFE };
  }
}
