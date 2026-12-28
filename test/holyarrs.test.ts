import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readConfig } from '../src/config.ts';
import { Engine } from '../src/core/engine.ts';
import { Store } from '../src/core/store.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import { probe } from '../src/page/probe.ts';
import { Runtime } from '../src/runtime.ts';
import { Sabnzbd } from '../src/library/sabnzbd.ts';
import { fakeRadarr, fakeSabnzbd, fakeSonarr, Person, serve } from './fakes.ts';

/** Follows HolyArrs 1.4.19: app/backend/internal/arrapi in its source. */
async function fakeHolyarrs() {
  const state = { on: true, movies: [] as any[], shows: [] as any[], searched: [] as string[], folder: undefined as string | undefined, queue: [] as any[], removed: [] as string[] };
  const movie = { title: 'Dune', year: 2021, tmdbId: 438631, hasFile: false, youTubeTrailerId: '', images: [], ratings: { imdb: { value: 0 }, tmdb: { value: 7.8 } } };
  const show = { title: 'Severance', year: 2022, tvdbId: 371980, tmdbId: 95396, images: [], monitored: true, seasons: [0, 1, 2].map((seasonNumber) => ({ seasonNumber, monitored: seasonNumber > 0 })) };
  const server = await serve(({ method, path, query, body, headers }) => {
    const [, side, p] = /^\/(radarr|sonarr)\/api\/v3(\/.*)$/.exec(path) ?? [];
    if (!state.on || !side) return undefined;
    if (headers['x-api-key'] !== `${side}-key`) throw new Error('401');
    if (p === '/system/status') return { appName: side === 'radarr' ? 'Radarr' : 'Sonarr', instanceName: 'HolyArrs', version: side === 'radarr' ? '5.0.99.0' : '4.0.99.0' };
    if (p === '/rootfolder') return [{ id: 1, path: side === 'radarr' ? '/movies' : '/tv' }];
    if (p === '/qualityprofile') return [{ id: 1, name: 'Best' }, { id: 2, name: 'Small' }];
    if (p === '/languageprofile') return side === 'sonarr' ? [{ id: 1 }] : undefined;
    if (p === '/queue') return { records: state.queue };
    if (p?.startsWith('/queue/') && method === 'DELETE') {
      const row = state.queue.find((r) => r.id === Number(p.slice(7)));
      if (!row) return undefined;
      state.queue = state.queue.filter((r) => r.downloadId !== row.downloadId);
      state.removed.push(`${side} ${row.downloadId} ${query.get('removeFromClient')} ${query.get('blocklist')}`);
      return {};
    }
    if (p === '/command') { state.searched.push(`${body.name} ${body.seasonNumber ?? ''}`.trim()); return { id: 2147483647, status: 'completed' }; }
    if (p === '/movie/lookup') return [movie];
    if (p === '/movie' && method === 'GET') return state.movies.filter((m) => m.tmdbId === Number(query.get('tmdbId')));
    if (p === '/movie' && method === 'POST') {
      state.folder = body.rootFolderPath;
      state.movies.push({ ...movie, id: 1, monitored: body.monitored });
      if (body.addOptions.searchForMovie) state.searched.push('movie');
      return state.movies[0];
    }
    if (p === '/series/lookup') return [show];
    if (p === '/series' && method === 'GET') return state.shows.filter((m) => m.tvdbId === Number(query.get('tvdbId')));
    if (p === '/series' && method === 'POST') {
      // The choice wins over the list of seasons, and "skip" wants nothing.
      const { monitor, searchForMissingEpisodes } = body.addOptions;
      const wants = (s: any) => (monitor === 'all' ? s.seasonNumber > 0 : monitor === 'skip' || monitor === 'none' ? false : s.monitored);
      const seasons = body.seasons.map((s: any) => ({ seasonNumber: s.seasonNumber, monitored: wants(s), statistics: { episodeFileCount: 0, episodeCount: wants(s) ? 9 : 0 } }));
      state.shows.push({ ...show, id: 1, seasons });
      if (searchForMissingEpisodes && monitor !== 'skip' && monitor !== 'none') state.searched.push(...seasons.filter((s: any) => s.monitored).map((s: any) => `season ${s.seasonNumber}`));
      return state.shows[0];
    }
    if (p === '/series/1' && method === 'PUT') { state.shows = [body]; return body; }
    return undefined;
  });
  return { ...server, state };
}

const settings = (url: string) => ({ TELEGRAM_BOT_TOKEN: 'x', HOLYARRS_URL: url, HOLYARRS_MOVIES_KEY: 'radarr-key', HOLYARRS_SHOWS_KEY: 'sonarr-key' });
const libraryOf = (env: Record<string, string>) => { const c = readConfig(env); return new ArrLibrary(c.radarr, c.sonarr); };

