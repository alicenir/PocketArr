import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { draw, mainColor } from '../src/adapters/drawing.ts';
import type { Art, View } from '../src/core/types.ts';
import { languages } from '../src/lang/index.ts';
import { world } from './fakes.ts';

describe('the drawings', () => {
  const poster = () => sharp({ create: { width: 500, height: 750, channels: 3, background: '#e02020' } }).jpeg().toBuffer();
  const instead = {};
  const size = async (made: Buffer | null) => { const { width, height } = await sharp(made!).metadata(); return [width, height]; };
  const title = (name: string, more: object = {}): Art => ({ kind: 'title', rtl: false, instead, title: name, poster: 'p', facts: '2021', rating: '8.0', length: '2 hr', ...more });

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
    const items = Array.from({ length: 10 }, (_, i) => ({ title: `Film ${i}`, note: '', poster: i ? 'p' : undefined }));
    assert.ok(await draw({ kind: 'ideas', rtl: false, instead, heading: '', items }, poster));
    const nothing = async () => { throw new Error('404'); };
    assert.equal(await draw(title('X'), nothing), null);
    assert.equal(await draw({ kind: 'ideas', rtl: false, instead, heading: '', items }, nothing), null);
  });

  it('show the banner of each idea, and the poster when there is none', async () => {
    const asked: string[] = [];
    const load = async (url: string) => { asked.push(url); if (url === 'broken') throw new Error('404'); return poster(); };
    const items = [{ title: 'A', note: '1999', poster: 'a', banner: 'wide' }, { title: 'B', note: '', poster: 'b', banner: 'broken' }, { title: 'C', note: '', poster: 'c' }];
    assert.ok(await draw({ kind: 'ideas', rtl: true, instead, heading: 'X', items }, load));
    assert.deepEqual(asked.sort(), ['b', 'broken', 'c', 'wide']);
    // Close to square, because Telegram shrinks tall pictures.
    const five = Array.from({ length: 5 }, () => items[0]!);
    const [width, height] = await size(await draw({ kind: 'ideas', rtl: false, instead, heading: 'X', items: five }, load));
    assert.ok(height! / width! < 1.15, `${height}`);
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
    await w.admin.press('Get it');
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
