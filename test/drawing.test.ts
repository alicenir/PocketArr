import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { draw, mainColor } from '../src/adapters/drawing.ts';
import type { Art, View } from '../src/core/types.ts';
import { languages } from '../src/lang/index.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import { SeerrLibrary } from '../src/library/seerr.ts';
import { serve, world } from './fakes.ts';

describe('the drawings', () => {
  const poster = () => sharp({ create: { width: 500, height: 750, channels: 3, background: '#e02020' } }).jpeg().toBuffer();
  const instead = {};
  const size = async (made: Buffer | null) => { const { width, height } = await sharp(made!).metadata(); return [width, height]; };
  const title = (name: string, more: object = {}): Art => ({ kind: 'title', rtl: false, instead, title: name, poster: 'p', facts: '2021', about: [], rating: '8.0', length: '2 hr', ...more });

  it('are drawn in every language', async () => {
    for (const [lang, strings] of Object.entries(languages)) {
      const rtl = lang === 'he' || lang === 'ar';
      const queue: Art = { kind: 'queue', rtl, instead, heading: strings.queueTitle, items: [{ title: strings.downloadStarted, notes: [strings.paused], percent: 100, paused: true }] };
      assert.deepEqual(await size(await draw(queue, poster)), [1000, 457], lang);
      assert.ok(await draw(title(strings.changeDownload, { rtl, facts: strings.series }), poster), lang);
    }
  });

  it('put the percentage at the far end, on both sides of the world', async () => {
    const bright = async (rtl: boolean, left: number) => {
      const made = await draw({ kind: 'queue', rtl, instead, heading: '', items: [{ title: 'X', notes: [], percent: 88, paused: false }] }, poster);
      const { data } = await sharp(made!).extract({ left, top: 40, width: 150, height: 252 }).greyscale().raw().toBuffer({ resolveWithObject: true });
      return data.filter((v) => v > 230).length;
    };
    assert.ok(await bright(false, 810) > 500);
    assert.ok(await bright(true, 40) > 500);
  });

  it('survive very long titles, odd signs and missing posters', async () => {
    assert.ok(await draw(title('Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(4)), poster));
    assert.ok(await draw(title('A <b> & "very" long title '.repeat(20)), poster));
    const items = Array.from({ length: 10 }, (_, i) => ({ title: `Film ${i} `.repeat(i * 3 + 1), facts: '<b> & "2000"', rating: '', story: '', poster: i ? 'p' : undefined }));
    assert.ok(await draw({ kind: 'ideas', rtl: false, instead, heading: '', items }, poster));
    const nothing = async () => { throw new Error('404'); };
    assert.equal(await draw(title('X'), nothing), null);
    assert.equal(await draw({ kind: 'ideas', rtl: false, instead, heading: '', items }, nothing), null);
  });

  it('show each idea with its poster, and no taller than Telegram shows well', async () => {
    const asked: string[] = [];
    const load = async (url: string) => { asked.push(url); if (url === 'broken') throw new Error('404'); return poster(); };
    const idea = (more: object = {}) => ({ title: 'A', facts: '1999 · Drama · 2h 5m', rating: '8.1', story: 'A long story about a film. '.repeat(40), poster: 'a', ...more });
    const items = [idea(), idea({ poster: 'broken', state: { text: 'Ready to watch', tone: 'ready' } }), idea({ poster: undefined, facts: '', rating: '', story: '', state: { text: 'On its way', tone: 'waiting' } })];
    assert.ok(await draw({ kind: 'ideas', rtl: true, instead, heading: 'X', items }, load));
    assert.deepEqual(asked.sort(), ['a', 'broken']);
    const five = Array.from({ length: 5 }, () => idea());
    const [width, height] = await size(await draw({ kind: 'ideas', rtl: false, instead, heading: 'X', items: five }, load));
    assert.ok(height! / width! < 1.5, `${height}`);
    // However long the story is, a row is as high as its poster.
    assert.deepEqual(await size(await draw({ kind: 'ideas', rtl: false, instead, heading: 'X', items: five.map((item) => ({ ...item, story: 'Short.' })) }, load)), [width, height]);
  });

  it('write the story of an idea beside its poster, on both sides of the world', async () => {
    const letters = async (story: string, rtl = false) => {
      const made = await draw({ kind: 'ideas', rtl, instead, heading: '', items: [{ title: 'A', facts: '', rating: '', story, poster: 'p' }] }, poster);
      const { data } = await sharp(made!).extract({ left: rtl ? 30 : 210, top: 80, width: 760, height: 180 }).greyscale().raw().toBuffer({ resolveWithObject: true });
      return data.filter((v) => v > 170).length;
    };
    const none = await letters('');
    assert.ok(await letters('Spanning the years 1945 to 1955. '.repeat(10)) > none + 3000);
    assert.ok(await letters('סיפור ארוך על סרט אחד. '.repeat(10), true) > (await letters('', true)) + 3000);
    // A story in letters the font doesn't have is left out, and the rest is still drawn.
    assert.equal(await letters('映画の物語'), none);
  });

  it('write the title in the letters of the film, where they can be seen', async () => {
    const plain = (color: string) => sharp({ create: { width: 1280, height: 720, channels: 3, background: color } }).png().toBuffer();
    const logo = await sharp({ create: { width: 500, height: 100, channels: 4, background: '#00000000' } }).composite([{ input: { create: { width: 400, height: 60, channels: 4, background: '#101010' } }, left: 50, top: 20 }]).png().toBuffer();
    const count = async (item: object, back: string, want: (r: number, g: number, b: number) => boolean) => {
      const asked: string[] = [];
      const made = await draw(title('A', { poster: undefined, banner: 'wide', logo: 'logo', ...item }), async (url) => { asked.push(url); return url === 'logo' ? logo : url === 'wide' ? plain(back) : Promise.reject(new Error('404')); });
      const { data } = await sharp(made!).extract({ left: 0, top: 0, width: 1000, height: 562 }).raw().toBuffer({ resolveWithObject: true });
      let n = 0;
      for (let i = 0; i < data.length; i += 3) if (want(data[i]!, data[i + 1]!, data[i + 2]!)) n++;
      return { n, asked };
    };
    const white = (r: number, g: number, b: number) => Math.min(r, g, b) > 230;
    const black = (r: number, g: number, b: number) => Math.max(r, g, b) < 40;
    // A black logo stays black on a bright picture, and becomes white on a dark one.
    assert.ok((await count({}, '#f0f0f0', black)).n > 15000);
    assert.ok((await count({}, '#202830', white)).n > 15000);
    // Without a logo, or with a translated title, the title is written out.
    const broken = await count({ logo: 'broken', title: 'Written' }, '#202830', white);
    assert.ok(broken.n > 1000 && broken.n < 15000, String(broken.n));
    assert.deepEqual((await count({ title: 'לפני הזריחה' }, '#202830', white)).asked, ['wide']);
  });

  it('are left out when the font lacks the letters', async () => {
    assert.equal(await draw(title('千と千尋の神隠し'), poster), null);
    assert.equal(await draw(title('기생충'), poster), null);
  });

  it('take a colour from the poster that white can be read on', () => {
    const [r, g, b] = mainColor(new Uint8Array(Array.from({ length: 100 }, () => [255, 240, 0]).flat()));
    const light = [r, g, b].reduce((sum, v, k) => sum + (v / 255) ** 2.2 * [0.2126, 0.7152, 0.0722][k]!, 0);
    assert.ok(1.05 / (light + 0.05) > 4.5);
    assert.deepEqual(mainColor(new Uint8Array(300)), [42, 56, 74]);
  });

  it('show a title as its whole banner, or as its poster', async () => {
    const asked: string[] = [];
    const load = async (url: string) => { asked.push(url); return poster(); };
    const url = 'https://image.tmdb.org/t/p/w780/a.jpg';
    assert.deepEqual(await size(await draw(title('X', { banner: url }), load)), [1000, 885]);
    assert.deepEqual(asked, ['https://image.tmdb.org/t/p/w1280/a.jpg', 'p']);
    assert.deepEqual(await size(await draw(title('X', { rtl: true }), poster)), [1000, 885]);
    // Two lines more, and a name the font can't write is left out.
    assert.deepEqual(await size(await draw(title('X', { about: ['Director: A', 'Cast: B', 'Cast: 宮崎駿'] }), poster)), [1000, 997]);
  });
});

describe('the logos', () => {
  it('come from Radarr and Sonarr, also with Seerr', async () => {
    const images = [{ coverType: 'fanart', remoteUrl: 'https://x/wide.jpg' }, { coverType: 'clearlogo', remoteUrl: 'https://x/logo.png' }];
    const arr = await serve(({ path }) => (path.endsWith('/lookup') ? [{ title: 'Dune', tmdbId: 438631, tvdbId: 5, images }] : []));
    const seerr = await serve(({ path }) => (path === '/api/v1/tv/7' ? { id: 7, name: 'Dune', externalIds: { tvdbId: 5 } } : undefined));
    const downloads = new ArrLibrary({ url: arr.url, apiKey: 'k' }, { url: arr.url, apiKey: 'k' });
    try {
      const [found] = await downloads.search('movie', 'Dune');
      assert.deepEqual([found!.banner, found!.logo], ['https://x/wide.jpg', 'https://x/logo.png']);
      const item = { ...found!, logo: undefined };
      const library = new SeerrLibrary({ url: seerr.url, apiKey: 'k' }, downloads);
      assert.equal(await library.logo(item), 'https://x/logo.png');
      assert.equal(await library.logo({ ...item, kind: 'series', key: 7 }), 'https://x/logo.png');
      assert.equal(await new SeerrLibrary({ url: seerr.url, apiKey: 'k' }).logo(item), undefined);
    } finally {
      await Promise.all([arr.close(), seerr.close()]);
    }
  });
});

describe('the message that a download started', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let messages: { to: string; view: View | null; changes: number }[];
  let gone = false;
  const check = () => w.engine.progress.check();
  const tracks = () => w.store.all<{ message: string | null; missing: number | null }>('SELECT * FROM progress');

  beforeEach(async () => {
    w = await world();
    messages = [];
    gone = false;
    w.radarr.state.queued = [];
    w.engine.outbox.live.set('telegram', {
      send: async (to, view) => { messages.push({ to: to.personId, view, changes: 0 }); return String(messages.length - 1); },
      update: async (id, view) => { if (gone) return false; const m = messages[Number(id)]!; m.view = view; m.changes++; return true; },
      remove: async (id) => { messages[Number(id)]!.view = null; },
    });
    await w.admin.send('/movie Dune');
    await w.admin.press('Request');
    if (w.admin.labels().includes('HD-1080p')) { await w.admin.press('HD-1080p'); await w.admin.press('Only this time'); }
    assert.match(w.admin.view!.text, /was added/);
  });
  afterEach(() => w.close());

  it('comes once, follows the progress, and makes room for the alert', async () => {
    await check();
    assert.equal(messages.length, 0);
    w.radarr.state.queued = null;
    await check();
    assert.deepEqual([messages.length, messages[0]!.to, messages[0]!.view!.title], [1, 'admin', 'Download started']);
    assert.match(messages[0]!.view!.text, /75%/);
    await check();
    assert.equal(messages[0]!.changes, 0);
    w.radarr.state.left = w.radarr.state.programLeft = 1;
    await check();
    assert.match(messages[0]!.view!.text, /88%/);
    assert.equal(messages.length, 1);

    w.radarr.state.movies[0].hasFile = true;
    await w.engine.requests.check();
    await check();
    assert.equal(messages[0]!.view, null);
    assert.equal(tracks().length, 0);
  });

  it('waits for a replacement before it says that the download is gone', async () => {
    w.radarr.state.queued = null;
    await check();
    w.radarr.state.queued = [];
    await check();
    assert.ok(tracks()[0]!.missing);
    w.radarr.state.queued = null;
    await check();
    assert.equal(tracks()[0]!.missing, null);
    w.radarr.state.queued = [];
    await check();
    w.store.run('UPDATE progress SET missing = missing - 700000');
    await check();
    assert.match(messages[0]!.view!.text, /already finished or gone/);
    assert.equal(tracks().length, 0);
  });

  it('leaves someone alone who deleted it', async () => {
    w.radarr.state.queued = null;
    await check();
    gone = true;
    w.radarr.state.left = w.radarr.state.programLeft = 1;
    await check();
    await check();
    assert.deepEqual([messages.length, tracks()[0]!.message], [1, null]);
  });

  it('is only about what they asked for', async () => {
    w.radarr.state.queued = [{ downloadId: 'x', size: 10, sizeleft: 5, movie: { title: 'Other', tmdbId: 99 } }];
    await check();
    assert.equal(messages.length, 0);
  });
});
