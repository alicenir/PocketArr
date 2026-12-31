import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { WebSocketServer, type WebSocket } from 'ws';
import { Discord, slashCommands, toMessage } from '../src/adapters/discord.ts';
import type { View } from '../src/core/types.ts';
import { languages } from '../src/lang/index.ts';
import { Person, serve, world, type Call } from './fakes.ts';

/** As long as real ones, because the library recognises them by that. */
const CHANNEL = '1200000000000000062';
const MESSAGE = '1200000000000000900';

/** Runs the real Discord library against a pretend Discord. */
describe('Discord', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let api: Awaited<ReturnType<typeof serve>>;
  let gateway: WebSocketServer;
  let socket: WebSocket;
  let discord: Discord;
  let n = 100;
  let seq = 1;
  let noFiles = false;
  let gone = false;
  let slow = false;
  let flags = 1 << 19;
  let intents = 0;
  const message = (over: object = {}) => ({ id: '900', channel_id: '50', content: '', author: { id: '1', username: 'PocketArr', discriminator: '0' }, embeds: [], components: [], attachments: [], mentions: [], mention_roles: [], timestamp: '2026-01-01T00:00:00Z', type: 0, flags: 0, ...over });
  const dispatch = (t: string, d: object) => socket.send(JSON.stringify({ op: 0, t, s: ++seq, d }));
  const until = async (find: () => Call | undefined): Promise<Call> => {
    for (let i = 0; i < 100; i++) { const c = find(); if (c) return c; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out. Calls: ${api.calls.map((c) => `${c.method} ${c.path}`).join(', ')}. Log: ${w.logs.join(' | ')}`);
  };
  /** With a picture along, the words are one part of a form. */
  const bodyOf = ({ body }: Call): any => (typeof body === 'string' ? JSON.parse(/name="payload_json"\r\n(?:.+\r\n)*\r\n(.*)\r\n/.exec(body)![1]!) : body);
  const interact = async (person: string, over: object) => {
    const id = String(++n);
    dispatch('INTERACTION_CREATE', { id, application_id: '1', token: `tok${id}`, version: 1, channel_id: '50', channel: { id: '50', type: 0 }, guild_id: '70', context: 0, locale: 'en-US', guild_locale: 'en-US', entitlements: [], authorizing_integration_owners: {}, app_permissions: '0', attachment_size_limit: 1,
      member: { user: { id: person, username: `user${person}`, discriminator: '0', global_name: `User ${person}` }, roles: [], permissions: '0', joined_at: '2026-01-01T00:00:00Z', flags: 0 }, ...over });
    const edit = () => api.calls.find((c) => c.path === `/v10/webhooks/1/tok${id}/messages/%40original` && c.method === 'PATCH');
    const follow = () => api.calls.find((c) => c.path === `/v10/webhooks/1/tok${id}` && c.method === 'POST');
    const answer = await until(() => edit() ?? follow());
    return { body: bodyOf(answer), raw: answer.body, callback: api.calls.find((c) => c.path === `/v10/interactions/${id}/tok${id}/callback`)!.body, isEdit: answer.method === 'PATCH' };

  };
  const command = (person: string, name: string, options: Record<string, string> = {}) =>
    interact(person, { type: 2, data: { id: '5', name, type: 1, options: Object.entries(options).map(([k, value]) => ({ name: k, type: 3, value })) } });
  const press = (person: string, custom_id: string, flags = 0) => interact(person, { type: 3, message: message({ flags: flags | (1 << 15) }), data: { custom_id, component_type: 2 } });
  /** What is inside the card: 1 is a row of buttons, 10 is words, 12 is a picture. */
  const partsOf = (body: any, type: number): any[] => body.components[0].components.filter((c: any) => c.type === type);
  const buttonsOf = (body: any): any[] => partsOf(body, 1).flatMap((r) => r.components);
  const wordsOf = (body: any): string => partsOf(body, 10).map((c) => c.content).join('\n');
  const pictureOf = (body: any): string | undefined => partsOf(body, 12)[0]?.items[0].media.url;
  const find = (body: any, label: string) => buttonsOf(body).find((b) => b.label?.includes(label))?.custom_id as string;

  const json = (view: View): any => JSON.parse(JSON.stringify(toMessage(view)));

  before(async () => {
    w = await world();
    gateway = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((done) => gateway.once('listening', done));
    const url = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    gateway.on('connection', (ws) => {
      socket = ws;
      ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45000 } }));
      ws.on('message', (raw) => {
        const { op, d } = JSON.parse(String(raw));
        if (op === 2) intents = d.intents;
        if (op === 1) ws.send(JSON.stringify({ op: 11 }));
        if (op === 2) ws.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { v: 10, user: { id: '1', username: 'PocketArr', discriminator: '0', bot: true }, guilds: [], session_id: 's', resume_gateway_url: url, application: { id: '1', flags: 0 } } }));
      });
    });
    api = await serve(({ path, method, body }) => {
      if (path.endsWith('/applications/@me') || path.endsWith('/applications/%40me')) return { id: '1', flags };
      if (path.endsWith('/gateway/bot')) return { url, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 } };
      if (path.endsWith('/commands')) return body.map((c: object, i: number) => ({ id: String(i + 1), application_id: '1', version: '1', type: 1, ...c }));
      if (path.endsWith('/users/@me/channels')) return { id: '60', type: 1, recipients: [{ id: body.recipient_id, username: 'x', discriminator: '0' }] };
      if (path.endsWith('/typing') || path.endsWith('/callback')) return {};
      const channel = /\/channels\/(\d+)/.exec(path)?.[1];
      if (channel === '63') throw Object.assign(new Error('403'), { body: { code: 50001, message: 'Missing Access' } });
      if (gone && channel && method === 'PATCH') throw Object.assign(new Error('404'), { body: { code: 10008, message: 'Unknown Message' } });
      if (slow && channel && method === 'PATCH') throw Object.assign(new Error('429'), { body: { code: 30046, message: 'slow down', retry_after: 600, global: false } });
      if (method === 'GET' && channel && path.endsWith(channel)) return { id: channel, type: 1, recipients: [{ id: '7', username: 'x', discriminator: '0' }] };
      if (noFiles && typeof body === 'string') throw Object.assign(new Error('403'), { body: { code: 50013, message: 'Missing Permissions' } });
      if (method !== 'GET') return message(channel ? { channel_id: channel, ...(channel.length > 9 ? { id: MESSAGE } : {}) } : {});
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
    assert.match(wordsOf(no.body), /type \/join|private chat/i);

    await w.admin.act('dq:movie:1');
    const code = /\n\n(\w{8})$/.exec(await w.admin.send('/link'))![1]!;
    const linked = await command('7', 'join', { code });
    assert.match(wordsOf(linked.body), /shares your profile, App name admin/);
    assert.equal(linked.callback.data.flags, 64);
    assert.equal(w.store.users().length, 1);
    // The default quality chosen in Telegram is used here.
    const card = await command('7', 'movie', { title: 'Dune' });
    assert.match(wordsOf(card.body), /^## 🎬 Dune \(2021\)/);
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
    assert.match(wordsOf(quality.body), /Which quality/);
    await press('8', find(quality.body, '1080p'));
    const done = await press('8', add.replace(':add', ':keep:1'));
    assert.match(wordsOf(done.body), /asked the admin/);
    assert.ok(pictureOf(done.body), 'the poster stays');
    assert.deepEqual(buttonsOf(done.body), []);

    // The alert reaches Dana in a private message.
    await w.admin.act('r:1:ok');
    w.radarr.state.movies.forEach((m) => { m.hasFile = true; });
    await w.engine.requests.check();
    await w.engine.outbox.flush();
    const dm = await until(() => api.calls.find((c) => c.path === '/v10/channels/60/messages' && /is ready to watch!/.test(JSON.stringify(c.body))));
    assert.match(wordsOf(bodyOf(dm)), /Ocean's Eleven/);
  });

  it('shows what was asked for, and a red Remove button for those who may', async () => {
    const card = await command('7', 'movie', { title: "Ocean's" });
    assert.equal(card.body.flags & (1 << 15), 1 << 15);
    assert.equal(card.body.components[0].accent_color, 0x23a55a);
    w.radarr.state.movies.forEach((m) => { m.hasFile = false; });
    const waiting = await command('7', 'movie', { title: "Ocean's" });
    w.radarr.state.movies.forEach((m) => { m.hasFile = true; });
    assert.equal(waiting.body.components[0].accent_color, 0xf0b232);
    assert.match(wordsOf(waiting.body), /Asked for, not ready yet/);
    const looks = Object.fromEntries(buttonsOf(waiting.body).map((b) => [b.label, b.style]));
    assert.deepEqual(looks, { 'Tell me when it is ready': 1, 'More Info': 5, Remove: 4, Cancel: 2 });
    const dana = await command('8', 'movie', { title: "Ocean's" });
    assert.equal(find(dana.body, 'Remove'), undefined);
  });

  it('draws the card, and keeps the drawing when only the words change', async () => {
    const real = globalThis.fetch;
    const poster = await sharp({ create: { width: 500, height: 750, channels: 3, background: '#e02020' } }).jpeg().toBuffer();
    globalThis.fetch = (async (url: any, init: any) => (String(url).startsWith('https://image.example/') ? new Response(new Uint8Array(poster)) : real(url, init))) as typeof fetch;
    try {
      const card = await command('7', 'movie', { title: 'Dune' });
      assert.equal(pictureOf(card.body), 'attachment://pocketarr.jpg');
      assert.match(card.raw, /filename="pocketarr.jpg"/);
      assert.equal(wordsOf(card.body), 'Spice & <sand>.', 'the picture says the rest');
      assert.deepEqual(partsOf(card.body, 1).map((r) => r.components.map((b: any) => b.label)), [['Request Movie', 'Watch Trailer', 'More Info'], ['Quality: HD-1080p', 'More results (1)', 'Cancel']]);
      const quality = await press('7', find(card.body, 'Quality'));
      assert.equal(pictureOf(quality.body), 'attachment://pocketarr.jpg');
      assert.match(quality.raw, /filename="pocketarr.jpg"/);
      assert.ok(quality.isEdit);
      const old = await interact('7', { type: 3, message: message(), data: { custom_id: find(quality.body, 'Back'), component_type: 2 } });
      assert.equal(old.isEdit, false, 'a message of the old kind gets a new one');
    } finally { globalThis.fetch = real; }
  });

  it('sends the plain card where it may not attach files', async () => {
    const real = globalThis.fetch;
    const poster = await sharp({ create: { width: 500, height: 750, channels: 3, background: '#20e020' } }).jpeg().toBuffer();
    globalThis.fetch = (async (url: any, init: any) => (String(url).startsWith('https://image.example/') ? new Response(new Uint8Array(poster)) : real(url, init))) as typeof fetch;
    noFiles = true;
    try {
      const art = { kind: 'title' as const, rtl: false, instead: { title: '' }, title: 'X', poster: 'https://image.example/x.jpg', facts: '', about: [], rating: '', length: '' };
      await w.engine.outbox.apps.get('discord')!({ personId: '7', chatId: '62', group: true }, { title: 'Plain X', text: 'words', photo: art.poster, art });
      const sent = api.calls.filter((c) => c.path === '/v10/channels/62/messages');
      assert.equal(sent.length, 2);
      assert.equal(pictureOf(sent[1]!.body), art.poster);
      assert.match(wordsOf(sent[1]!.body), /Plain X/);
    } finally { globalThis.fetch = real; noFiles = false; }
  });

  it('follows a download in the channel where it was asked for', async () => {
    const live = w.engine.outbox.live.get('discord')!;
    const user = w.store.findUser('discord', '7')!.id;
    const origin = (chatId: string | null) => JSON.stringify({ platform: 'discord', chatId });
    const calls = (method: string, path: string) => api.calls.filter((c) => c.method === method && c.path === path);
    const view = (percent: number): View => ({ title: 'Download started', text: `Dune ${percent}%` });

    const sent = (await w.engine.outbox.start(user, view(10), origin(CHANNEL)))!;
    assert.match(wordsOf(bodyOf(calls('POST', `/v10/channels/${CHANNEL}/messages`).at(-1)!)), /10%/);
    assert.equal(sent, JSON.stringify(['discord', JSON.stringify([CHANNEL, MESSAGE])]));
    assert.equal(await w.engine.outbox.update(sent, view(50)), true);
    assert.match(wordsOf(bodyOf(calls('PATCH', `/v10/channels/${CHANNEL}/messages/${MESSAGE}`).at(-1)!)), /50%/);

    slow = true;
    const start = Date.now();
    assert.equal(await w.engine.outbox.update(sent, view(60)), true, 'a slow Discord holds up nobody');
    assert.ok(Date.now() - start < 5000);
    slow = false;
    gone = true;
    assert.equal(await live.update('["64","901"]', view(70)), false);
    gone = false;
    await w.engine.outbox.remove(sent);
    assert.equal(calls('DELETE', `/v10/channels/${CHANNEL}/messages/${MESSAGE}`).length, 1);

    // Asked in private, or in a channel the bot can't write in.
    for (const place of [null, '63']) {
      const before = calls('POST', '/v10/channels/60/messages').length;
      assert.match((await w.engine.outbox.start(user, view(10), origin(place)))!, /60/);
      assert.equal(calls('POST', '/v10/channels/60/messages').length, before + 1);
    }
  });

  it('answers plain words in a private message', async () => {
    dispatch('MESSAGE_CREATE', message({ id: '901', channel_id: '61', content: 'Severance', author: { id: '7', username: 'x', discriminator: '0' }, channel_type: 1 }));
    const sent = await until(() => api.calls.find((c) => c.path === '/v10/channels/61/messages'));
    assert.match(wordsOf(bodyOf(sent)), /^## 📺 Severance \(2022\)/);
  });

  it('answers in a channel when it is mentioned, and only then', async () => {
    const [guild, room, closed] = ['1200000000000000070', '1200000000000000071', '63'];
    const channel = (id: string) => ({ id, type: 0, name: 'movies', position: 0, permission_overwrites: [] });
    const role = (id: string, name: string, tags?: object) => ({ id, name, permissions: '0', position: 0, color: 0, colors: { primary_color: 0 }, hoist: false, managed: !!tags, mentionable: true, flags: 0, ...(tags ? { tags } : {}) });
    dispatch('GUILD_CREATE', { id: guild, name: 'Home', roles: [role(guild, '@everyone'), role('72', 'PocketArr', { bot_id: '1' }), role('73', 'Friends')], channels: [channel(room), channel(closed), channel('1200000000000000072')], members: [], threads: [], emojis: [], stickers: [], voice_states: [], presences: [], stage_instances: [], guild_scheduled_events: [], soundboard_sounds: [], features: [], member_count: 2 });
    const me = { id: '1', username: 'PocketArr', discriminator: '0', bot: true };
    let id = 2000;
    const write = (content: string, over: object = {}, person = '7') => dispatch('MESSAGE_CREATE', message({ id: String(++id), guild_id: guild, channel_id: room, content, author: { id: person, username: 'x', discriminator: '0' }, ...over }));
    const sent = (to: string) => api.calls.filter((c) => c.method === 'POST' && c.path === `/v10/channels/${to}/messages`);
    const next = async (to: string, act: () => void) => { const before = sent(to).length; act(); return wordsOf(bodyOf(await until(() => sent(to)[before]))); };

    // Ordinary talk. Discord leaves the words out.
    write('');
    write('hello <@&73>', { mention_roles: ['73'] });
    write('@everyone Severance', { mention_everyone: true });
    assert.match(await next(room, () => write('<@1> Severance', { mentions: [me] })), /^## 📺 Severance \(2022\)/);
    assert.equal(sent(room).length, 1, 'nothing for the others');
    assert.match(await next(room, () => write('find me the movie Dune <@!1>', { mentions: [me] })), /Spice/);
    assert.match(await next(room, () => write('<@&72> Severance', { mention_roles: ['72'] })), /Severance/);
    assert.match(await next(room, () => write('<@1>', { mentions: [me] })), /start with @ and my name, or use \/ask/);
    assert.match(await next(room, () => write('<@1> invite Dana', { mentions: [me] })), /private chat/);
    assert.match(await next(room, () => write('<@1> Severance', { mentions: [me] }, '99')), /Type \/join/);
    // The bot can't write there.
    assert.match(await next('60', () => write('<@1> Severance', { mentions: [me], channel_id: closed })), /Severance/);

    // A channel where everything is for the bot.
    w.engine.store.addIdentity('discord', '88', w.engine.store.addUser('Ada', 'admin'), null);
    const listen = async (person: string) => wordsOf((await interact(person, { type: 2, channel_id: room, channel: { id: room, type: 0 }, guild_id: guild, data: { id: '5', name: 'listen', type: 1, options: [] } })).body);
    assert.match(await listen('88'), /I answer everything/);
    assert.match(await next(room, () => write('Severance')), /Severance/);
    const before = sent(room).length;
    write('<@88> what do you think of Severance?', { mentions: [{ id: '88', username: 'ada', discriminator: '0' }] });
    write('Severance', { type: 19, referenced_message: message({ id: '1999', author: { id: '88', username: 'ada', discriminator: '0' } }) });
    write('Severance', { type: 6 });
    write('Severance', { channel_id: '1200000000000000072' });
    assert.match(await next(room, () => write('hello all', {}, '98')), /Type \/join/);
    write('hello again', {}, '98');
    assert.match(await next(room, () => write('Severance')), /Severance/);
    assert.equal(sent(room).length, before + 2);
    assert.match(await listen('88'), /no longer/);
    write('Severance');
    assert.match(await next(room, () => write('<@1> Severance', { mentions: [me] })), /Severance/);
    assert.equal(sent(room).length, before + 3);
  });

  it('asks to read everything only when Discord allows it', async () => {
    const all = 1 << 15;
    assert.ok(intents & all);
    assert.equal(w.engine.canListen, true);
    const own = await world();
    const mine = socket;
    flags = 0;
    const other = new Discord(own.engine, 'token', { api: api.url, log: () => {} });
    try {
      await other.start();
      assert.equal(intents & all, 0);
      const ada = new Person(own.engine, 'ada', 'discord', { isPrivate: false });
      own.store.addIdentity('discord', 'ada', own.store.addUser('Ada', 'admin'), null);
      const dana = await own.join('Dana', '', 'discord');
      assert.match(await ada.send('/listen'), /turn on Message Content Intent/);
      assert.equal(own.engine.listensTo(ada.from.chatId), false);
      assert.match(await ada.send('/listen', { isPrivate: true }), /in the channel where/);
      assert.equal(await dana.send('/listen', { isPrivate: false }), languages.en!.notAllowed);
      assert.match(await own.admin.send('/listen'), /What you can send me/);
    } finally { await other.stop(); await own.close(); socket = mine; flags = 1 << 19; }
  });

  it('fits long season lists and long people lists', async () => {
    const p = new Person(w.engine, 'admin');
    await p.send('/series Long');
    await p.press('Seasons');
    const seasons = partsOf(json(p.view!), 1);
    assert.ok(seasons.length <= 8 && seasons.every((r) => r.components.length <= 5));
    assert.equal(seasons.flatMap((r) => r.components).length, p.labels().length);
    const many = partsOf(json({ text: 'x', buttons: Array.from({ length: 60 }, (_, i) => [{ label: `P${i}`, action: `p:${i}` }]) }), 1);
    assert.equal(many.flatMap((r: any) => r.components[0].options).length, 60);
  });

  it('never lets a title or name format or mention', () => {
    // A card has room for more rows than an old message had, and longer lists still fit.
    const sizes = (n: number) => json({ text: 'x', buttons: Array.from({ length: n }, (_, i) => [{ label: `B${i}`, action: `a${i}` }]) }).components[0].components.filter((c: any) => c.type === 1).map((row: any) => row.components.length);
    assert.deepEqual(sizes(7), [1, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual([sizes(12).length, sizes(12).reduce((a: number, b: number) => a + b, 0)], [8, 12]);
    assert.deepEqual(sizes(30), [1, 1]);
    const m = toMessage({ text: '**x** @everyone' });
    assert.equal(wordsOf(json({ text: '**x** @everyone' })), '\\*\\*x\\*\\* @everyone');
    assert.equal(wordsOf(json({ text: '# big' })), '\\# big');
    assert.deepEqual(m.allowedMentions, { parse: [] });
  });

  it('shows the download after a movie was chosen, until it is there', async () => {
    const card = await command('7', 'movie', { title: 'Dune' });
    let answer = await press('7', find(card.body, 'Request'));
    if (find(answer.body, 'HD-1080p')) answer = await press('7', find(answer.body, 'HD-1080p'));
    assert.match(wordsOf(answer.body), /was added/);
    const calls = (method: string) => api.calls.filter((c) => c.method === method && c.path.startsWith('/v10/channels/50/messages'));
    const before = calls('POST').length;
    await w.engine.progress.check();
    assert.equal(calls('POST').length, before + 1);
    // The words are in the drawing.
    const shown = () => w.store.one<{ shown: string }>('SELECT shown FROM progress')!.shown;
    assert.equal(pictureOf(bodyOf(calls('POST').at(-1)!)), 'attachment://pocketarr.jpg');
    assert.match(shown(), /Download started.*75%/);
    w.radarr.state.left = w.radarr.state.programLeft = 1;
    await w.engine.progress.check();
    assert.equal(calls('POST').length, before + 1, 'still one message');
    assert.equal(calls('PATCH').length, 1);
    assert.equal(pictureOf(bodyOf(calls('PATCH')[0]!)), 'attachment://pocketarr.jpg');
    assert.match(shown(), /88%/);
    w.radarr.state.movies.forEach((m) => { m.hasFile = true; });
    await w.engine.requests.check();
    await w.engine.progress.check();
    assert.equal(calls('DELETE').length, 1);
  });

  it('lets a person link Telegram only when it has no profile yet', async () => {
    const code = /\n\n(\w{8})$/.exec(await w.admin.send('/link'))![1]!;
    const taken = await command('8', 'join', { code });
    assert.match(wordsOf(taken.body), /already has a profile/);
    assert.equal(w.store.findUser('discord', '8')!.name, 'Dana');
  });
});
