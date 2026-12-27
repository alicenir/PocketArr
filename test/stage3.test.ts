import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { Discord, slashCommands, toMessage } from '../src/adapters/discord.ts';
import { Person, serve, world, type Call } from './fakes.ts';

/** Runs the real Discord library against a pretend Discord. */
describe('Discord', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let api: Awaited<ReturnType<typeof serve>>;
  let gateway: WebSocketServer;
  let socket: WebSocket;
  let discord: Discord;
  let n = 100;
  let seq = 1;
  const message = (over: object = {}) => ({ id: '900', channel_id: '50', content: '', author: { id: '1', username: 'PocketArr', discriminator: '0' }, embeds: [], components: [], attachments: [], mentions: [], mention_roles: [], timestamp: '2026-01-01T00:00:00Z', type: 0, flags: 0, ...over });
  const dispatch = (t: string, d: object) => socket.send(JSON.stringify({ op: 0, t, s: ++seq, d }));
  const until = async (find: () => Call | undefined): Promise<Call> => {
    for (let i = 0; i < 100; i++) { const c = find(); if (c) return c; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out. Calls: ${api.calls.map((c) => `${c.method} ${c.path}`).join(', ')}. Log: ${w.logs.join(' | ')}`);
  };
  const interact = async (person: string, over: object) => {
    const id = String(++n);
    dispatch('INTERACTION_CREATE', { id, application_id: '1', token: `tok${id}`, version: 1, channel_id: '50', channel: { id: '50', type: 0 }, guild_id: '70', context: 0, locale: 'en-US', guild_locale: 'en-US', entitlements: [], authorizing_integration_owners: {}, app_permissions: '0', attachment_size_limit: 1,
      member: { user: { id: person, username: `user${person}`, discriminator: '0', global_name: `User ${person}` }, roles: [], permissions: '0', joined_at: '2026-01-01T00:00:00Z', flags: 0 }, ...over });
    const edit = () => api.calls.find((c) => c.path === `/v10/webhooks/1/tok${id}/messages/%40original` && c.method === 'PATCH');
    const follow = () => api.calls.find((c) => c.path === `/v10/webhooks/1/tok${id}` && c.method === 'POST');
    const answer = await until(() => edit() ?? follow());
    return { body: answer.body, callback: api.calls.find((c) => c.path === `/v10/interactions/${id}/tok${id}/callback`)!.body, isEdit: answer.method === 'PATCH' };

  };
  const command = (person: string, name: string, options: Record<string, string> = {}) =>
    interact(person, { type: 2, data: { id: '5', name, type: 1, options: Object.entries(options).map(([k, value]) => ({ name: k, type: 3, value })) } });
  const press = (person: string, custom_id: string, flags = 0) => interact(person, { type: 3, message: message({ flags }), data: { custom_id, component_type: 2 } });
  const buttonsOf = (body: any): any[] => body.components.flatMap((r: any) => r.components);
  const find = (body: any, label: string) => buttonsOf(body).find((b) => b.label?.includes(label))?.custom_id as string;

  before(async () => {
    w = await world();
    gateway = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((done) => gateway.once('listening', done));
    const url = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    gateway.on('connection', (ws) => {
      socket = ws;
      ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45000 } }));
      ws.on('message', (raw) => {
        const { op } = JSON.parse(String(raw));
        if (op === 1) ws.send(JSON.stringify({ op: 11 }));
        if (op === 2) ws.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { v: 10, user: { id: '1', username: 'PocketArr', discriminator: '0', bot: true }, guilds: [], session_id: 's', resume_gateway_url: url, application: { id: '1', flags: 0 } } }));
      });
    });
    api = await serve(({ path, method, body }) => {
      if (path.endsWith('/gateway/bot')) return { url, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 } };
      if (path.endsWith('/commands')) return body.map((c: object, i: number) => ({ id: String(i + 1), application_id: '1', version: '1', type: 1, ...c }));
      if (path.endsWith('/users/@me/channels')) return { id: '60', type: 1, recipients: [{ id: body.recipient_id, username: 'x', discriminator: '0' }] };
      if (path.endsWith('/typing') || path.endsWith('/callback')) return {};
      if (method !== 'GET') return message();
      return undefined;
    });
    discord = new Discord(w.engine, 'token', { api: api.url, log: (m) => w.logs.push(m) });
    await discord.start();
  });
  after(async () => {
    await discord.stop();
    gateway.close();
    gateway.clients.forEach((c) => c.terminate());
    await api.close();
    await w.close();
  });

  it('registers its commands', () => {
    const { body } = api.calls.find((c) => c.path === '/v10/applications/1/commands')!;
    assert.ok(['movie', 'series', 'join', 'link', 'invite', 'settings', 'quality'].every((name) => body.some((c: any) => c.name === name)));
    assert.ok(slashCommands().every((c) => c.description.length <= 100));
  });

  it('turns strangers away quietly, then shares one profile between Telegram and Discord', async () => {
    const no = await command('7', 'movie', { title: 'Dune' });
    assert.equal(no.callback.data.flags, 64);
    assert.match(no.body.content, /invite code|private chat/);

    await w.admin.act('dq:movie:1');
    const code = /\n\n(\w{8})$/.exec(await w.admin.send('/link'))![1]!;
    const linked = await command('7', 'join', { code });
    assert.match(linked.body.content, /shares your profile, App name admin/);
    assert.equal(linked.callback.data.flags, 64);
    assert.equal(w.store.users().length, 1);
    // The default quality chosen in Telegram is used here.
    const card = await command('7', 'movie', { title: 'Dune' });
    assert.equal(card.body.embeds[0].title, '🎬 Dune (2021)');
    assert.ok(find(card.body, 'HD-1080p'));
  });

  it('searches in public, and only the person who searched can press', async () => {
    await w.join('Dana', '', 'discord');
    w.store.run(`UPDATE identities SET person_id = '8' WHERE person_id = 'Dana'`);
    const card = await command('8', 'movie', { title: "Ocean's" });
    assert.ok(!card.callback.data?.flags);
    assert.equal(card.callback.type, 5);
    const add = find(card.body, 'Request');
    const other = await press('7', add);
    assert.equal(other.isEdit, false);
    assert.equal(other.body.flags, 64);
    assert.match(other.body.content, /belongs to someone else/);

    const quality = await press('8', add);
    assert.equal(quality.callback.type, 6);
    assert.match(quality.body.embeds[0].description, /Which quality/);
    await press('8', find(quality.body, '1080p'));
    const done = await press('8', add.replace(':add', ':keep:1'));
    assert.match(done.body.embeds[0].description, /asked the admin/);
    assert.ok(done.body.embeds[0].image.url, 'the poster stays');
    assert.deepEqual(done.body.components, []);

    // The alert reaches Dana in a private message.
    await w.admin.act('r:1:ok');
    w.radarr.state.movies.forEach((m) => { m.hasFile = true; });
    await w.engine.requests.check();
    await w.engine.outbox.flush();
    const dm = await until(() => api.calls.find((c) => c.path === '/v10/channels/60/messages' && /is ready to watch!/.test(JSON.stringify(c.body))));
    assert.match(dm.body.embeds[0].description, /Ocean's Eleven/);
  });

  it('answers plain words in a private message', async () => {
    dispatch('MESSAGE_CREATE', message({ id: '901', channel_id: '61', content: 'Severance', author: { id: '7', username: 'x', discriminator: '0' }, channel_type: 1 }));
    const sent = await until(() => api.calls.find((c) => c.path === '/v10/channels/61/messages'));
    assert.equal(sent.body.embeds[0].title, '📺 Severance (2022)');
  });

  it('fits long season lists and long people lists', async () => {
    const p = new Person(w.engine, 'admin');
    await p.send('/series Long');
    await p.press('Seasons');
    const seasons = toMessage(p.view!).components.map((r) => r.toJSON() as any);
    assert.ok(seasons.length <= 5 && seasons.every((r) => r.components.length <= 5));
    assert.equal(seasons.flatMap((r) => r.components).length, p.labels().length);
    const many = toMessage({ text: 'x', buttons: Array.from({ length: 60 }, (_, i) => [{ label: `P${i}`, action: `p:${i}` }]) }).components.map((r) => r.toJSON() as any);
    assert.equal(many.flatMap((r: any) => r.components[0].options).length, 60);
  });

  it('never lets a title or name format or mention', () => {
    const m = toMessage({ text: '**x** @everyone' });
    assert.equal(m.content, '\\*\\*x\\*\\* @everyone');
    assert.deepEqual(m.allowedMentions, { parse: [] });
  });

  it('lets a person link WhatsApp or Telegram only when it has no profile yet', async () => {
    const code = /\n\n(\w{8})$/.exec(await w.admin.send('/link'))![1]!;
    const taken = await command('8', 'join', { code });
    assert.match(taken.body.content, /already has a profile/);
    assert.equal(w.store.findUser('discord', '8')!.name, 'Dana');
  });
});
