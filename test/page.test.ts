import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Web } from '../src/adapters/web.ts';
import { Store } from '../src/core/store.ts';
import { readConfig, type Env } from '../src/config.ts';
import { Page } from '../src/page/page.ts';
import { Runtime } from '../src/runtime.ts';
import { serve } from './fakes.ts';

const PASSWORD = 'a long enough password';
const TOKEN = '123456:secret-token';
const cleanups: (() => unknown)[] = [];

const refuse = () => { throw new Error('401'); };

/** Every outside service on one address. */
async function services() {
  const state = { app: 'Radarr', blocked: false };
  const server = await serve((call) => {
    const { path, headers } = call;
    if (path.endsWith('/system/status')) return headers['x-api-key'] === 'right' ? { appName: state.app, version: '6.0' } : refuse();
    if (path.endsWith('/rootfolder')) return [{ id: 1, path: '/movies' }];
    if (path.endsWith('/qualityprofile')) return [{ id: 1, name: 'HD' }];
    if (path.endsWith('/getMe')) return path.includes(TOKEN) ? { ok: true, result: { id: 1, is_bot: true, first_name: 'B', username: 'my_bot' } } : refuse();
    if (path.endsWith('/getUpdates')) return { ok: true, result: [] };
    if (path.endsWith('/sendMessage')) return state.blocked ? { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } : { ok: true, result: { message_id: 1, date: 0, chat: { id: 5, type: 'private' } } };
    if (path.endsWith('/setMyCommands') || path.endsWith('/deleteWebhook')) return { ok: true, result: true };
    return {};
  });
  cleanups.push(server.close);
  return { ...server, state };
}

