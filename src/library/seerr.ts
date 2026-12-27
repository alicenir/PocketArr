import type { ArrLibrary } from './arr.ts';
import { Api } from './http.ts';
import { LibraryError, type AddOptions, type Kind, type Library, type MediaItem, type Quality, type QueueItem } from './types.ts';

// Seerr's MediaStatus
const PENDING = 2;
const AVAILABLE = 5;
const isWanted = (status = 0) => status >= PENDING && status <= AVAILABLE;

interface SeerrMediaInfo {
  id: number;
  tvdbId?: number | null;
  status: number;
  seasons?: { seasonNumber: number; status: number }[];
}
interface SeerrTitle {
  id: number;
  mediaType?: string;
  title?: string;
  name?: string;
  releaseDate?: string;
  firstAirDate?: string;
  overview?: string;
  posterPath?: string | null;
  backdropPath?: string | null;
  runtime?: number;
  episodeRunTime?: number[];
  imdbId?: string;
  voteAverage?: number;
  genres?: { name: string }[];
  externalIds?: { imdbId?: string; tvdbId?: number };
  seasons?: { seasonNumber: number }[];
  /** Only for a single title, not in a search. */
  relatedVideos?: { site: string; key: string; type: string; size: number }[];
  credits?: { cast?: { name: string }[]; crew?: { name: string; job: string }[] };
  createdBy?: { name: string }[];
  mediaInfo?: SeerrMediaInfo;
}
interface SeerrServer { id: number; isDefault: boolean; is4k: boolean; activeDirectory: string }

/** The sharpest trailer. Seerr already looks for one in the person's language first. */
function trailerOf({ relatedVideos }: SeerrTitle): string | undefined {
  const [best] = (relatedVideos ?? []).filter((v) => v.type === 'Trailer' && v.site === 'YouTube' && v.key).sort((a, b) => b.size - a.size);
  return best && `https://www.youtube.com/watch?v=${encodeURIComponent(best.key)}`;
}

function toItem(kind: Kind, raw: SeerrTitle, complete: boolean): MediaItem {
  const status = raw.mediaInfo?.status;
  return {
    kind,
    key: raw.id,
    title: raw.title ?? raw.name ?? '?',
    year: Number((raw.releaseDate ?? raw.firstAirDate ?? '').slice(0, 4)) || undefined,
    runtime: raw.runtime || raw.episodeRunTime?.[0] || undefined,
    overview: raw.overview ?? '',
    poster: raw.posterPath ? `https://image.tmdb.org/t/p/w500${raw.posterPath}` : undefined,
    banner: raw.backdropPath ? `https://image.tmdb.org/t/p/w780${raw.backdropPath}` : undefined,
    tmdbId: raw.id,
    imdbId: raw.imdbId || raw.externalIds?.imdbId || undefined,
    rating: raw.voteAverage || undefined,
    genres: (raw.genres ?? []).map((g) => g.name),
    trailer: trailerOf(raw),
    released: raw.releaseDate || raw.firstAirDate || undefined,
    makers: (kind === 'movie' ? (raw.credits?.crew ?? []).filter((c) => c.job === 'Director') : raw.createdBy ?? []).slice(0, 2).map((c) => c.name),
    cast: (raw.credits?.cast ?? []).slice(0, 3).map((c) => c.name),
    inLibrary: isWanted(status),
    available: status === AVAILABLE,
    seasons: (raw.seasons ?? []).map(({ seasonNumber }) => {
      const season = raw.mediaInfo?.seasons?.find((s) => s.seasonNumber === seasonNumber)?.status;
      return { number: seasonNumber, wanted: isWanted(season), aired: true, available: season === AVAILABLE };
    }),
    complete,
  };
}

/** Sends requests through Seerr. Its queue has no detail, so that comes from Radarr and Sonarr when they are set up too. */
export class SeerrLibrary implements Library {
  readonly #api: Api;
  readonly #downloads: ArrLibrary | undefined;

  constructor(config: { url: string; apiKey: string }, downloads?: ArrLibrary) {
    this.#api = new Api('Seerr', config.url, '/api/v1', config.apiKey);
    this.#downloads = downloads;
  }

  kinds(): Kind[] { return ['movie', 'series']; }

