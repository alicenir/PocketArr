import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Engine, type EngineOptions } from '../src/core/engine.ts';
import { Store } from '../src/core/store.ts';
import type { Incoming, Platform, Reply, View } from '../src/core/types.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import type { Library } from '../src/library/types.ts';

export interface Call { method: string; path: string; query: URLSearchParams; body: any; headers: IncomingMessage['headers'] }

export async function serve(answer: (call: Call) => unknown): Promise<{ url: string; calls: Call[]; close: () => Promise<void> }> {
  const calls: Call[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const raw = Buffer.concat(chunks).toString();
      const json = req.headers['content-type']?.includes('json');
      const call: Call = { method: req.method!, path: url.pathname, query: url.searchParams, body: json && raw ? JSON.parse(raw) : raw, headers: req.headers };
      calls.push(call);
      let status = 200;
      let result: unknown;
      try { result = answer(call); } catch (error) { status = Number((error as Error).message) || 500; result = (error as { body?: unknown }).body ?? { error: 'fake failure' }; }
      if (result === undefined && status === 200) { status = 404; result = { error: 'not found' }; }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

const poster = (n: number) => `https://image.example/${n}.jpg`;

/** Radarr with a few movies. Behaves like the real one for the calls we make. */
export async function fakeRadarr() {
  const known = [
    { title: 'Dune', year: 2021, tmdbId: 438631, imdbId: 'tt1160419', runtime: 155, overview: 'Spice & <sand>.', genres: ['Science Fiction', 'Adventure', 'Drama'], ratings: { imdb: { value: 8 } }, youTubeTrailerId: 'abc', remotePoster: poster(1), titleSlug: 'dune', inCinemas: '2021-10-22T00:00:00Z' },
    { title: 'Dune', year: 1984, tmdbId: 841, runtime: 137, overview: 'The older one.', remotePoster: poster(2), titleSlug: 'dune-1984' },
    { title: "Ocean's Eleven", year: 2001, tmdbId: 161, runtime: 116, overview: 'A heist.', remotePoster: poster(3), titleSlug: 'oceans-eleven' },
  ];
  const state = { movies: [] as any[], profiles: [{ id: 1, name: 'HD-1080p' }, { id: 2, name: 'Ultra-HD 2160p' }, { id: 3, name: 'HD-720p' }], down: false, left: 2, programLeft: 2, refreshing: 0, queued: null as any[] | null };
  const server = await serve(({ method, path, query, body, headers }) => {
    if (state.down) throw new Error('503');
    if (headers['x-api-key'] !== 'rkey') throw new Error('401');
    const p = path.replace('/api/v3', '');
    if (p === '/movie/lookup') {
      const term = query.get('term')!.toLowerCase();
      return known.filter((m) => (term.startsWith('tmdb:') ? m.tmdbId === Number(term.slice(5)) : m.title.toLowerCase().includes(term)))
        .map((m) => ({ ...m, id: state.movies.find((x) => x.tmdbId === m.tmdbId)?.id ?? 0 }));
    }
    if (p === '/movie' && method === 'GET') return state.movies.filter((m) => m.tmdbId === Number(query.get('tmdbId')));
    if (p === '/movie' && method === 'POST') {
      if (state.movies.some((m) => m.tmdbId === body.tmdbId)) throw new Error('400');
      const movie = { ...body, id: state.movies.length + 1, hasFile: false };
      state.movies.push(movie);
      return movie;
    }
    if (p.startsWith('/movie/') && method === 'DELETE') { state.movies = state.movies.filter((m) => m.id !== Number(p.slice(7))); return {}; }
    if (p === '/qualityprofile') return state.profiles;
    if (p === '/rootfolder') return [{ id: 1, path: '/movies' }];
    if (p === '/queue') return { records: state.queued ?? [{ downloadId: 'SABnzbd_nzo_dune', title: 'x', size: 8 * 1024 ** 3, sizeleft: state.left * 1024 ** 3, timeleft: '00:10:00', status: 'downloading', movie: { title: 'Dune', tmdbId: 438631 } }] };
    if (p.startsWith('/queue/') && method === 'DELETE') { state.queued = (state.queued ?? []).filter((r) => r.id !== Number(p.slice(7))); return {}; }
    // Like the real one, it repeats old numbers until it has looked at the download program.
    if (p === '/command') { if (body.name === 'RefreshMonitoredDownloads') state.refreshing = 2; return { id: 7, status: 'queued' }; }
    if (p === '/command/7') { if (--state.refreshing > 0) return { id: 7, status: 'started' }; state.left = state.programLeft; return { id: 7, status: 'completed' }; }
    return undefined;
  });
  return { ...server, state };
}

/** Sonarr with one long show and one short one. */
export async function fakeSonarr() {
  const make = (title: string, tvdbId: number, seasons: number) => ({
    title, year: 2022, tvdbId, tmdbId: tvdbId + 1, runtime: 50, overview: `${title} overview`, remotePoster: poster(tvdbId),
    seasons: Array.from({ length: seasons + 1 }, (_, n) => ({ seasonNumber: n, monitored: true })),
  });
  const known = [make('Severance', 371980, 2), make('Long Show', 500, 30)];
  const state = { series: [] as any[], profiles: [{ id: 5, name: 'WEB-1080p' }, { id: 6, name: 'WEB-2160p' }] };
  const server = await serve(({ method, path, query, body, headers }) => {
    if (headers['x-api-key'] !== 'skey') throw new Error('401');
    const p = path.replace('/api/v3', '');
    if (p === '/series/lookup') {
      const term = query.get('term')!.toLowerCase();
      return known.filter((m) => (term.startsWith('tvdb:') ? m.tvdbId === Number(term.slice(5)) : m.title.toLowerCase().includes(term)))
        .map((m) => ({ ...m, id: state.series.find((x) => x.tvdbId === m.tvdbId)?.id }));
    }
    if (p === '/series' && method === 'GET') return state.series.filter((m) => m.tvdbId === Number(query.get('tvdbId')));
    if (p === '/series' && method === 'POST') { const s = { ...body, id: state.series.length + 1 }; state.series.push(s); return s; }
    if (p.startsWith('/series/') && method === 'PUT') { state.series = state.series.map((s) => (s.id === Number(p.slice(8)) ? body : s)); return body; }
    if (p === '/qualityprofile') return state.profiles;
    if (p === '/rootfolder') return [{ id: 1, path: '/tv' }];
    if (p === '/languageprofile') return undefined;
    if (p === '/queue') return { records: [] };
    if (p === '/command') return {};
    return undefined;
  });
  return { ...server, state };
}

/** One person in one app, pressing buttons by their label. */
export class Person {
  view: View | undefined;
  reply: Reply | null = null;
  readonly #engine: Engine;
  readonly from: Incoming;

  constructor(engine: Engine, personId: string, platform: Platform = 'telegram', extra: Partial<Incoming> = {}) {
    this.#engine = engine;
    this.from = { platform, personId, chatId: `chat-${personId}`, isPrivate: true, name: `App name ${personId}`, ...extra };
  }

  async #take(reply: Reply | null) {
    this.reply = reply;
    // The way a person reads it: the story belongs to the text.
    if (reply?.view) this.view = { ...reply.view, text: [reply.view.text, reply.view.details, reply.view.about].filter(Boolean).join('\n\n') };
    return reply;
  }
  async send(text: string, extra: Partial<Incoming> = {}): Promise<string> {
    await this.#take(await this.#engine.handle({ ...this.from, ...extra, text }));
    return (this.reply?.view && this.view?.text) || this.reply?.notice || '';
  }
  labels(): string[] { return (this.view?.buttons ?? []).flat().map((b) => b.label); }
  actionOf(label: string): string {
    const button = (this.view?.buttons ?? []).flat().find((b) => b.label.includes(label));
    if (!button?.action) throw new Error(`No button "${label}" in: ${this.labels().join(' | ')}`);
    return button.action;
  }
  async act(action: string, extra: Partial<Incoming> = {}): Promise<string> {
    await this.#take(await this.#engine.handle({ ...this.from, ...extra, action }));
    return this.reply?.notice ?? (this.reply?.view && this.view?.text) ?? '';
  }
  press(label: string): Promise<string> { return this.act(this.actionOf(label)); }
}

export async function world(options: { library?: Library; engine?: EngineOptions } = {}) {
  const radarr = await fakeRadarr();
  const sonarr = await fakeSonarr();
  const store = new Store(':memory:');
  const logs: string[] = [];
  const library = options.library ?? new ArrLibrary({ url: radarr.url, apiKey: 'rkey' }, { url: `${sonarr.url}/`, apiKey: 'skey' });
  const engine = new Engine(store, library, { log: (m) => logs.push(m), ...options.engine });
  const admin = new Person(engine, 'admin');
  await admin.send(engine.adminCode()!);
  const join = async (name: string, role = '', platform: Platform = 'telegram') => {
    const text = await admin.send(`/invite ${name} ${role}`);
    const person = new Person(engine, name, platform);
    await person.send(/Code: (\w+)/.exec(text)![1]!);
    return person;
  };
  return { radarr, sonarr, store, engine, admin, join, logs, close: async () => { store.close(); await Promise.all([radarr.close(), sonarr.close()]); } };
}

/** SABnzbd with one download from Radarr and one of someone's own. */
export async function fakeSabnzbd() {
  const state = { paused: false, kbpersec: '0.00', slots: [{ nzo_id: 'SABnzbd_nzo_dune', status: 'Downloading' } as { nzo_id: string; status: string; mb?: string; mbleft?: string; timeleft?: string }, { nzo_id: 'SABnzbd_nzo_private', status: 'Downloading' }], hostname: true, down: false };
  const server = await serve(({ method, path, body }) => {
    if (state.down) throw new Error('500');
    const q = new URLSearchParams(body);
    if (method !== 'POST' || path !== '/api' || q.get('output') !== 'json') return undefined;
    if (!state.hostname) return 'Access denied - Hostname verification failed: https://sabnzbd.org/hostname-check';
    if (q.get('mode') === 'version') return { version: '4.5.5' };
    if (q.get('apikey') !== 'sabkey') return { status: false, error: 'API Key Incorrect' };
    if (q.get('mode') === 'resume') { state.paused = false; return { status: true }; }
    if (q.get('mode') !== 'queue') return undefined;
    const ids = q.get('value')?.split(',') ?? [];
    const mine = state.slots.filter((s) => ids.includes(s.nzo_id));
    switch (q.get('name')) {
      case 'pause': for (const s of mine) s.status = 'Paused'; break;
      case 'resume': for (const s of mine) s.status = 'Downloading'; break;
      case 'delete': if (q.get('del_files') === '1') state.slots = state.slots.filter((s) => !mine.includes(s)); break;
      default: return { queue: { paused: state.paused, kbpersec: state.kbpersec, slots: state.slots } };
    }
    return { status: mine.length > 0, nzo_ids: mine.map((s) => s.nzo_id) };
  });
  return { ...server, state };
}
