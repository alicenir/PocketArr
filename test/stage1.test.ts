import assert from 'node:assert/strict';
import { after, before, beforeEach, afterEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { matchQuality } from '../src/core/cards.ts';
import { Telegram, toHtml } from '../src/adapters/telegram.ts';
import { readConfig } from '../src/config.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import { SeerrLibrary } from '../src/library/seerr.ts';
import { speak } from '../src/lang/index.ts';
import { Person, serve, world } from './fakes.ts';

type World = Awaited<ReturnType<typeof world>>;

describe('joining and roles', () => {
  let w: World;
  beforeEach(async () => { w = await world(); });
  afterEach(() => w.close());

  it('turns strangers away and lets a code work once', async () => {
    const stranger = new Person(w.engine, 'x');
    assert.match(await stranger.send('/movie Dune'), /invite code/);
    const code = /Code: (\w+)/.exec(await w.admin.send('/invite Dana'))![1]!;
    assert.match(await stranger.send(code.toLowerCase()), /Hi Dana/);
    const second = new Person(w.engine, 'y');
    assert.match(await second.send(`/start ${code}`), /isn't valid/);
    assert.equal(w.engine.adminCode(), null);
  });

  it('blocks code guessing', async () => {
    const guesser = new Person(w.engine, 'g');
    for (let i = 0; i < 5; i++) await guesser.send('AAAAAAA2');
    const code = /Code: (\w+)/.exec(await w.admin.send('/invite Dana'))![1]!;
    assert.match(await guesser.send(code), /Too many/);
  });

  it('never takes a code in a group', async () => {
    const code = /Code: (\w+)/.exec(await w.admin.send('/invite Dana'))![1]!;
    const p = new Person(w.engine, 'x', 'telegram', { isPrivate: false });
    assert.match(await p.send(`/start ${code}`), /private/);
    assert.equal(w.store.findUser('telegram', 'x'), undefined);
  });

  it('keeps members out of admin commands and buttons, even forged ones', async () => {
    const dana = await w.join('Dana');
    for (const c of ['/invite Bob', '/people', '/qualities']) assert.match(await dana.send(c), /can't do that/);
    for (const a of ['p', 'p:1:dely', 'p:2:role:admin', 'aq:movie:1']) assert.match(await dana.act(a), /can't do that/);
    assert.equal(w.store.findUser('telegram', 'Dana')!.role, 'user');
  });

  it('changes roles, removes people and keeps one admin', async () => {
    const dana = await w.join('Dana');
    await w.admin.send('/people');
    await w.admin.press('Dana');
    await w.admin.press('Make moderator');
    assert.equal(w.store.findUser('telegram', 'Dana')!.role, 'mod');
    await w.admin.press('Remove');
    await w.admin.press('Remove');
    assert.match(await dana.send('/movie Dune'), /invite code/);
    await w.admin.act('p:1:role:user');
    assert.equal(w.admin.reply?.notice, 'There has to be at least one admin.');
    await w.admin.act('p:1:dely');
    assert.equal(w.store.admins(), 1);
  });
});

const stub = { kinds: () => ['movie'], qualities: async () => [{ id: 1, name: 'HD' }], add: async () => {}, remove: async () => {}, queue: async () => null };

describe('searching and adding', () => {
  let w: World;
  beforeEach(async () => { w = await world(); });
  afterEach(() => w.close());

  it('finds titles with an apostrophe', async () => {
    await w.admin.send("/movie Ocean's Eleven");
    assert.equal(w.admin.view!.title, "🎬 Ocean's Eleven (2001)");
  });

  it('lets people pick from a list when the title is not clear', async () => {
    const known = Array.from({ length: 10 }, (_, i) => ({ kind: 'movie' as const, key: i + 1, title: `Part ${i + 1}`, year: 2000 + i, overview: '', poster: 'p', inLibrary: i === 1, available: i === 1, seasons: [], complete: true }));
    const library = { ...stub, search: async () => known, get: async (_: string, key: number) => known[key - 1]! };
    const v = await world({ library: library as any });
    try {
      assert.match(await v.admin.send('/movie part'), /Which one did you mean/);
      assert.equal(v.admin.labels().length, 10);
      assert.equal(v.admin.labels()[1], '✅ Part 2 (2001)');
      assert.equal(v.admin.view!.photo, undefined);
      await v.admin.press('Next');
      assert.deepEqual(v.admin.labels(), ['🎬 Part 9 (2008)', '🎬 Part 10 (2009)', '◀ Previous', '✖ Cancel']);
      await v.admin.press('Part 10');
      assert.equal(v.admin.view!.title, '🎬 Part 10 (2009)');
      await v.admin.press('More results (9)');
      assert.ok(v.admin.labels().includes('🎬 Part 9 (2008)'), 'comes back to the same page');
      await v.admin.send('/movie Part 3');
      assert.equal(v.admin.view!.title, '🎬 Part 3 (2002)');
    } finally { await v.close(); }
  });

  it('answers when nothing is found', async () => {
    assert.match(await w.admin.send('/series Zzz'), /nothing for "Zzz"/);
    assert.match(await w.admin.send('/movie'), /Which title/);
  });

  it('browses, asks for quality once, saves it and uses it next time', async () => {
    const dana = await w.join('Dana', 'mod');
    await dana.send('/movie Dune');
    // They wrote this title, so it opens at once. The other one is a step away.
    assert.match(dana.view!.text, /^⭐ 8\.0\/10 \| ⏳ 2h 35m \| 🎭 Science Fiction, Adventure, Drama\n\nSpice & <sand>\.\n\n📅 Release Date: October 22, 2021$/);
    const { art } = dana.view!;
    assert.ok(art?.kind === 'title');
    assert.deepEqual([art.about, art.instead.about], [['Release Date: October 22, 2021'], '']);
    assert.deepEqual(dana.view!.buttons!.map((row) => row.map((b) => b.label)), [['🎬 Watch Trailer'], ['＋ Request Movie', 'ℹ️ More Info'], ['📋 More results (1)', '✖ Cancel']]);
    assert.deepEqual(dana.view!.buttons!.flat().flatMap((b) => b.url ?? []), ['https://www.youtube.com/watch?v=abc', 'https://www.imdb.com/title/tt1160419/']);
    await dana.press('More results (1)');
    assert.ok(dana.view!.samePhoto);
    assert.deepEqual(dana.labels(), ['🎬 Dune (2021)', '🎬 Dune (1984)', '✖ Cancel']);
    await dana.press('Dune (1984)');
    assert.equal(dana.view!.title, '🎬 Dune (1984)');
    await dana.press('More results');
    await dana.press('Dune (2021)');
    await dana.press('Request');
    assert.match(dana.view!.text, /Which quality/);
    await dana.press('2160p');
    assert.match(await dana.press('Make default'), /was added/);
    const added = w.radarr.state.movies[0];
    assert.deepEqual([added.tmdbId, added.qualityProfileId, added.rootFolderPath, added.addOptions.searchForMovie], [438631, 2, '/movies', true]);
    await dana.send("/movie Ocean's");
    assert.match(await dana.press('Request'), /was added/);
    assert.equal(w.radarr.state.movies[1].qualityProfileId, 2);
  });

  it('uses another quality for one title without changing the default', async () => {
    await w.admin.send('/quality');
    await w.admin.press('Movies');
    await w.admin.press('1080p');
    assert.match(w.admin.view!.text, /Movies: HD-1080p\nShows: ask me/);
    await w.admin.send('/movie Dune');
    await w.admin.press('🎞 HD-1080p');
    await w.admin.press('720p');
    await w.admin.press('Only this time');
    assert.ok(w.admin.labels().includes('🎞 HD-720p'));
    await w.admin.press('Request');
    assert.equal(w.radarr.state.movies[0].qualityProfileId, 3);
    assert.match(await w.admin.send('/quality'), /Movies: HD-1080p/);
  });

  it('hides qualities the admin turned off, also from saved defaults and forged buttons', async () => {
    const dana = await w.join('Dana');
    w.store.setQuality(w.store.findUser('telegram', 'Dana')!.id, 'movie', { id: 2, name: 'Ultra-HD 2160p' });
    await w.admin.send('/qualities');
    await w.admin.press('Ultra-HD');
    await dana.send('/movie Dune');
    const id = dana.actionOf('Request').split(':')[1];
    await dana.press('Request');
    assert.ok(!dana.labels().some((l) => l.includes('Ultra')));
    await dana.act(`s:${id}:q:2`);
    assert.match(dana.view!.text, /Which quality/);
    await w.admin.press('1080p');
    assert.match(await w.admin.act('aq:movie:3'), /At least one/);
  });

  it('adds only the chosen seasons', async () => {
    await w.admin.send('/series Severance');
    await w.admin.press('Seasons: All seasons');
    await w.admin.press('Season 2');
    await w.admin.press('Done');
    assert.ok(w.admin.labels().includes('📋 Seasons: 2'));
    await w.admin.press('Request');
    await w.admin.press('1080p');
    await w.admin.press('Only this time');
    const show = w.sonarr.state.series[0];
    assert.deepEqual(show.seasons.map((s: any) => s.monitored), [false, false, true]);
    assert.equal(show.addOptions.monitor, 'skip');
    // Later, season 1 as well. Season 2 stays on and can't be picked twice.
    await w.admin.send('/series Severance');
    await w.admin.press('Seasons: none yet');
    await w.admin.press('Season 2');
    await w.admin.press('Season 1');
    await w.admin.press('Done');
    await w.admin.press('Request season 1');
    assert.deepEqual(w.sonarr.state.series[0].seasons.map((s: any) => s.monitored), [false, true, true]);
    assert.deepEqual(w.sonarr.calls.filter((c) => c.path.endsWith('/command')).map((c) => c.body), [{ name: 'SeasonSearch', seriesId: 1, seasonNumber: 1 }]);
  });

  it('adds a whole show without the specials', async () => {
    w.store.setQuality(1, 'series', { id: 5, name: 'WEB-1080p' });
    await w.admin.send('/series Severance');
    await w.admin.press('Request');
    const show = w.sonarr.state.series[0];
    assert.deepEqual(show.seasons.map((s: any) => s.monitored), [false, true, true]);
    assert.equal(show.addOptions.monitor, 'all');
  });

  it('pages through long season lists', async () => {
    await w.admin.send('/series Long');
    await w.admin.press('Seasons');
    assert.ok(!w.admin.labels().some((l) => l.includes('Season 12')));
    await w.admin.press('Next');
    await w.admin.press('Season 12');
    assert.ok(w.admin.labels().some((l) => l.includes('☑ Season 12')), 'stays on the page');
  });

  it('keeps two people in one group apart', async () => {
    const dana = await w.join('Dana');
    const group = { chatId: 'group', isPrivate: false };
    await w.admin.send('/movie Dune', group);
    await dana.send("/movie Ocean's", group);
    assert.match(await dana.act(w.admin.actionOf('More results'), group), /belongs to someone else/);
    await w.admin.press('More results');
    await w.admin.press('Dune (1984)');
    assert.equal(w.admin.view!.title, '🎬 Dune (1984)');
    assert.equal(await dana.send('hello everyone', group), '');
    assert.equal(dana.reply, null);
  });

  it('adds once on a double tap', async () => {
    w.store.setQuality(1, 'movie', { id: 1, name: 'HD-1080p' });
    await w.admin.send('/movie Dune');
    const add = w.admin.actionOf('Request');
    await Promise.all([w.engine.handle({ ...w.admin.from, action: add }), w.engine.handle({ ...w.admin.from, action: add })]);
    assert.equal(w.radarr.calls.filter((c) => c.method === 'POST').length, 1);
  });

  it('lets moderators remove a title, after asking, and members not at all', async () => {
    w.store.setQuality(1, 'movie', { id: 1, name: 'HD-1080p' });
    await w.admin.send('/movie Dune');
    await w.admin.press('Request');
    const dana = await w.join('Dana');
    await dana.send('/movie Dune');
    assert.ok(!dana.labels().some((l) => l.includes('Remove')));
    const id = dana.actionOf('Cancel').split(':')[1];
    assert.match(await dana.act(`s:${id}:rmy`), /can't do that/);
    await w.admin.send('/movie Dune');
    assert.match(await w.admin.press('Remove'), /deletes its files/);
    await w.admin.press('Yes');
    assert.equal(w.radarr.state.movies.length, 0);
  });

  it('says so when Radarr is down, keeps the card, and never shows the key', async () => {
    w.store.setQuality(1, 'movie', { id: 1, name: 'HD-1080p' });
    await w.admin.send('/movie Dune');
    w.radarr.state.down = true;
    assert.match(await w.admin.press('Request'), /isn't answering/);
    w.radarr.state.down = false;
    assert.match(await w.admin.press('Request'), /was added/);
    assert.ok(!w.logs.join().includes('rkey'));
  });

  it('shows the queue', async () => {
    assert.equal(await w.admin.send('/queue'), '🎬 Dune\n🟩🟩🟩🟩🟩🟩🟩⬜⬜⬜ 75%\n💾 2 GB of 8 GB left\n⏱ 10 min left');
    w.radarr.state.programLeft = 1;
    await new Promise((wait) => setTimeout(wait, 3100));
    assert.match(await w.admin.press('Refresh'), /88%\n💾 1 GB of 8 GB left/);
    assert.match(await w.admin.press('Refresh'), /Dune/);
  });
  it('shows a season once, however many episodes and downloads it has', async () => {
    const pack = { downloadId: 'a', size: 1000 * 1024 ** 2, sizeleft: 500 * 1024 ** 2, timeleft: '02:04:30', series: { title: 'Severance', tvdbId: 371980, tmdbId: 95396, images: [{ coverType: 'fanart', remoteUrl: 'f' }, { coverType: 'poster', remoteUrl: 'p' }] }, seasonNumber: 2 };
    const server = await serve(() => ({ records: [pack, pack, pack, { ...pack, downloadId: 'b', sizeleft: 0, timeleft: '00:00:00' }, { ...pack, downloadId: 'c', seasonNumber: 3, timeleft: '1.03:00:00' }, { series: { title: 'Dark' }, seasonNumber: 1 }] }));
    const library = new ArrLibrary(undefined, { url: server.url, apiKey: 'k' });
    assert.deepEqual(await library.queue(), [
      { kind: 'series', title: 'Severance', key: 371980, tmdbId: 95396, season: 2, poster: 'p', percent: 75, ids: ['a', 'b'], parts: [{ id: 'a', size: 1000 * 1024 ** 2, left: 500 * 1024 ** 2 }, { id: 'b', size: 1000 * 1024 ** 2, left: 0 }], size: 2000 * 1024 ** 2, left: 500 * 1024 ** 2, minutesLeft: 125 },
      { kind: 'series', title: 'Severance', key: 371980, tmdbId: 95396, season: 3, poster: 'p', percent: 50, ids: ['c'], parts: [{ id: 'c', size: 1000 * 1024 ** 2, left: 500 * 1024 ** 2 }], size: 1000 * 1024 ** 2, left: 500 * 1024 ** 2, minutesLeft: 1620 },
      { kind: 'series', title: 'Dark', key: undefined, tmdbId: undefined, season: 1, poster: undefined, percent: 0, ids: [], parts: [{ id: undefined, size: 0, left: 0 }], size: 0, left: 0, minutesLeft: undefined },
    ]);
    const own = await world({ library });
    const shown = await own.admin.send('/queue');
    assert.match(shown, /📺 Severance · Season 2\n.* 75%\n💾 500 MB of 2 GB left\n⏱ 2 hr, 5 min left[\s\S]*⏱ 1 day, 3 hr left[\s\S]*Dark · Season 1\n⬜{10} 0%$/u);
    await own.close();
    await server.close();
  });
});

describe('Seerr', () => {
  it('searches, shows seasons and sends requests', async () => {
    const seerr = await serve(({ method, path, query, body }) => {
      const p = path.replace('/api/v1', '');
      if (p === '/search') return { results: [{ id: 7, mediaType: 'person', name: 'P' }, { id: 95396, mediaType: 'tv', name: query.get('query'), firstAirDate: '2022-02-17', posterPath: '/a.jpg' }] };
      if (p === '/tv/95396') return { id: 95396, name: 'Severance', firstAirDate: '2022-02-17', createdBy: [{ name: 'Dan' }], credits: { cast: ['A', 'B', 'C', 'D'].map((name) => ({ name })) }, relatedVideos: [{ site: 'YouTube', key: 'clip', type: 'Clip', size: 2160 }, { site: 'YouTube', key: 'small', type: 'Trailer', size: 720 }, { site: 'YouTube', key: 'big', type: 'Trailer', size: 1080 }], seasons: [{ seasonNumber: 0 }, { seasonNumber: 1 }, { seasonNumber: 2 }], mediaInfo: { id: 3, status: 4, seasons: [{ seasonNumber: 1, status: 5 }] } };
      if (p === '/service/sonarr') return [{ id: 0, isDefault: true, is4k: false, activeDirectory: '/tv' }];
      if (p === '/service/sonarr/0') return { server: {}, profiles: [{ id: 5, name: 'HD' }] };
      if (p === '/request' && method === 'POST') return body;
      return undefined;
    });
    const lib = new SeerrLibrary({ url: seerr.url, apiKey: 'k' });
    const [found] = await lib.search('series', 'Café & Co', 'he');
    assert.equal(found!.title, 'Café & Co');
    const item = (await lib.get('series', 95396, 'en'))!;
    assert.deepEqual(item.seasons.map((s) => s.wanted), [false, true, false]);
    assert.equal(item.trailer, 'https://www.youtube.com/watch?v=big');
    assert.equal(found!.trailer, undefined);
    assert.deepEqual([item.released, item.makers, item.cast], ['2022-02-17', ['Dan'], ['A', 'B', 'C']]);
    assert.equal(await lib.get('movie', 1, 'en'), null);
    await lib.add({ kind: 'series', key: 95396, qualityId: 5, seasons: null });
    assert.deepEqual(seerr.calls.at(-1)!.body, { mediaType: 'tv', mediaId: 95396, seasons: [2], is4k: false, serverId: 0, profileId: 5, rootFolder: '/tv' });
    await seerr.close();
  });
});

describe('Telegram', () => {
  let w: World;
  let api: Awaited<ReturnType<typeof serve>>;
  let telegram: Telegram;
  let badPoster = false;
  let conflict = false;
  const updates: object[] = [];
  let n = 0;
  const sent = (method: string) => api.calls.filter((c) => c.path.endsWith(`/${method}`));
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(check(), `timed out. Calls: ${api.calls.map((c) => c.path.split('/').pop()).filter((x) => x !== 'getUpdates').join(', ')}`);
  };
  const person = { id: 42, is_bot: false, first_name: 'Dana', language_code: 'en' };
  const say = (text: string, chat: object = { id: 42, type: 'private' }) => updates.push({ update_id: ++n, message: { message_id: n, date: 1, chat, from: person, text } });

  before(async () => {
    w = await world();
    api = await serve(({ path }) => {
      const method = path.split('/').pop();
      if (method === 'getMe') return { ok: true, result: { id: 1, is_bot: true, first_name: 'B', username: 'PocketBot' } };
      if (method === 'getUpdates' && conflict) return { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' };
      if (method === 'getUpdates') return { ok: true, result: updates.splice(0) };
      if (method === 'sendPhoto' && badPoster) return { ok: false, error_code: 400, description: 'Bad Request: wrong file identifier/HTTP URL specified' };
      return { ok: true, result: { message_id: 1000, date: 1, chat: { id: 42, type: 'private' } } };
    });
    telegram = new Telegram(w.engine, '1:token', { apiRoot: api.url, retryAfter: 10, log: (m) => w.logs.push(m) });
    await telegram.start();
  });
  after(async () => { await telegram.stop(); await api.close(); await w.close(); });

  it('makes one-tap invite links and sends a poster card', async () => {
    const link = /t\.me\/PocketBot\?start=(\w+)/.exec(await w.admin.send('/invite Dana'))!;
    say(`/start ${link[1]}`);
    await until(() => sent('sendMessage').length === 1);
    say('/movie@PocketBot Dune');
    await until(() => sent('sendPhoto').length === 1);
    const { body } = sent('sendPhoto')[0]!;
    assert.match(body.caption, /<b>🎬 Dune \(2021\)<\/b>[\s\S]*Spice &amp; &lt;sand&gt;/);
    const data = body.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data).filter(Boolean);
    assert.ok(data.every((d: string) => Buffer.byteLength(d) <= 64));
    // Pick the other result: the same message gets the new poster.
    updates.push({ update_id: ++n, callback_query: { id: 'q', from: person, chat_instance: 'c', data: data[0].replace(/add$/, 'go:1'), message: { message_id: 1000, date: 1, chat: { id: 42, type: 'private' }, photo: [{}] } } });
    await until(() => sent('editMessageMedia').length === 1);
    assert.match(sent('editMessageMedia')[0]!.body.media.caption, /1984/);
    assert.equal(sent('answerCallbackQuery').length, 1);
  });

  it('writes the facts of a title, and folds only a long story', async () => {
    const cards = sent('sendPhoto').length;
    say('/movie Dune');
    await until(() => sent('sendPhoto').length > cards);
    const { caption, reply_markup } = sent('sendPhoto').at(-1)!.body;
    assert.match(caption, /🎭 [^\n]+\n\nSpice &amp; &lt;sand&gt;\.\n\n📅 Release Date: October 22, 2021$/);
    assert.deepEqual(reply_markup.inline_keyboard[0], [{ text: '🎬 Watch Trailer', url: 'https://www.youtube.com/watch?v=abc' }]);
    const long = toHtml({ title: 'T', text: 'x', details: 'y'.repeat(3000), about: 'Cast: A & B' }, 1024);
    assert.ok(long.replace(/<[^>]+>/g, '').replace('&amp;', '&').length <= 1024);
    assert.match(long, /<blockquote expandable>y+…<\/blockquote>\n\nCast: A &amp; B$/);
  });

  it('draws ideas in one picture with a button for each name, also when coming back to them', async () => {
    const real = globalThis.fetch;
    const poster = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#0a0' } }).jpeg().toBuffer();
    globalThis.fetch = (async (url: any, init: any) => (String(url).startsWith('https://posters.example/') ? new Response(new Uint8Array(poster)) : real(url, init))) as typeof fetch;
    try {
      const item = (key: number, title: string) => ({ kind: 'movie' as const, key, title, year: 2000, overview: '', poster: `https://posters.example/${key}.jpg`, inLibrary: false, available: false, seasons: [], complete: true });
      const id = w.store.addSession('telegram', '42', { items: [item(1, 'One'), item(2, 'Two')], index: 0, menu: 'list', quality: null, seasons: null, page: 0, adding: false, list: true });
      const press = (action: string, photo: boolean) => updates.push({ update_id: ++n, callback_query: { id: 'q', from: person, chat_instance: 'c', data: `s:${id}:${action}`, message: { message_id: 1000, date: 1, chat: { id: 42, type: 'private' }, ...(photo ? { photo: [{}] } : {}) } } });
      const photos = sent('sendPhoto').length;
      press('list', false);
      await until(() => sent('sendPhoto').length > photos);
      const first = String(sent('sendPhoto').at(-1)!.body);
      assert.match(first, /pocketarr\.jpg/);
      assert.match(first, /"text":"One".*"text":"Two".*"text":"Cancel"/);
      const edits = sent('editMessageMedia').length;
      press('go:1', true);
      await until(() => sent('editMessageMedia').length > edits);
      const card = String(sent('editMessageMedia').at(-1)!.body);
      assert.match(card, /pocketarr\.jpg/);
      assert.match(card, /"text":"＋ Request Movie".*"text":"◀ Previous"/);
      assert.doesNotMatch(card, /Next ▶/);
      // The title is in the picture, so it isn't written below it again.
      assert.doesNotMatch(card, /<b>🎬 Two/);
      press('list', true);
      await until(() => sent('editMessageMedia').length > edits + 1);
      assert.match(String(sent('editMessageMedia').at(-1)!.body), /pocketarr\.jpg/);
    } finally { globalThis.fetch = real; }
  });

  it('draws the downloads, and says when one started without being asked', async () => {
    const photos = sent('sendPhoto').length;
    say('/queue');
    await until(() => sent('sendPhoto').length > photos);
    assert.match(String(sent('sendPhoto').at(-1)!.body), /pocketarr\.jpg[\s\S]*"text":"Refresh"|"text":"Refresh"[\s\S]*pocketarr\.jpg/);

    const live = w.engine.outbox.live.get('telegram')!;
    const target = { personId: '42', chatId: null, group: false };
    const list = (await w.engine.downloads.all(false))!;
    const view = w.engine.downloads.started({ lang: 'en', say: speak('en') }, list, false);
    const message = await live.send(target, view);
    assert.equal(message, '["42",1000,true]');
    const edits = sent('editMessageMedia').length;
    assert.equal(await live.update(message, view), true);
    assert.equal(sent('editMessageMedia').length, edits + 1);
    await live.remove(message);
    assert.equal(sent('deleteMessage').at(-1)!.body.message_id, 1000);
  });

  it('keeps the poster after adding, and only changes the words', async () => {
    const press = (data: string) => updates.push({ update_id: ++n, callback_query: { id: 'q', from: person, chat_instance: 'c', data, message: { message_id: 1000, date: 1, chat: { id: 42, type: 'private' }, photo: [{}] } } });
    const buttons = (body: any) => body.reply_markup.inline_keyboard.flat();
    const cards = sent('sendPhoto').length;
    say('/movie Dune');
    await until(() => sent('sendPhoto').length > cards);
    const words = sent('sendMessage').length;
    const deleted = sent('deleteMessage').length;
    let body = sent('sendPhoto').at(-1)!.body;
    // Add, pick the first quality, use it once.
    for (const pick of [/Request/, /1080|HD/i, /once|this time/i]) {
      const button = buttons(body).find((b: any) => pick.test(b.text));
      if (!button) break;
      const count = sent('editMessageCaption').length;
      press(button.callback_data);
      await until(() => sent('editMessageCaption').length > count);
      body = sent('editMessageCaption').at(-1)!.body;
    }
    assert.match(body.caption, /Dune/);
    assert.match(body.caption, /asked the admin/);
    assert.equal(buttons(body).length, 0);
    assert.equal(sent('sendMessage').length, words);
    assert.equal(sent('deleteMessage').length, deleted);
  });

  it('ignores commands meant for another bot', async () => {
    const before = sent('sendPhoto').length;
    say('/movie@OtherBot Dune', { id: -5, type: 'group' });
    say('/help', { id: -5, type: 'group' });
    const count = sent('sendMessage').length;
    await until(() => sent('sendMessage').length > count);
    assert.equal(sent('sendPhoto').length, before);
  });

  it('falls back to words when a poster cannot be used', async () => {
    badPoster = true;
    const count = sent('sendMessage').length;
    say('/movie Dune');
    await until(() => sent('sendMessage').length > count);
    assert.match(sent('sendMessage').at(-1)!.body.text, /Dune \(2021\)/);
  });

  it('comes back after another copy of the bot took over', async () => {
    conflict = true;
    await until(() => w.logs.some((l) => l.includes('409')));
    conflict = false;
    const count = sent('sendMessage').length;
    say('/help');
    await until(() => sent('sendMessage').length > count);
  });

  it('stays within the length limit', () => {
    const html = toHtml({ title: 'T'.repeat(300), text: '&'.repeat(3000) }, 1024);
    assert.ok(html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').length <= 1024);
  });
});

describe('settings', () => {
  it('names every mistake at once', () => {
    assert.throws(() => readConfig({ RADARR_URL: 'radarr:7878' }), /RADARR_URL must start[\s\S]*RADARR_API_KEY is missing[\s\S]*TELEGRAM_BOT_TOKEN/);
  });
  it('understands quality names', () => {
    const q = [{ id: 1, name: 'HD-1080p' }, { id: 2, name: 'Ultra-HD' }, { id: 3, name: 'HD - 720p/1080p' }];
    assert.equal(matchQuality(q, '4K')!.id, 2);
    assert.equal(matchQuality(q, '1080')!.id, 1);
    assert.equal(matchQuality(q, '720p')!.id, 3);
    assert.equal(matchQuality(q, 'dvd'), null);
  });
});