async function setup(env: Env = {}, options: { password?: string } = {}) {
  const outside = await services();
  const store = new Store(':memory:');
  const pageWeb = new Web();
  const logs: string[] = [];
  const runtime = new Runtime(store, env, (line) => logs.push(line), outside.url);
  new Page(runtime, pageWeb, { ...options, log: (line) => logs.push(line), hosts: { telegram: outside.url, discord: outside.url } });
  const base = `http://127.0.0.1:${await pageWeb.start(0)}`;
  await runtime.start();
  cleanups.push(async () => { await pageWeb.stop(); await runtime.stop(); store.close(); });
  let cookie = '';
  const ask = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(base + path, body === undefined ? { headers: { cookie, ...headers } } : { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    const text = await response.text();
    return { status: response.status, text, set, headers: response.headers, body: text.startsWith('{') ? JSON.parse(text) : null };
  };
  return { ask, base, logs, store, runtime, outside, code: () => /password: (\w+)/.exec(logs.join('\n'))?.[1] ?? '', signIn: () => ask('/api/enter', { password: PASSWORD }) };
}

afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

describe('signing in to the page', () => {
  it('needs the code from the log for the first password', async () => {
    const p = await setup();
    assert.deepEqual((await p.ask('/api/state')).body, { enter: 'code' });
    assert.equal((await p.ask('/api/enter', { code: 'WRONG', password: PASSWORD })).status, 403);
    assert.equal((await p.ask('/api/enter', { password: PASSWORD })).status, 403);
    assert.equal((await p.ask('/api/enter', { code: p.code(), password: 'short' })).status, 400);
    const done = await p.ask('/api/enter', { code: p.code().toLowerCase(), password: PASSWORD });
    assert.equal(done.status, 200);
    assert.match(done.set!, /HttpOnly; SameSite=Strict/);
    assert.ok((await p.ask('/api/state')).body.groups);
    assert.ok(!JSON.stringify(p.store.setting('page_password', null)).includes(PASSWORD));
  });

  it('does not let the code change the password later', async () => {
    const p = await setup();
    await p.ask('/api/enter', { code: p.code(), password: PASSWORD });
    await p.ask('/api/leave', {});
    assert.equal((await p.ask('/api/enter', { code: p.code(), password: 'another long password' })).status, 403);
    assert.equal((await p.signIn()).status, 200);
  });

  it('uses the password from the settings when there is one', async () => {
    const p = await setup({}, { password: PASSWORD });
    assert.equal(p.code(), '');
    assert.deepEqual((await p.ask('/api/state')).body, { enter: 'password' });
    assert.equal((await p.signIn()).status, 200);
  });

  it('stops guessing after ten wrong tries', async () => {
    const p = await setup({}, { password: PASSWORD });
    for (let i = 0; i < 10; i++) assert.equal((await p.ask('/api/enter', { password: `wrong ${i}` })).status, 403);
    assert.equal((await p.signIn()).status, 429);
  });

  it('answers nothing without signing in, and nothing after signing out', async () => {
    const p = await setup({}, { password: PASSWORD });
    const closed = async () => {
      assert.equal((await p.ask('/api/status')).status, 401);
      for (const path of ['/api/save', '/api/test', '/api/leave']) assert.equal((await p.ask(path, { values: {} })).status, 401, path);
    };
    await closed();
    await p.signIn();
    assert.equal((await p.ask('/api/status')).status, 200);
    await p.ask('/api/leave', {});
    await closed();
  });

  it('refuses requests that another website could send', async () => {
    const p = await setup({}, { password: PASSWORD });
    await p.signIn();
    assert.equal((await p.ask('/api/save', { values: {} }, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await p.ask('/api/save', { values: {} }, { 'Content-Type': 'text/plain' })).status, 405);
    assert.equal((await p.ask('/api/save', { values: {} }, { Origin: p.base })).status, 200);
  });

  it('serves the page with a strict content policy', async () => {
    const p = await setup();
    for (const path of ['/', '/app.js', '/style.css', '/icon.png', '/logo.png']) {
      const got = await p.ask(path);
      assert.equal(got.status, 200);
      assert.match(got.headers.get('content-security-policy')!, /default-src 'none'/);
    }
    assert.equal((await p.ask('/health')).text, 'ok');
    assert.equal((await p.ask('/../../package.json')).status, 404);
  });
});

describe('settings on the page', () => {
  let p: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { p = await setup({}, { password: PASSWORD }); await p.signIn(); });
  const field = (state: any, name: string) => state.groups.flatMap((g: any) => g.fields).find((f: any) => f.name === name);
  const telegram = () => ({ TELEGRAM_BOT_TOKEN: TOKEN });
  const radarr = () => ({ RADARR_URL: p.outside.url, RADARR_API_KEY: 'right' });

  it('saves step by step and starts the bot when enough is filled in', async () => {
    const first = (await p.ask('/api/save', { values: radarr() })).body;
    assert.equal(first.saved, true);
    assert.equal(first.state.running, false);
    assert.deepEqual(first.problems, ['Fill in at least one chat app']);
    const second = (await p.ask('/api/save', { values: telegram() })).body;
    assert.deepEqual(second.problems, []);
    assert.equal(second.state.running, true);
    const status = (await p.ask('/api/status')).body;
    assert.match(status.adminCode, /^\w{8}$/);
    assert.equal(status.services[0].ok, true);
  });

  it('never sends a secret back', async () => {
    const saved = await p.ask('/api/save', { values: { RADARR_URL: p.outside.url, RADARR_API_KEY: 'very-secret' } });
    const state = await p.ask('/api/state');
    const status = await p.ask('/api/status');
    for (const { text } of [saved, state, status]) assert.ok(!text.includes('very-secret'));
    assert.equal(field(state.body, 'RADARR_API_KEY').isSet, true);
    assert.equal(field(state.body, 'RADARR_URL').value, p.outside.url);
  });

  it('keeps a working bot running when new settings are wrong', async () => {
    await p.ask('/api/save', { values: { ...radarr(), ...telegram() } });
    const answer = (await p.ask('/api/save', { values: { RADARR_URL: 'nonsense' } })).body;
    assert.equal(answer.saved, false);
    assert.match(answer.problems[0], /^Radarr: Address must start with/);
    assert.equal(p.runtime.isRunning, true);
    assert.equal(p.runtime.saved().RADARR_URL, p.outside.url);
  });

  it('keeps the same admin code after a restart, so a copied one still works', async () => {
    await p.ask('/api/save', { values: { ...radarr(), ...telegram() } });
    const code = p.runtime.adminCode();
    await p.ask('/api/save', { values: { DEFAULT_LANGUAGE: 'he' } });
    assert.equal(p.runtime.adminCode(), code);
  });

  it('removes a saved secret and ignores unknown settings', async () => {
    await p.ask('/api/save', { values: { ANTHROPIC_API_KEY: 'x', DATA_DIR: '/etc', PAGE_PASSWORD: 'y' } });
    assert.deepEqual(p.runtime.saved(), { ANTHROPIC_API_KEY: 'x' });
    await p.ask('/api/save', { values: { ANTHROPIC_API_KEY: null } });
    assert.deepEqual(p.runtime.saved(), {});
  });

  it('tests settings before they are saved, and explains what is wrong', async () => {
    const test = async (group: string, values: object) => (await p.ask('/api/test', { group, values })).body;
    assert.match((await test('radarr', radarr())).text, /Connected to Radarr 6\.0\. Saves in \/movies/);
    assert.match((await test('radarr', { ...radarr(), RADARR_API_KEY: 'wrong' })).text, /key is wrong/);
    assert.match((await test('radarr', { ...radarr(), RADARR_URL: 'http://127.0.0.1:1' })).text, /No answer from Radarr/);
    assert.match((await test('sonarr', { SONARR_URL: p.outside.url, SONARR_API_KEY: 'right' })).text, /This is Radarr, not Sonarr/);
    assert.deepEqual((await test('telegram', { TELEGRAM_BOT_TOKEN: TOKEN })).link, ['Open the bot', 'https://t.me/my_bot']);
    const wrong = await test('telegram', { TELEGRAM_BOT_TOKEN: '1:nope' });
    assert.equal(wrong.ok, false);
    assert.ok(!wrong.text.includes('nope'));
    assert.deepEqual(p.runtime.saved(), {});
  });
});

it('sends a test message to the admins, or says why not', async () => {
  const p = await setup({}, { password: PASSWORD });
  const test = async (app = 'telegram') => (await p.ask('/api/alert', { app })).body;
  assert.equal((await p.ask('/api/alert', { app: 'telegram' })).status, 401);
  await p.signIn();
  assert.match((await test()).text, /isn't connected here yet: not started/);
  assert.equal((await p.ask('/api/alert', { app: 'other' })).status, 400);
  await p.ask('/api/save', { values: { RADARR_URL: p.outside.url, RADARR_API_KEY: 'right', TELEGRAM_BOT_TOKEN: TOKEN } });
  for (let i = 0; i < 200 && p.runtime.appProblem('telegram'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.match((await test()).text, /no admin yet/);
  const ada = p.store.addUser('Ada', 'admin');
  p.store.addIdentity('discord', '9', ada, null);
  assert.match((await test()).text, /No admin uses the bot in Telegram yet.*\/link/);
  p.store.addIdentity('telegram', '5', ada, '5');
  p.store.addIdentity('telegram', '6', p.store.addUser('Dana', 'user'), '6');
  assert.deepEqual(await test(), { ok: true, text: 'Sent to Ada. Look in your private chat with the bot in Telegram.' });
  const sent = p.outside.calls.filter((c) => c.path.endsWith('/sendMessage'));
  assert.deepEqual(sent.map((c) => String(c.body.chat_id)), ['5'], 'admins only');
  assert.match(sent[0]!.body.text, /This is a test/);
  p.outside.state.blocked = true;
  const no = await test();
  assert.equal(no.ok, false);
  assert.match(no.text, /Ada: .*press Start/);
});

it('has steps for every service, and says why localhost fails', async () => {
  const p = await setup({}, { password: PASSWORD });
  await p.signIn();
  const { groups, hasAdmin } = (await p.ask('/api/state')).body;
  assert.equal(hasAdmin, false);
  for (const g of groups) {
    const lists = g.fields[0].steps ? Object.values(g.fields[0].steps) : g.id === 'language' ? [] : [g.steps];
    for (const steps of lists as string[][]) assert.ok(steps.length >= 3, g.id);
  }
  const { body } = await p.ask('/api/test', { group: 'radarr', values: { RADARR_URL: 'http://localhost:1', RADARR_API_KEY: 'x' } });
  assert.match(body.text, /means PocketArr itself/);
});

it('settings from outside win over the page', async () => {
  const p = await setup({ RADARR_API_KEY: 'right', SONARR_URL: '' }, { password: PASSWORD });
  await p.signIn();
  await p.ask('/api/save', { values: { RADARR_API_KEY: 'other', SONARR_URL: 'http://sonarr' } });
  assert.deepEqual(p.runtime.saved(), { SONARR_URL: 'http://sonarr' });
  assert.equal(p.runtime.settings().RADARR_API_KEY, 'right');
  assert.equal(p.runtime.settings().SONARR_URL, 'http://sonarr');
});

it('forgets WhatsApp when an older database is opened', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pocketarr-')), 'old.db');
  const old = new Store(file);
  // Back to how it was before.
  old.db.exec('CREATE TABLE menus (person_id TEXT PRIMARY KEY, actions TEXT NOT NULL, updated INTEGER NOT NULL); CREATE TABLE seen_messages (id TEXT PRIMARY KEY, at INTEGER NOT NULL); ALTER TABLE requests DROP COLUMN source; DROP TABLE troubles; PRAGMA user_version = 4;');
  const both = old.addUser('Both', 'user');
  old.addIdentity('telegram', '1', both, '1');
  const boss = old.addUser('Boss', 'admin');
  for (const [person, id] of [['2', both], ['3', boss]] as const) old.addIdentity('whatsapp' as 'telegram', person, id, person);
  old.setSetting('config', { RADARR_URL: 'http://radarr', WHATSAPP_MODE: 'cloud', WHATSAPP_ACCESS_TOKEN: 'secret', WAHA_API_KEY: 'secret' });
  old.setSetting('page_password', { salt: 's', hash: 'h' });
  assert.equal(old.admins(), 1);
  old.close();

  const store = new Store(file);
  cleanups.push(() => { store.close(); rmSync(dirname(file), { recursive: true }); });
  assert.deepEqual(store.setting('config', {}), { RADARR_URL: 'http://radarr' });
  assert.deepEqual(store.setting('page_password', {}), { salt: 's', hash: 'h' });
  assert.deepEqual(store.identities(both).map((i) => i.platform), ['telegram']);
  assert.equal(store.users().length, 2);
  assert.equal(store.admins(), 0, 'an admin who can no longer write makes room for a new one');
  // And it gets what newer versions need.
  assert.deepEqual(store.all('SELECT * FROM troubles'), []);
});

it('starts with old WhatsApp settings from a stack that was not changed', () => {
  const config = readConfig({ RADARR_URL: 'http://radarr', RADARR_API_KEY: 'x', TELEGRAM_BOT_TOKEN: TOKEN, WHATSAPP_MODE: 'waha', WAHA_URL: 'http://waha:3000', WAHA_API_KEY: 'x' });
  assert.deepEqual(Object.keys(config).sort(), ['checkSeconds', 'language', 'radarr', 'telegram']);
});

it('stops trying to reach Telegram when it is stopped while connecting', async () => {
  const outside = await serve(() => ({ ok: false, error_code: 502, description: 'Bad Gateway' }));
  const store = new Store(':memory:');
  cleanups.push(outside.close, () => store.close());
  const runtime = new Runtime(store, { RADARR_URL: outside.url, RADARR_API_KEY: 'x', TELEGRAM_BOT_TOKEN: TOKEN }, () => {}, outside.url);
  const tries = () => outside.calls.filter((c) => c.path.endsWith('/getMe')).length;
  await runtime.start();
  for (let i = 0; i < 200 && tries() < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(tries() >= 2);
  await runtime.stop();
  const before = tries();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(tries(), before);
});
