import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import { Cloud } from '../src/adapters/cloud.ts';
import { Waha } from '../src/adapters/waha.ts';
import { Web } from '../src/adapters/web.ts';
import { WhatsApp, readNumbers, toText, type Received, type Transport } from '../src/adapters/whatsapp.ts';
import { speak } from '../src/lang/index.ts';
import { serve, world, type Call } from './fakes.ts';

type World = Awaited<ReturnType<typeof world>>;
const until = async (check: () => boolean, what = 'something') => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), `timed out waiting for ${what}`);
};
const inviteCode = async (w: World, name: string) => /Code: (\w+)/.exec(await w.admin.send(`/invite ${name}`))![1]!;

describe('numbered replies', () => {
  let w: World;
  let sent: { to: string; text: string; image?: string | undefined }[];
  let receive: (m: Received) => void;
  let n = 0;
  const say = async (text: string, id = `m${++n}`) => {
    const count = sent.length;
    receive({ id, personId: '972', chatId: '972@c.us', name: 'Dana', text });
    await until(() => sent.length > count, `an answer to "${text}"`);
    return sent.at(-1)!.text;
  };
  const numberOf = (label: string) => {
    const line = sent.at(-1)!.text.split('\n').find((l) => l.includes(label));
    assert.ok(line, `no "${label}" in: ${sent.at(-1)!.text}`);
    return /\*(\d+)\./.exec(line)![1]!;
  };
  const pick = (label: string) => say(numberOf(label));

  beforeEach(async () => {
    w = await world();
    sent = [];
    const transport: Transport = {
      start: async (r) => { receive = r; },
      stop: async () => {},
      send: async (to, text, image) => { sent.push({ to, text, image }); },
      alert: async (to, _seen, text, _plain, image) => { sent.push({ to, text, image }); return 'sent'; },
    };
    await new WhatsApp(w.engine, transport, (m) => w.logs.push(m)).start();
  });
  afterEach(() => w.close());

  it('stays silent to strangers and lets people in with a code', async () => {
    receive({ id: 'a', personId: '972', chatId: '972@c.us', name: 'x', text: 'hi, are you home?' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, 0);
    assert.match(await say(`join ${await inviteCode(w, 'Dana')}`), /Hi Dana![\s\S]*\nmovie Dune - find/);
  });

  it('runs the whole flow with numbers', async () => {
    await say(await inviteCode(w, 'Dana'));
    assert.match(await say('movie Dune'), /^\*🎬 Dune \(2021\)\*\n\n⭐[\s\S]*Spice[\s\S]*Reply with a number\.$/);
    assert.ok(sent.at(-1)!.image);
    await pick('More results');
    await pick('Dune (1984)');
    assert.match(sent.at(-1)!.text, /1984/);
    await pick('Request');
    assert.equal(sent.at(-1)!.image, undefined, 'the same poster is not sent again');
    await pick('2160p');
    assert.match(await pick('Make default'), /asked the admin/);
    // The approval works, and the alert arrives.
    await w.admin.act('r:1:ok');
    w.radarr.state.movies[0].hasFile = true;
    await w.engine.requests.check();
    await w.engine.outbox.flush();
    assert.match(sent.at(-1)!.text, /Dune \(1984\) is ready/);
  });

  it('ticks several seasons at once', async () => {
    await say(await inviteCode(w, 'Dana'));
    await say('series Long');
    await pick('Seasons');
    await say(`${numberOf('Season 2')}, ${numberOf('Season 4')}`);
    assert.match(sent.at(-1)!.text, /☐ Season 1\n.*☑ Season 2\n.*☐ Season 3\n.*☑ Season 4/);
    assert.match(await say('1 99'), /from 1 to/);
  });

  it('explains a wrong number, but still finds titles made of digits', async () => {
    await say(await inviteCode(w, 'Dana'));
    await say('movie Dune');
    assert.match(await say('77'), /from 1 to \d/);
    assert.match(await say('1917'), /nothing for "1917"/);
    assert.match(await say('Search Party'), /nothing for "Search Party"/);
  });

  it('answers a message once even when it is delivered twice', async () => {
    await say(await inviteCode(w, 'Dana'));
    await say('movie Dune', 'same');
    const count = sent.length;
    receive({ id: 'same', personId: '972', chatId: '972@c.us', name: 'Dana', text: 'movie Dune' });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sent.length, count);
  });

  it('never lets an incoming approval take over the numbers of an open list', async () => {
    await say(/\n\n(\w{8})$/.exec(await w.admin.send('/link'))![1]!);
    const dana = await w.join('Dana');
    w.store.setQuality(2, 'movie', { id: 1, name: 'HD-1080p' });
    await say('movie Dune');
    const next = numberOf('More results');
    const open = (sent.at(-1)!.text.match(/^\*\d+\./gm) ?? []).length;
    await dana.send("/movie Ocean's");
    await dana.press('Request');
    await w.engine.outbox.flush();
    assert.equal(numberOf('Approve'), String(open + 1));
    await say(next);
    assert.match(sent.at(-1)!.text, /1984/);
    assert.equal(sent.at(-1)!.image, undefined);
    assert.equal(w.radarr.state.movies.length, 0);
  });

  it('reads numbers and keeps the choices when the text is long', () => {
    assert.deepEqual([readNumbers('2'), readNumbers(' 2. '), readNumbers('1, 3'), readNumbers('٣'), readNumbers('1917'), readNumbers('2 fast')], [[2], [2], [1, 3], [3], null, null]);
    const text = toText({ title: 'T', text: 'x'.repeat(3000), buttons: [[{ label: 'Add', action: 'a' }]] }, speak('en'), 1024);
    assert.ok(text.length <= 1024 && text.includes('*1.* Add'));
  });
});