describe('HolyArrs', () => {
  let holy: Awaited<ReturnType<typeof fakeHolyarrs>>;
  beforeEach(async () => { holy = await fakeHolyarrs(); });
  afterEach(() => holy.close());

  it('looks only for the chosen seasons, and later for one more', async () => {
    const library = libraryOf(settings(holy.url));
    const wanted = () => holy.state.shows[0].seasons.filter((s: any) => s.monitored).map((s: any) => s.seasonNumber);
    await library.add({ kind: 'series', key: 371980, qualityId: 1, seasons: [2] });
    assert.deepEqual(wanted(), [2]);
    assert.deepEqual(holy.state.searched, ['season 2']);
    await library.add({ kind: 'series', key: 371980, qualityId: 1, seasons: [1] });
    assert.deepEqual(wanted(), [1, 2]);
    assert.deepEqual(holy.state.searched, ['season 2', 'SeasonSearch 1']);
  });

  it('adds movies and whole shows', async () => {
    const library = libraryOf(settings(`${holy.url}/radarr/`));
    const [dune] = await library.search('movie', 'Dune');
    assert.equal(dune!.rating, 7.8);
    assert.equal(dune!.trailer, undefined);
    await library.add({ kind: 'movie', key: 438631, qualityId: 1, seasons: null });
    await library.add({ kind: 'series', key: 371980, qualityId: 1, seasons: null });
    assert.deepEqual(holy.state.searched, ['movie', 'season 1', 'season 2']);
    assert.equal(holy.state.folder, '', 'HolyArrs chooses a folder it can use');
    holy.state.movies = [];
    await libraryOf({ ...settings(holy.url), HOLYARRS_MOVIES_FOLDER: '/mine' }).add({ kind: 'movie', key: 438631, qualityId: 1, seasons: null });
    assert.equal(holy.state.folder, '/mine');
    assert.equal((await library.get('movie', 438631))!.inLibrary, true);
    assert.deepEqual(await library.queue(true), []);
  });

  it('is told when a download is deleted in the chat, so it does not get another', async () => {
    const row = { downloadId: 'SABnzbd_nzo_dune', title: 'x', size: 100, sizeleft: 91, seasonNumber: 1, series: { title: 'Severance', tvdbId: 371980 } };
    holy.state.queue = [{ ...row, id: 7000 }, { ...row, id: 7001 }];
    const sab = await fakeSabnzbd();
    const store = new Store(':memory:');
    try {
      const c = readConfig({ ...settings(holy.url), HOLYARRS_MOVIES_KEY: '' });
      const engine = new Engine(store, new ArrLibrary(c.radarr, c.sonarr), { log: () => {}, sabnzbd: new Sabnzbd({ url: sab.url, apiKey: 'sabkey' }) });
      const admin = new Person(engine, 'admin');
      await admin.send(engine.adminCode()!);
      await admin.send('/queue');
      await admin.press('Delete');
      assert.deepEqual(holy.state.removed, [], 'asks first');
      await admin.press('Yes');
      assert.deepEqual(holy.state.removed, ['sonarr SABnzbd_nzo_dune true false'], 'once for the whole pack');
      assert.deepEqual(sab.state.slots.map((s) => s.nzo_id), ['SABnzbd_nzo_private']);
    } finally {
      store.close();
      await sab.close();
    }
  });

  it('takes the place of the other servers, as far as there are keys', () => {
    const old = { RADARR_URL: 'http://radarr', RADARR_API_KEY: 'r', SONARR_URL: 'http://sonarr', SONARR_API_KEY: 's', SEERR_URL: 'http://seerr', SEERR_API_KEY: 'e' };
    const both = readConfig({ ...old, ...settings(holy.url) });
    assert.deepEqual([both.radarr?.url, both.sonarr?.url, both.seerr], [`${holy.url}/radarr`, `${holy.url}/sonarr`, undefined]);
    const one = readConfig({ ...old, ...settings(holy.url), HOLYARRS_SHOWS_KEY: '' });
    assert.deepEqual([one.radarr?.url, one.sonarr?.url, one.seerr], [`${holy.url}/radarr`, 'http://sonarr', undefined]);
    assert.ok(readConfig({ ...old, TELEGRAM_BOT_TOKEN: 'x' }).seerr);
    assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: 'x', HOLYARRS_URL: 'holy' }), /HOLYARRS_URL must start[\s\S]*HOLYARRS_MOVIES_KEY or/);
    assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: 'x', HOLYARRS_MOVIES_KEY: 'k' }), /HOLYARRS_URL is missing/);
  });

  it('explains what is wrong on the setup page', async () => {
    const test = (change = {}) => probe('holyarrs', { ...settings(holy.url), ...change });
    assert.deepEqual(await test(), { ok: true, text: 'Connected to HolyArrs. Saves movies in /movies and shows in /tv.' });
    assert.match((await test({ HOLYARRS_SHOWS_KEY: '' })).text, /There is no key for shows/);
    assert.match((await test({ HOLYARRS_MOVIES_KEY: 'sonarr-key' })).text, /key for movies is wrong/);
    assert.match((await test({ HOLYARRS_URL: '' })).text, /Fill in the address/);
    assert.match((await test({ HOLYARRS_MOVIES_FOLDER: '/data/movies' })).text, /no folder \/data\/movies for movies\. It has \/movies\. Use one of these, or leave/);
    assert.equal((await test({ HOLYARRS_MOVIES_FOLDER: '/Movies/' })).ok, true);
    holy.state.on = false;
    assert.match((await test()).text, /Answer Seerr and Overseerr/);
  });

  it('leaves requests and hidden qualities with the server they were made on', async () => {
    const [radarr, sonarr] = [await fakeRadarr(), await fakeSonarr()];
    const store = new Store(':memory:');
    try {
      const before = new Engine(store, new ArrLibrary({ url: radarr.url, apiKey: 'rkey' }, { url: sonarr.url, apiKey: 'skey' }), { log: () => {} });
      const admin = new Person(before, 'admin');
      await admin.send(before.adminCode()!);
      const code = /Code: (\w+)/.exec(await admin.send('/invite Dana'))![1]!;
      const dana = new Person(before, 'dana');
      await dana.send(code);
      store.setQuality(1, 'movie', { id: 1, name: 'HD-1080p' });
      store.setQuality(2, 'movie', { id: 1, name: 'HD-1080p' });
      await admin.act('aq:movie:2');
      await dana.send("/movie Ocean's Eleven");
      await dana.press('Request');
      await admin.send('/movie Dune');
      await admin.press('Request');
      store.run('UPDATE requests SET decided = 1, created = 1');
      const statuses = () => store.all<{ status: string }>('SELECT status FROM requests ORDER BY id').map((r) => r.status);
      assert.deepEqual(statuses(), ['pending', 'approved']);

      const after = new Engine(store, libraryOf(settings(holy.url)), { log: () => {} });
      const boss = new Person(after, 'admin');
      await after.requests.check();
      await after.progress.check();
      assert.deepEqual(statuses(), ['pending', 'approved'], 'nothing is given up');
      assert.match(await boss.send('/pending'), /No requests are waiting|nothing/i);
      assert.match(await boss.act('r:1:ok'), /another server/);
      assert.equal(holy.state.movies.length, 0);
      const member = new Person(after, 'dana');
      await member.send('/movie Dune');
      await member.press('Request');
      assert.ok(member.labels().some((l) => l.includes('Small')), 'quality 2 is hidden only on the old server');

      radarr.state.movies[0].hasFile = true;
      await new Engine(store, before.library, { log: () => {} }).requests.check();
      assert.deepEqual(statuses(), ['pending', 'ready']);
    } finally {
      store.close();
      await Promise.all([radarr.close(), sonarr.close()]);
    }
  });

  it('tells the admin why something was refused, and others only that it was', async () => {
    const server = createServer((_, response) => { response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify([{ propertyName: 'RootFolderPath', errorMessage: 'the Library folder is not usable (missing)' }])); });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const store = new Store(':memory:');
    try {
      const engine = new Engine(store, libraryOf(settings(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)), { log: () => {} });
      const admin = new Person(engine, 'admin');
      await admin.send(engine.adminCode()!);
      const dana = new Person(engine, 'dana');
      await dana.send(/Code: (\w+)/.exec(await admin.send('/invite Dana'))![1]!);
      assert.equal(await admin.send('/movie Dune'), "HolyArrs didn't accept that. It says: the Library folder is not usable (missing)");
      assert.equal(await dana.send('/movie Dune'), "The media server didn't accept that. Please tell the admin.");
    } finally {
      store.close();
      server.closeAllConnections();
      server.close();
    }
  });

  it('makes older cards useless after a change of server, but not after a restart', async () => {
    const store = new Store(':memory:');
    const runtime = new Runtime(store, { RADARR_URL: holy.url, RADARR_API_KEY: 'x', TELEGRAM_BOT_TOKEN: '1:x' }, () => {}, holy.url);
    try {
      await runtime.start();
      const id = store.addSession('telegram', '1', { items: [] } as never);
      await runtime.start();
      assert.ok(store.session(id));
      await runtime.save(settings(holy.url));
      assert.equal(store.session(id) ?? null, null);
    } finally {
      await runtime.stop();
      store.close();
    }
  });
});
