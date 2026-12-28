import { pickLanguage, speak } from '../lang/index.ts';
import type { Kind, QueueItem } from '../library/types.ts';
import { atLeast } from './context.ts';
import type { Downloads } from './downloads.ts';
import type { Outbox } from './outbox.ts';
import type { Store } from './store.ts';

const MINUTE = 60_000;
/** Between two looks while nothing is expected to start. */
const QUIET = MINUTE;
/** A download is expected to start soon after it was asked for. */
const SOON = 15 * MINUTE;
/** A failed download is often replaced by another, so don't give up at once. */
const PATIENCE = 10 * MINUTE;
const MAX_TRIES = 5;

interface Wanted { id: number; user_id: number; kind: Kind; key: number; seasons: string | null; origin: string; created: number; decided: number | null; source: string }
interface Track { request_id: number; user_id: number; message: string | null; shown: string; missing: number | null }

const belongs = (q: QueueItem, r: Wanted): boolean =>
  q.kind === r.kind && q.key === r.key && (r.kind === 'movie' || !r.seasons || (JSON.parse(r.seasons) as number[]).includes(q.season ?? -1));

/** Tells people that their download started, and keeps that one message up to date until it is done. */
export class Progress {
  readonly #store: Store;
  readonly #downloads: Downloads;
  readonly #outbox: Outbox;
  readonly #defaultLanguage: string;
  readonly #log: (message: string) => void;
  readonly #source: (kind: Kind) => string;
  readonly #failed = new Map<string, number>();
  #looked = 0;

  constructor(store: Store, downloads: Downloads, outbox: Outbox, defaultLanguage: string, log: (message: string) => void, source: (kind: Kind) => string = () => '') {
    this.#source = source;
    this.#store = store;
    this.#downloads = downloads;
    this.#outbox = outbox;
    this.#defaultLanguage = defaultLanguage;
    this.#log = log;
  }

  async check(): Promise<void> {
    const wanted = this.#store.all<Wanted>(`SELECT * FROM requests WHERE status = 'approved' ORDER BY id`).filter((r) => r.source === this.#source(r.kind));
    const tracks = this.#store.all<Track>('SELECT * FROM progress');
    for (const track of tracks.filter((t) => !wanted.some((r) => r.id === t.request_id))) await this.#end(track);
    if (!wanted.length) return;

    const busy = tracks.length > 0 || wanted.some((r) => (r.decided ?? r.created) > Date.now() - SOON);
    if (!busy && this.#looked > Date.now() - QUIET) return;
    this.#looked = Date.now();
    const list = await this.#downloads.all(busy);
    if (!list) return;

    for (const request of wanted) {
      const mine = list.filter((q) => belongs(q, request));
      const others = this.#store.all<{ user_id: number }>('SELECT user_id FROM watchers WHERE request_id = ?', request.id).map((w) => w.user_id);
      for (const userId of new Set([request.user_id, ...others])) {
        const track = tracks.find((t) => t.request_id === request.id && t.user_id === userId);
        if (mine.length) await this.#show(request, userId, mine, track);
        else if (track) await this.#missing(track);
      }
    }
  }

  #say(userId: number) {
    const user = this.#store.user(userId);
    const lang = pickLanguage(user?.lang, this.#defaultLanguage);
    return { user, lang, say: speak(lang) };
  }

  async #show(request: Wanted, userId: number, list: Awaited<ReturnType<Downloads['all']>> & {}, track?: Track): Promise<void> {
    const { user, lang, say } = this.#say(userId);
    if (!user) return;
    const view = this.#downloads.started({ lang, say }, list, atLeast(user, 'mod'));
    const shown = JSON.stringify(view);
    const key = `${request.id}:${userId}`;
    if (track) {
      if (track.missing) this.#store.run('UPDATE progress SET missing = NULL WHERE request_id = ? AND user_id = ?', request.id, userId);
      if (!track.message || track.shown === shown) return;
      try {
        const there = await this.#outbox.update(track.message, view);
        // They deleted it, so they don't want to see it.
        this.#store.run('UPDATE progress SET shown = ?, message = ? WHERE request_id = ? AND user_id = ?', shown, there ? track.message : null, request.id, userId);
      } catch (error) {
        this.#log(`Could not update the progress of a download: ${(error as Error).message}`);
      }
      return;
    }
    let message: string | null = null;
    try {
      message = await this.#outbox.start(userId, view, userId === request.user_id ? request.origin : undefined);
    } catch (error) {
      const tries = (this.#failed.get(key) ?? 0) + 1;
      this.#failed.set(key, tries);
      if (tries < MAX_TRIES) return;
      this.#log(`Could not tell person ${userId} that a download started: ${(error as Error).message}`);
    }
    this.#failed.delete(key);
    this.#store.run('INSERT OR REPLACE INTO progress (request_id, user_id, message, shown) VALUES (?, ?, ?, ?)', request.id, userId, message, shown);
  }

  async #missing(track: Track): Promise<void> {
    if (!track.missing) {
      this.#store.run('UPDATE progress SET missing = ? WHERE request_id = ? AND user_id = ?', Date.now(), track.request_id, track.user_id);
      return;
    }
    if (track.missing > Date.now() - PATIENCE) return;
    const { say } = this.#say(track.user_id);
    if (track.message) await this.#outbox.update(track.message, { text: `${say('downloadGone')} ${say('willTell')}`, samePhoto: true }).catch(() => {});
    this.#forget(track);
  }

  /** The "ready to watch" message takes its place. */
  async #end(track: Track): Promise<void> {
    if (track.message) await this.#outbox.remove(track.message).catch(() => {});
    this.#forget(track);
  }

  #forget(track: Track): void {
    this.#store.run('DELETE FROM progress WHERE request_id = ? AND user_id = ?', track.request_id, track.user_id);
  }
}
