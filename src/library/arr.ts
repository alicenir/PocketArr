import { Api } from './http.ts';
import { LibraryError, type AddOptions, type Kind, type Library, type MediaItem, type Quality, type QueueItem } from './types.ts';

export interface ArrConfig {
  url: string;
  apiKey: string;
  rootFolder?: string | undefined;
  /** HolyArrs answers like Radarr at /radarr and like Sonarr at /sonarr, with a few differences. */
  holyarrs?: boolean;
}

interface ArrImage { coverType: string; remoteUrl?: string }
interface ArrSeason {
  seasonNumber: number;
  monitored: boolean;
  statistics?: { episodeFileCount: number; episodeCount: number };
}
interface ArrItem {
  id?: number;
  title: string;
  year?: number;
  runtime?: number;
  overview?: string;
  remotePoster?: string;
  images?: ArrImage[];
  tmdbId?: number;
  tvdbId?: number;
  imdbId?: string;
  genres?: string[];
  /** Radarr has one for each site, Sonarr only one. */
  ratings?: { value?: number; imdb?: { value: number }; tmdb?: { value: number } };
  youTubeTrailerId?: string;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
  firstAired?: string;
  hasFile?: boolean;
  monitored?: boolean;
  seasons?: ArrSeason[];
  [key: string]: unknown;
}
interface ArrDownload {
  id?: number;
  downloadId?: string;
  title?: string;
  size?: number;
  sizeleft?: number;
  timeleft?: string;
  movie?: ArrItem;
  series?: ArrItem;
  movieId?: number;
  seriesId?: number;
  episodeId?: number;
  seasonNumber?: number;
  /** What the download program says: downloading, completed, failed, warning and others. */
  status?: string;
  /** How taking it into the library goes: ok, warning or error. */
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  statusMessages?: { title?: string; messages?: string[] }[];
  errorMessage?: string;
}
interface ArrQueue { records: ArrDownload[] }

/**
 * A download that doesn't get further by itself. A finished one with a warning waits for someone to look at it,
 * and so does one the download program warns about. While it still downloads, a warning may mean little.
 */
function troubleOf(r: ArrDownload): 'failed' | 'stuck' | undefined {
  const state = r.trackedDownloadState?.toLowerCase();
  const status = r.status?.toLowerCase();
  if (status === 'failed' || state === 'failed' || state === 'failedpending') return 'failed';
  const warned = ['warning', 'error'].includes(r.trackedDownloadStatus?.toLowerCase() ?? '');
  return state === 'importblocked' || status === 'warning' || (status === 'completed' && warned) ? 'stuck' : undefined;
}

const reasonOf = (r: ArrDownload): string =>
  (r.errorMessage || r.statusMessages?.flatMap((m) => (m.messages?.length ? m.messages : m.title ?? []))[0] || '').slice(0, 300);

const imageOf = (images: ArrImage[] | undefined, type: 'poster' | 'fanart' | 'clearlogo') => images?.find((i) => i.coverType.toLowerCase() === type)?.remoteUrl;

function toItem(kind: Kind, raw: ArrItem, complete: boolean): MediaItem {
  const seasons = (raw.seasons ?? []).map((s) => {
    const files = s.statistics?.episodeFileCount ?? 0;
    return { number: s.seasonNumber, wanted: !!raw.id && s.monitored, aired: (s.statistics?.episodeCount ?? 0) > 0, available: files > 0 && files >= (s.statistics?.episodeCount ?? 0) };
  });
  const wanted = seasons.filter((s) => s.wanted && s.aired);
  return {
    kind,
    key: (kind === 'movie' ? raw.tmdbId : raw.tvdbId) ?? 0,
    title: raw.title,
    year: raw.year || undefined,
    runtime: raw.runtime || undefined,
    overview: raw.overview ?? '',
    poster: raw.remotePoster || imageOf(raw.images, 'poster'),
    banner: imageOf(raw.images, 'fanart'),
    logo: imageOf(raw.images, 'clearlogo'),
    tmdbId: raw.tmdbId || undefined,
    imdbId: raw.imdbId || undefined,
    rating: raw.ratings?.imdb?.value || raw.ratings?.tmdb?.value || raw.ratings?.value || undefined,
    genres: raw.genres ?? [],
    trailer: raw.youTubeTrailerId ? `https://www.youtube.com/watch?v=${encodeURIComponent(raw.youTubeTrailerId)}` : undefined,
    released: raw.inCinemas || raw.digitalRelease || raw.physicalRelease || raw.firstAired || undefined,
    inLibrary: !!raw.id,
    available: kind === 'movie' ? !!raw.hasFile : wanted.length > 0 && wanted.every((s) => s.available),
    seasons,
    complete,
  };
}

