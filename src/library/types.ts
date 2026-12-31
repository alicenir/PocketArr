export type Kind = 'movie' | 'series';

export interface Season {
  number: number;
  /** Already asked for, so it can't be picked again. */
  wanted: boolean;
  /** Has aired episodes. True when the server can't tell. */
  aired: boolean;
  /** Every episode aired so far is there. */
  available: boolean;
}

export interface MediaItem {
  kind: Kind;
  /** The id the library uses: TMDB for movies, TVDB (Sonarr, HolyArrs) or TMDB (Seerr) for series. */
  key: number;
  title: string;
  year?: number | undefined;
  runtime?: number | undefined;
  overview: string;
  poster?: string | undefined;
  /** A wide picture. */
  banner?: string | undefined;
  /** The title in its own letters, on a see-through background. */
  logo?: string | undefined;
  tmdbId?: number | undefined;
  imdbId?: string | undefined;
  /** Out of 10. */
  rating?: number | undefined;
  genres?: string[];
  trailer?: string | undefined;
  /** When it first came out, such as 2021-10-22. */
  released?: string | undefined;
  /** Who directed the movie, or who created the show. */
  makers?: string[];
  cast?: string[];
  inLibrary: boolean;
  available: boolean;
  seasons: Season[];
  /** False when `get` would tell more, such as seasons or what is downloaded. */
  complete: boolean;
}

export interface Quality {
  id: number;
  name: string;
}

export interface QueueItem {
  kind: Kind;
  title: string;
  /** The same id as `MediaItem.key`, when it is known. */
  key?: number | undefined;
  tmdbId?: number | undefined;
  season?: number | undefined;
  poster?: string | undefined;
  percent: number;
  /** What the download program calls its downloads. */
  ids: string[];
  /** The size of each download, when there are several. The id is missing before the download program has it. */
  parts: { id?: string | undefined; size: number; left: number }[];
  /** In bytes. 0 while it is unknown. */
  size: number;
  left: number;
  /** Unknown while it waits, or when it is almost done. */
  minutesLeft?: number | undefined;
  /** In bytes a second. Only known from SABnzbd, for the one it is working on. */
  speed?: number | undefined;
  /** It failed, or it is done and the server can't take it in. `ids` are the downloads this is about, `reason` is the server's own explanation. */
  trouble?: { kind: 'failed' | 'stuck'; reason: string; ids: string[] } | undefined;
}

export interface AddOptions {
  kind: Kind;
  key: number;
  qualityId: number;
  /** null means the whole show. Ignored for movies. */
  seasons: number[] | null;
}

export interface Library {
  /** Where the logo of a title is, when searching doesn't tell. */
  logo?(item: MediaItem): Promise<string | undefined>;
  kinds(): Kind[];
  /** Which set of ids and qualities this uses. Requests made on one can't be followed on another. */
  source?(kind: Kind): string;
  search(kind: Kind, term: string, lang: string): Promise<MediaItem[]>;
  /** null when the title no longer exists anywhere. Throws when the server can't be reached. */
  get(kind: Kind, key: number, lang: string): Promise<MediaItem | null>;
  qualities(kind: Kind): Promise<Quality[]>;
  add(options: AddOptions): Promise<void>;
  remove(kind: Kind, key: number): Promise<void>;
  /** `fresh` first lets the servers ask their download programs, which they otherwise do once a minute. */
  queue(fresh?: boolean): Promise<QueueItem[] | null>;
  /** Tells the server that downloads are deleted on purpose, if it has to know. Otherwise it may look for others in their place. */
  cancel?(kind: Kind, downloadIds: string[]): Promise<void>;
  /** Gives up on these downloads, never takes the same releases again, and looks for others. */
  retry?(kind: Kind, downloadIds: string[]): Promise<void>;
}

export class LibraryError extends Error {
  readonly reason: 'unreachable' | 'refused';
  /** The server and its own explanation, for admins. */
  readonly why: { name: string; reason: string } | undefined;
  constructor(reason: 'unreachable' | 'refused', message: string, why?: { name: string; reason: string }) {
    super(message);
    this.reason = reason;
    this.why = why;
  }
}
