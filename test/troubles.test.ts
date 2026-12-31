import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { View } from '../src/core/types.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import { SeerrLibrary } from '../src/library/seerr.ts';
import { Person, serve, world } from './fakes.ts';

const TEN_MINUTES = 600_000;

describe('a download that failed or got stuck', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let dana: Person;
  let sent: { to: string; view: View }[];
  const check = () => w.engine.progress.check();
  const later = () => w.store.run('UPDATE troubles SET since = since - ?', TEN_MINUTES + 1);
  const alerts = () => sent.filter((m) => /The download of/.test(m.view.text));
  const rows = () => w.store.all<{ download: string; told: number; since: number }>('SELECT * FROM troubles').map((r) => ({ ...r }));
  const dune = { title: 'Dune', tmdbId: 438631 };
  const stuck = (more: object = {}) => ({
    id: 5, downloadId: 'd1', movieId: 1, size: 10, sizeleft: 0, movie: dune, status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importPending',
    statusMessages: [{ title: 'Dune.2021.1080p', messages: ['No files found are eligible for import in /downloads/Dune.2021.1080p'] }], ...more,
  });
  const fine = { id: 5, downloadId: 'd1', movieId: 1, size: 10, sizeleft: 5, movie: dune, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading' };

  beforeEach(async () => {
    w = await world();
    sent = [];
    w.engine.outbox.apps.set('telegram', async (to, view) => { sent.push({ to: to.personId, view }); });
    w.store.setSetting('rules', { approval: false, movie: 10, series: 5 });
    dana = await w.join('dana');
    await dana.send('/movie Dune');
    await dana.press('Request');
    if (dana.labels().includes('HD-1080p')) { await dana.press('HD-1080p'); await dana.press('Only this time'); }
    assert.match(dana.view!.text, /was added/);
  });
  afterEach(() => w.close());

  it('is told to who asked and to the admins, once, after it had time to move on', async () => {
    w.radarr.state.queued = [stuck()];
    await check();
    await check();
    assert.deepEqual([alerts().length, rows().map((r) => [r.download, r.told])], [0, [['d1', 0]]]);
    assert.match(await dana.send('/queue'), /⚠️ Stuck/);

    later();
    await check();
    const [mine, theirs] = ['dana', 'admin'].map((to) => alerts().find((m) => m.to === to)!.view);
    assert.equal(alerts().length, 2);
    // Only the people who can look at the server get its explanation.
    assert.equal(mine!.text, '⚠️ The download of Dune (2021) is stuck.\nI can look for another version.');
    assert.equal(theirs!.text, '⚠️ The download of Dune (2021) is stuck.\nAsked for by dana.\nThe server says: No files found are eligible for import in /downloads/Dune.2021.1080p\nI can look for another version.');
    assert.deepEqual([mine!.title, mine!.photo, mine!.buttons], ['Dune (2021)', 'https://image.example/1.jpg', [[{ label: '🔄 Try another version', action: 'dl:retry:1' }]]]);

    await check();
    later();
    await check();
    assert.equal(alerts().length, 2);
  });

  it('says so when it failed, and in their own language', async () => {
    await dana.send('/language');
    await dana.press('עברית');
    w.radarr.state.queued = [stuck({ status: 'failed', trackedDownloadState: 'failedPending', statusMessages: [], errorMessage: 'Aborted, cannot be completed' })];
    await check();
    later();
    await check();
    assert.match(alerts().find((m) => m.to === 'admin')!.view.text, /^⚠️ The download of Dune \(2021\) failed\.\nAsked for by dana\.\nThe server says: Aborted, cannot be completed/);
    const hebrew = sent.find((m) => m.to === 'dana' && /ההורדה של/.test(m.view.text))!.view;
    assert.equal(hebrew.text, '⚠️ ההורדה של Dune (2021) נכשלה.\nאפשר לחפש גרסה אחרת.');
    assert.equal(hebrew.buttons![0]![0]!.label, '🔄 לנסות גרסה אחרת');
  });

  it('gives up on it and looks for another version when they ask', async () => {
    w.radarr.state.queued = [stuck()];
    await check();
    later();
    await check();
    const { action } = alerts()[0]!.view.buttons![0]![0]!;

    // Someone who doesn't wait for it has no say. Whoever asked for it too does.
    const eli = await w.join('eli');
    assert.equal(await eli.act(action!), "You can't do that.");
    assert.equal(w.radarr.calls.filter((c) => c.method === 'DELETE').length, 0);

    assert.equal(await dana.act(action!), 'Looking for another version of Dune (2021). I will tell you when it is ready to watch.');
    assert.deepEqual([dana.view!.photo, dana.view!.samePhoto, dana.view!.buttons], ['https://image.example/1.jpg', true, undefined]);
    const gone = w.radarr.calls.find((c) => c.method === 'DELETE')!;
    assert.deepEqual([gone.path, Object.fromEntries(gone.query)], ['/api/v3/queue/5', { removeFromClient: 'true', blocklist: 'true', skipRedownload: 'true' }]);
    assert.deepEqual(w.radarr.calls.filter((c) => c.path === '/api/v3/command' && c.body.name !== 'RefreshMonitoredDownloads').map((c) => c.body), [{ name: 'MoviesSearch', movieIds: [1] }]);

    // The button is old now.
    assert.equal(await dana.act(action!), 'That download is already finished or gone.');
    assert.equal(w.radarr.calls.filter((c) => c.method === 'DELETE').length, 1);
    await check();
    assert.deepEqual(rows(), []);
  });

  it('lets a moderator do that for someone else, and nobody for a download that is fine again', async () => {
    const mod = await w.join('mia', 'mod');
    w.radarr.state.queued = [stuck()];
    await check();
    w.radarr.state.queued = [fine];
    assert.equal(await mod.act('dl:retry:1'), 'That download is already finished or gone.');
    assert.equal(w.radarr.calls.filter((c) => c.method === 'DELETE').length, 0);
    w.radarr.state.queued = [stuck()];
    assert.match(await mod.act('dl:retry:1'), /Looking for another version/);
    assert.equal(await mod.act('dl:retry:99'), 'That download is already finished or gone.');
  });

  it('says nothing about one that moved on by itself, or that the server replaced', async () => {
    w.radarr.state.queued = [stuck()];
    await check();
    w.radarr.state.queued = [fine];
    await check();
    assert.deepEqual(rows(), []);
    // The time starts again when it stops again.
    w.radarr.state.queued = [stuck()];
    await check();
    assert.ok(rows()[0]!.since > Date.now() - 5000);
    w.radarr.state.queued = [{ ...fine, id: 6, downloadId: 'd2' }];
    later();
    await check();
    assert.deepEqual([rows(), alerts().length], [[], 0]);
  });

  it('is not brought up again while it is listed, but the next one is', async () => {
    w.radarr.state.queued = [stuck()];
    await check();
    later();
    await check();
    w.radarr.state.queued = [fine];
    await check();
    w.radarr.state.queued = [stuck()];
    await check();
    later();
    await check();
    assert.equal(alerts().length, 2);

    w.radarr.state.queued = [stuck({ id: 6, downloadId: 'd2' })];
    await check();
    later();
    await check();
    assert.deepEqual([alerts().length, rows().map((r) => [r.download, r.told])], [4, [['d2', 1]]]);
  });

  it('is not about what is still downloading, waiting or paused', async () => {
    const radarr = await serve(({ path }) => (path.endsWith('/queue') ? { records } : undefined));
    let records: object[] = [];
    try {
      const library = new ArrLibrary({ url: radarr.url, apiKey: 'k' });
      const told = async (row: object) => { records = [{ downloadId: 'd1', movie: dune, ...row }]; return (await library.queue())![0]!.trouble; };
      for (const status of ['downloading', 'queued', 'paused', 'delay', 'downloadClientUnavailable', 'fallback']) assert.equal(await told({ status, trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading' }), undefined, status);
      // A warning during the download may mean little, and one that is done and fine only waits its turn.
      assert.equal(await told({ status: 'downloading', trackedDownloadStatus: 'warning', trackedDownloadState: 'downloading' }), undefined);
      assert.equal(await told({ status: 'completed', trackedDownloadStatus: 'ok', trackedDownloadState: 'importPending' }), undefined);
      assert.equal(await told({}), undefined);
      assert.deepEqual(await told({ status: 'warning', errorMessage: 'The download is stalled with no connections' }), { kind: 'stuck', reason: 'The download is stalled with no connections', ids: ['d1'] });
      assert.deepEqual(await told({ status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked', statusMessages: [{ title: 'One or more files failed' }] }), { kind: 'stuck', reason: 'One or more files failed', ids: ['d1'] });
      assert.deepEqual(await told({ status: 'completed', trackedDownloadStatus: 'error', trackedDownloadState: 'downloading' }), { kind: 'stuck', reason: '', ids: ['d1'] });
      assert.deepEqual(await told({ status: 'Failed', trackedDownloadState: 'Failed', errorMessage: 'x'.repeat(500) }), { kind: 'failed', reason: 'x'.repeat(300), ids: ['d1'] });
      // Without a name for it there is nothing to take out.
      records = [{ movie: dune, status: 'failed' }];
      assert.equal((await library.queue())![0]!.trouble, undefined);
    } finally { await radarr.close(); }
  });

  it('looks again for the one episode, or for the season when the download was more of it', async () => {
    const show = { title: 'Severance', tvdbId: 371980 };
    const row = (id: number, downloadId: string, episodeId: number, more: object = {}) => ({ id, downloadId, seriesId: 3, episodeId, seasonNumber: 2, series: show, status: 'downloading', ...more });
    const records = [row(1, 'pack', 11, { status: 'failed' }), row(2, 'pack', 12, { status: 'failed' }), row(3, 'one', 13, { status: 'warning' }), row(4, 'fine', 14)];
    const sonarr = await serve(({ path }) => (path.endsWith('/queue') ? { records } : {}));
    const radarr = await serve(({ path }) => (path.endsWith('/queue') ? { records: [stuck()] } : {}));
    try {
      const library = new ArrLibrary({ url: radarr.url, apiKey: 'k' }, { url: sonarr.url, apiKey: 'k' });
      const season = (await library.queue())!.find((q) => q.kind === 'series')!;
      // Only the downloads that are in trouble, not the others of that season.
      assert.deepEqual(season.trouble, { kind: 'failed', reason: '', ids: ['pack', 'one'] });
      await library.retry('series', season.trouble!.ids);
      const done = sonarr.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path.replace('/api/v3', ''), c.method === 'POST' ? c.body : c.query.get('blocklist')]);
      assert.deepEqual(done, [
        ['DELETE', '/queue/1', 'true'], ['POST', '/command', { name: 'SeasonSearch', seriesId: 3, seasonNumber: 2 }],
        ['DELETE', '/queue/3', 'true'], ['POST', '/command', { name: 'EpisodeSearch', episodeIds: [13] }],
      ]);
      // Through Seerr it is Radarr and Sonarr that do it.
      await new SeerrLibrary({ url: 'http://127.0.0.1:9', apiKey: 'k' }, library).retry('movie', ['d1', 'unknown']);
      assert.deepEqual(radarr.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path.replace('/api/v3', '')]), [['DELETE', '/queue/5'], ['POST', '/command']]);
    } finally { await Promise.all([sonarr.close(), radarr.close()]); }
  });
});