export const percentDone = (size: number, left: number) => (size ? Math.min(Math.max(Math.round((1 - left / size) * 100), 0), 100) : 0);

/** Reads "00:01:59" or "1.02:30:00" (one day and more), rounded up. */
function minutes(time = ''): number {
  const [, d = 0, h = 0, m = 0, s = 0] = /^(?:(\d+)\.)?(\d+):(\d+):(\d+)/.exec(time) ?? [];
  return Math.ceil(Number(d) * 1440 + Number(h) * 60 + Number(m) + Number(s) / 60);
}

const FRESH_FOR = 3000;
const MAX_WAIT = 4000;

/** Talks to Radarr (movies) or Sonarr (series), or to HolyArrs in their place. Their APIs are the same apart from a few names. */
export class Arr {
  readonly kind: Kind;
  readonly name: string;
  readonly #isHoly: boolean;
  readonly #api: Api;
  readonly #path: string;
  readonly #idName: 'tmdbId' | 'tvdbId';
  readonly #rootFolder: string | undefined;
  #asked: { at: number; done: Promise<void> } | undefined;

  constructor(kind: Kind, config: ArrConfig) {
    this.kind = kind;
    this.#isHoly = !!config.holyarrs;
    this.name = this.#isHoly ? 'HolyArrs' : kind === 'movie' ? 'Radarr' : 'Sonarr';
    this.#api = new Api(this.name, config.url, '/api/v3', config.apiKey);
    this.#path = kind === 'movie' ? '/movie' : '/series';
    this.#idName = kind === 'movie' ? 'tmdbId' : 'tvdbId';
    this.#rootFolder = config.rootFolder;
  }