describe('WAHA', () => {
  let api: Awaited<ReturnType<typeof serve>>;
  let server: Server;
  let sockets: WebSocketServer;
  let waha: Waha;
  let url: string;
  let noImages = false;
  const got: Received[] = [];
  const logs: string[] = [];
  const queries: URLSearchParams[] = [];

  before(async () => {
    api = await serve(({ path, headers }) => {
      if (headers['x-api-key'] !== 'secret-key') throw new Error('401');
      if (path === '/api/sessions/default') return { name: 'default', status: 'WORKING' };
      if (path.includes('/lids/')) return path.includes('555') ? { lid: '555@lid', pn: '972501@c.us' } : { lid: 'x', pn: null };
      if (path === '/api/sendImage' && noImages) throw new Error('422');
      return {};
    });
    // WAHA serves both on one port, so pass normal requests on to the fake above.
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c)).on('end', async () => {
        const r = await fetch(api.url + req.url, { method: req.method!, headers: { 'x-api-key': String(req.headers['x-api-key']), 'content-type': 'application/json' }, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }).catch(() => null);
        if (!r) return void res.writeHead(502).end();
        res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
      });
    });
    sockets = new WebSocketServer({ server, path: '/ws' });
    sockets.on('connection', (_s, req) => queries.push(new URL(req.url!, 'http://x').searchParams));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    waha = new Waha({ url: `${url}/`, apiKey: 'secret-key', session: 'default' }, (m) => logs.push(m), 40);
    await waha.start((m) => got.push(m));
  });
  after(async () => {
    await waha.stop();
    sockets.clients.forEach((c) => c.terminate());
    server.closeAllConnections();
    server.close();
    await api.close();
  });
  const push = (payload: object) => sockets.clients.forEach((c) => c.send(JSON.stringify({ event: 'message', session: 'default', payload: { id: Math.random().toString(), timestamp: Date.now() / 1000, fromMe: false, body: 'movie Dune', ...payload } })));

  it('connects as documented and reads only fresh private messages', async () => {
    assert.deepEqual(Object.fromEntries(queries[0]!), { 'x-api-key': 'secret-key', session: 'default', events: 'message' });
    push({ from: '120363@g.us', participant: '1@c.us' });
    push({ from: 'status@broadcast' });
    push({ from: '972500@c.us', fromMe: true });
    push({ from: '972500@c.us', timestamp: Date.now() / 1000 - 3600 });
    push({ from: '972500@c.us', body: '' });
    push({ from: '972500@c.us', _data: { notifyName: 'Dana' } });
    push({ from: '555@lid' });
    push({ from: '777@lid' });
    await until(() => got.length === 3, 'three messages');
    assert.deepEqual(got.map((m) => [m.personId, m.chatId, m.name]).sort(), [['777@lid', '777@lid', 'WhatsApp'], ['972500', '972500@c.us', 'Dana'], ['972501', '555@lid', 'WhatsApp']]);
  });

  it('sends a poster, or only the words when that fails', async () => {
    await waha.send('972500@c.us', 'hello', 'https://image.example/1.jpg');
    const image = api.calls.find((c) => c.path === '/api/sendImage')!;
    assert.deepEqual(image.body, { session: 'default', chatId: '972500@c.us', file: { mimetype: 'image/jpeg', url: 'https://image.example/1.jpg', filename: 'poster.jpg' }, caption: 'hello' });
    noImages = true;
    await waha.send('555@lid', 'hello', 'https://image.example/1.jpg');
    assert.deepEqual(api.calls.find((c) => c.path === '/api/sendText')!.body, { session: 'default', chatId: '555@lid', text: 'hello' });
  });

  it('connects again by itself and keeps the key out of the log', async () => {
    const count = queries.length;
    sockets.clients.forEach((c) => c.terminate());
    await until(() => queries.length > count, 'a new connection');
    assert.ok(!logs.join().includes('secret-key'));
    const wrong = new Waha({ url, apiKey: 'other', session: 'default' }, () => {});
    await assert.rejects(wrong.start(() => {}), /401/);
  });
});