  async search(kind: Kind, term: string, lang: string): Promise<MediaItem[]> {
    const wanted = kind === 'movie' ? 'movie' : 'tv';
    const { results } = await this.#api.get<{ results: SeerrTitle[] }>('/search', { query: term, page: 1, language: lang });
    return results.filter((r) => r.mediaType === wanted).map((r) => toItem(kind, r, false));
  }

  async #title(kind: Kind, key: number, lang: string): Promise<SeerrTitle> {
    return this.#api.get<SeerrTitle>(`/${kind === 'movie' ? 'movie' : 'tv'}/${key}`, { language: lang });
  }

  async get(kind: Kind, key: number, lang: string): Promise<MediaItem | null> {
    try {
      const raw = await this.#title(kind, key, lang);
      const item = toItem(kind, raw, true);
      return item.inLibrary && !item.available ? await this.#arrived(item, raw) : item;
    } catch (error) {
      if (error instanceof LibraryError && error.message.includes('answered 404')) return null;
      throw error;
    }
  }

  /** Seerr looks at the media server every 5 minutes and at Radarr and Sonarr once a day, so ask those two directly. */
  async #arrived(item: MediaItem, raw: SeerrTitle): Promise<MediaItem> {
    const key = item.kind === 'movie' ? item.key : raw.externalIds?.tvdbId ?? raw.mediaInfo?.tvdbId;
    // When they don't answer, Seerr's word has to do.
    const owned = key ? await this.#downloads?.owned(item.kind, key).catch(() => null) : null;
    if (!owned) return item;
    return {
      ...item,
      available: owned.available,
      seasons: item.seasons.map((s) => {
        const real = owned.seasons.find((o) => o.number === s.number);
        return real ? { ...s, aired: real.aired, available: s.available || real.available } : s;
      }),
    };
  }

  /** Seerr has no logos, but Radarr and Sonarr do. */
  async logo({ kind, key }: MediaItem): Promise<string | undefined> {
    if (!this.#downloads?.kinds().includes(kind)) return undefined;
    const id = kind === 'movie' ? key : (await this.#title(kind, key, 'en')).externalIds?.tvdbId;
    return id ? (await this.#downloads.get(kind, id))?.logo : undefined;
  }

  async #server(kind: Kind): Promise<{ server: SeerrServer; profiles: Quality[] }> {
    const path = kind === 'movie' ? '/service/radarr' : '/service/sonarr';
    const servers = await this.#api.get<SeerrServer[]>(path);
    const server = servers.find((s) => s.isDefault && !s.is4k) ?? servers.find((s) => !s.is4k) ?? servers[0];
    if (!server) throw new LibraryError('refused', `Seerr has no ${kind === 'movie' ? 'Radarr' : 'Sonarr'} server`);
    const { profiles } = await this.#api.get<{ profiles: Quality[] }>(`${path}/${server.id}`);
    return { server, profiles: profiles.map(({ id, name }) => ({ id, name })) };
  }

  async qualities(kind: Kind): Promise<Quality[]> {
    return (await this.#server(kind)).profiles;
  }

  async add({ kind, key, qualityId, seasons }: AddOptions): Promise<void> {
    const { server } = await this.#server(kind);
    let wanted = seasons;
    if (kind === 'series') {
      const title = toItem(kind, await this.#title(kind, key, 'en'), true);
      wanted = title.seasons.filter((s) => !s.wanted && (seasons ? seasons.includes(s.number) : s.number > 0)).map((s) => s.number);
      if (!wanted.length) return;
    }
    await this.#api.call('POST', '/request', {
      body: {
        mediaType: kind === 'movie' ? 'movie' : 'tv',
        mediaId: key,
        ...(kind === 'series' ? { seasons: wanted } : {}),
        is4k: server.is4k,
        serverId: server.id,
        profileId: qualityId,
        rootFolder: server.activeDirectory,
      },
    });
  }

  async remove(kind: Kind, key: number): Promise<void> {
    const { mediaInfo } = await this.#title(kind, key, 'en');
    if (!mediaInfo) return;
    await this.#api.call('DELETE', `/media/${mediaInfo.id}/file`, { query: { is4k: false } });
    await this.#api.call('DELETE', `/media/${mediaInfo.id}`);
  }

  async queue(fresh = false): Promise<QueueItem[] | null> {
    if (!this.#downloads?.kinds().length) return null;
    // Seerr knows shows by their TMDB id, Sonarr by another one.
    return (await this.#downloads.queue(fresh))?.map((q) => ({ ...q, key: q.tmdbId })) ?? null;
  }
}