  get source(): string { return this.#isHoly ? 'holyarrs' : ''; }

  /** The program's own name and version, and where it saves. */
  async about(): Promise<{ name: string; version: string; folder: string; folders: string[] }> {
    const { appName, version } = await this.#api.get<{ appName?: string; version?: string }>('/system/status');
    const folders = await this.#api.get<{ path: string }[]>('/rootfolder');
    return { name: appName ?? '?', version: version ?? '?', folder: this.#rootFolder ?? folders[0]?.path ?? '', folders: folders.map((f) => f.path) };
  }

  async search(term: string): Promise<MediaItem[]> {
    const found = await this.#api.get<ArrItem[]>(`${this.#path}/lookup`, { term });
    return found.map((raw) => toItem(this.kind, raw, !raw.id)).filter((item) => item.key > 0);
  }

  async #owned(key: number): Promise<ArrItem | undefined> {
    const found = await this.#api.get<ArrItem[]>(this.#path, { [this.#idName]: key });
    return found.find((raw) => raw[this.#idName] === key);
  }

  async #lookup(key: number): Promise<ArrItem | undefined> {
    const found = await this.#api.get<ArrItem[]>(`${this.#path}/lookup`, { term: `${this.kind === 'movie' ? 'tmdb' : 'tvdb'}:${key}` });
    return found.find((raw) => raw[this.#idName] === key);
  }

  /** Only when it is in the library already. */
  async owned(key: number): Promise<MediaItem | null> {
    const raw = await this.#owned(key);
    return raw ? toItem(this.kind, raw, true) : null;
  }

  async get(key: number): Promise<MediaItem | null> {
    const raw = (await this.#owned(key)) ?? (await this.#lookup(key));
    return raw ? toItem(this.kind, raw, true) : null;
  }

  async qualities(): Promise<Quality[]> {
    const profiles = await this.#api.get<Quality[]>('/qualityprofile');
    return profiles.map(({ id, name }) => ({ id, name }));
  }

  async #root(): Promise<string> {
    if (this.#rootFolder) return this.#rootFolder;
    // HolyArrs then takes its own default, or the first folder it can use.
    if (this.#isHoly) return '';
    const [first] = await this.#api.get<{ path: string }[]>('/rootfolder');
    if (!first) throw new LibraryError('refused', `No root folder is set in ${this.name}`);
    return first.path;
  }

  async #languageProfile(): Promise<number> {
    // Only Sonarr 3 uses this. Newer versions ignore it.
    try {
      return (await this.#api.get<{ id: number }[]>('/languageprofile'))[0]?.id ?? 1;
    } catch {
      return 1;
    }
  }

  async add({ key, qualityId, seasons }: AddOptions): Promise<void> {
    const owned = await this.#owned(key);
    if (owned) return this.#extend(owned, seasons);

    const raw = await this.#lookup(key);
    if (!raw) throw new LibraryError('refused', `Title ${key} was not found`);
    const common = { ...raw, id: 0, qualityProfileId: qualityId, rootFolderPath: await this.#root(), monitored: true };
    if (this.kind === 'movie') {
      await this.#api.call('POST', '/movie', { body: { ...common, minimumAvailability: 'released', addOptions: { searchForMovie: true } } });
      return;
    }
    await this.#api.call('POST', '/series', {
      body: {
        ...common,
        languageProfileId: await this.#languageProfile(),
        seasonFolder: true,
        seasons: (raw.seasons ?? []).map((s) => ({ ...s, monitored: seasons ? seasons.includes(s.seasonNumber) : s.seasonNumber > 0 })),
        // "skip" tells Sonarr to follow the season choices above. HolyArrs would then want nothing at all, and follows them without it.
        addOptions: { ...(seasons && this.#isHoly ? {} : { monitor: seasons ? 'skip' : 'all' }), searchForMissingEpisodes: true },
      },
    });
  }

  /** The title is already there: turn on and look for the seasons that were asked for. */
  async #extend(owned: ArrItem, seasons: number[] | null): Promise<void> {
    if (this.kind === 'movie') {
      if (!owned.monitored) await this.#api.call('PUT', `/movie/${owned.id}`, { body: { ...owned, monitored: true } });
      if (!owned.hasFile) await this.#api.call('POST', '/command', { body: { name: 'MoviesSearch', movieIds: [owned.id] } });
      return;
    }
    const wanted = (owned.seasons ?? []).filter((s) => (seasons ? seasons.includes(s.seasonNumber) : s.seasonNumber > 0)).map((s) => s.seasonNumber);
    await this.#api.call('PUT', `/series/${owned.id}`, {
      body: { ...owned, monitored: true, seasons: (owned.seasons ?? []).map((s) => ({ ...s, monitored: s.monitored || wanted.includes(s.seasonNumber) })) },
    });
    for (const seasonNumber of wanted) {
      await this.#api.call('POST', '/command', { body: { name: 'SeasonSearch', seriesId: owned.id, seasonNumber } });
    }
  }

  async remove(key: number): Promise<void> {
    const owned = await this.#owned(key);
    if (owned) await this.#api.call('DELETE', `${this.#path}/${owned.id}`, { query: { deleteFiles: true } });
  }

  /** Makes it look at the download programs now. When that fails or takes long, the older numbers have to do. */
  #refresh(): Promise<void> {
    // Several people looking at once need only one.
    if (this.#asked && this.#asked.at > Date.now() - FRESH_FOR) return this.#asked.done;
    const look = async () => {
      const end = Date.now() + MAX_WAIT;
      let command = await this.#api.call<{ id?: number; status?: string }>('POST', '/command', { body: { name: 'RefreshMonitoredDownloads' } });
      while (command?.id && (command.status === 'queued' || command.status === 'started') && Date.now() < end) {
        await new Promise((next) => setTimeout(next, 250));
        command = await this.#api.get(`/command/${command.id}`);
      }
    };
    const tooLong = new Promise<void>((stop) => { setTimeout(stop, MAX_WAIT).unref(); });
    this.#asked = { at: Date.now(), done: Promise.race([look().catch(() => {}), tooLong]) };
    return this.#asked.done;
  }

  /** Radarr and Sonarr notice by themselves. HolyArrs takes a download that disappears for a failed one, and gets another. */
  async cancel(downloadIds: string[]): Promise<void> {
    if (!this.#isHoly) return;
    const { records } = await this.#api.get<ArrQueue>('/queue', { page: 1, pageSize: 1000 });
    for (const downloadId of new Set(downloadIds)) {
      // Every episode of a pack has a row. Removing one removes the whole download.
      const row = records.find((r) => r.downloadId === downloadId);
      if (row?.id) await this.#api.call('DELETE', `/queue/${row.id}`, { query: { removeFromClient: true, blocklist: false } });
    }
  }

  /** Takes the download out, puts its release on the blocklist, and searches again for what it was for. */
  async retry(downloadIds: string[]): Promise<void> {
    const { records } = await this.#api.get<ArrQueue>('/queue', { page: 1, pageSize: 1000 });
    for (const downloadId of new Set(downloadIds)) {
      const rows = records.filter((r) => r.downloadId === downloadId);
      const [row] = rows;
      if (!row?.id) continue;
      // We ask for the new search ourselves, so that it happens whatever the server is set to do after a failure.
      await this.#api.call('DELETE', `/queue/${row.id}`, { query: { removeFromClient: true, blocklist: true, skipRedownload: true } });
      const search = this.kind === 'movie' ? row.movieId && { name: 'MoviesSearch', movieIds: [row.movieId] }
        : rows.length === 1 && row.episodeId ? { name: 'EpisodeSearch', episodeIds: [row.episodeId] }
        : row.seriesId && row.seasonNumber !== undefined && { name: 'SeasonSearch', seriesId: row.seriesId, seasonNumber: row.seasonNumber };
      if (search) await this.#api.call('POST', '/command', { body: search });
    }
  }

  async queue(fresh = false): Promise<QueueItem[]> {
    if (fresh) await this.#refresh();
    const include = this.kind === 'movie' ? 'includeMovie' : 'includeSeries';
    const { records } = await this.#api.get<ArrQueue>('/queue', { page: 1, pageSize: 50, [include]: true });
    // Sonarr lists every episode, also when a whole season is one download.
    const downloads = [...new Map(records.map((r, i) => [r.downloadId ?? i, r])).values()];
    const groups = Map.groupBy(downloads, (r) => `${r.movie?.title ?? r.series?.title ?? r.title} ${r.seasonNumber}`);
    return [...groups.values()].map((group) => {
      const first = group[0]!;
      const about = first.movie ?? first.series;
      const size = group.reduce((sum, r) => sum + (r.size ?? 0), 0);
      const left = group.reduce((sum, r) => sum + (r.sizeleft ?? 0), 0);
      const troubled = group.filter((r) => r.downloadId && troubleOf(r));
      return {
        kind: this.kind,
        title: about?.title ?? first.title ?? '?',
        key: about?.[this.#idName],
        tmdbId: about?.tmdbId,
        season: first.seasonNumber,
        poster: imageOf(about?.images, 'poster'),
        percent: percentDone(size, left),
        ids: group.flatMap((r) => r.downloadId ?? []),
        parts: group.map((r) => ({ id: r.downloadId, size: r.size ?? 0, left: Math.max(r.sizeleft ?? 0, 0) })),
        size,
        left: Math.max(left, 0),
        minutesLeft: Math.max(...group.map((r) => minutes(r.timeleft))) || undefined,
        ...(troubled.length
          ? { trouble: { kind: troubled.some((r) => troubleOf(r) === 'failed') ? 'failed' as const : 'stuck' as const, reason: reasonOf(troubled[0]!), ids: troubled.map((r) => r.downloadId!) } }
          : {}),
      };
    });
  }
}

/** Radarr and Sonarr side by side. Either one may be missing. */
export class ArrLibrary implements Library {
  readonly #movie: Arr | undefined;
  readonly #series: Arr | undefined;

  constructor(radarr?: ArrConfig, sonarr?: ArrConfig) {
    this.#movie = radarr && new Arr('movie', radarr);
    this.#series = sonarr && new Arr('series', sonarr);
  }

  #for(kind: Kind): Arr {
    const arr = kind === 'movie' ? this.#movie : this.#series;
    if (!arr) throw new LibraryError('refused', `Nothing is set up for ${kind}`);
    return arr;
  }

  kinds(): Kind[] {
    return [...(this.#movie ? ['movie' as const] : []), ...(this.#series ? ['series' as const] : [])];
  }
  source(kind: Kind): string { return (kind === 'movie' ? this.#movie : this.#series)?.source ?? ''; }
  search(kind: Kind, term: string): Promise<MediaItem[]> { return this.#for(kind).search(term); }
  get(kind: Kind, key: number): Promise<MediaItem | null> { return this.#for(kind).get(key); }
  /** null when it isn't in the library, or nothing is set up for this kind. */
  async owned(kind: Kind, key: number): Promise<MediaItem | null> { return (await (kind === 'movie' ? this.#movie : this.#series)?.owned(key)) ?? null; }
  qualities(kind: Kind): Promise<Quality[]> { return this.#for(kind).qualities(); }
  add(options: AddOptions): Promise<void> { return this.#for(options.kind).add(options); }
  remove(kind: Kind, key: number): Promise<void> { return this.#for(kind).remove(key); }
  cancel(kind: Kind, downloadIds: string[]): Promise<void> { return this.#for(kind).cancel(downloadIds); }
  retry(kind: Kind, downloadIds: string[]): Promise<void> { return this.#for(kind).retry(downloadIds); }
  async queue(fresh = false): Promise<QueueItem[] | null> {
    const lists = await Promise.all([this.#movie, this.#series].filter((a) => a !== undefined).map((a) => a.queue(fresh)));
    return lists.length ? lists.flat() : null;
  }
}