describe("Meta's official service", () => {
  let api: Awaited<ReturnType<typeof serve>>;
  let web: Web;
  let base: string;
  let cloud: Cloud;
  const got: Received[] = [];
  const config = { phoneNumberId: '11', accessToken: 'tok', verifyToken: 'vt', appSecret: 'as' };
  const event = (value: object) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '11' }, ...value } }] }] });
  const post = (body: string, secret = 'as') => fetch(`${base}/webhooks/whatsapp`, { method: 'POST', body, headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } });
  const last = (): Call => api.calls.at(-1)!;

  before(async () => {
    let id = 0;
    api = await serve(() => ({ messages: [{ id: `wamid${++id}` }] }));
    web = new Web();
    base = `http://127.0.0.1:${await web.start(0)}`;
    cloud = new Cloud({ ...config, api: api.url }, web, () => {});
    await cloud.start((m) => got.push(m));
  });
  after(async () => { await web.stop(); await api.close(); });

  it('answers the setup check only with the right word', async () => {
    const ask = (word: string) => fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${word}&hub.challenge=42`);
    assert.equal(await (await ask('vt')).text(), '42');
    assert.equal((await ask('no')).status, 403);
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/x`)).status, 404);
  });

  it('takes signed messages only', async () => {
    const body = event({ contacts: [{ wa_id: '972', profile: { name: 'Dana' } }], messages: [{ id: 'w1', from: '972', type: 'text', text: { body: 'help' } }, { id: 'w2', from: '972', type: 'image', image: {} }] });
    assert.equal((await post(body, 'forged')).status, 401);
    assert.equal((await fetch(`${base}/webhooks/whatsapp`, { method: 'POST', body })).status, 401);
    assert.equal(got.length, 0);
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(got, [{ id: 'w1', personId: '972', chatId: '972', name: 'Dana', text: 'help' }]);
  });

  it('sends the words again when Meta could not use the poster', async () => {
    await cloud.send('972', 'hello', 'https://image.example/1.jpg');
    assert.equal(last().headers.authorization, 'Bearer tok');
    assert.equal(last().path, '/11/messages');
    const count = api.calls.length;
    await post(event({ statuses: [{ id: 'wamid1', status: 'failed', errors: [{ title: 'Media upload error' }] }] }));
    await until(() => api.calls.length > count, 'the second try');
    assert.deepEqual(last().body, { messaging_product: 'whatsapp', recipient_type: 'individual', to: '972', type: 'text', text: { body: 'hello', preview_url: false } });
  });

  it('uses a template after 24 hours, and says so when there is none', async () => {
    const old = Date.now() - 25 * 3_600_000;
    await assert.rejects(cloud.alert('972', old, 'x', 'x'), /24 hours/);
    const second = new Cloud({ ...config, api: api.url, template: { name: 'ready', language: 'en' } }, web, () => {});
    assert.equal(await second.alert('972', old, 'long', 'Dune\nis ready'), 'plain');
    assert.deepEqual(last().body.template, { name: 'ready', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Dune is ready' }] }] });
    assert.equal(await second.alert('972', Date.now(), 'long', 'x'), 'sent');
  });
});
