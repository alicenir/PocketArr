import { pickLanguage, speak } from '../lang/index.ts';
import type { Kind, Library, QueueItem } from '../library/types.ts';
import { atLeast, onPoster, text, type Context } from './context.ts';
import type { Downloads } from './downloads.ts';
import type { Outbox } from './outbox.ts';
import type { Store } from './store.ts';
import type { Reply } from './types.ts';

const MINUTE = 60_000;
/** Between two looks while nothing is expected to start. */
const QUIET = MINUTE;
/** A download is expected to start soon after it was asked for. */
const SOON = 15 * MINUTE;
/** A failed download is often replaced by another, and a stuck one often moves on, so don't give up or warn at once. */
const PATIENCE = 10 * MINUTE;
const MAX_TRIES = 5;

interface Wanted { id: number; user_id: number; kind: Kind; key: number; title: string; poster: string | null; seasons: string | null; origin: string; created: number; decided: number | null; source: string }
/** `download` is what the server calls the downloads that are in trouble. */
interface Trouble { request_id: number; download: string; since: number; told: number }
type Download = NonNullable<Awaited<ReturnType<Downloads['all']>>>[number];
interface Track { request_id: number; user_id: number; message: string | null; shown: string; missing: number | null }

const belongs = (q: QueueItem, r: Wanted): boolean =>
  q.kind === r.kind && q.key === r.key && (r.kind === 'movie' || !r.seasons || (JSON.parse(r.seasons) as number[]).includes(q.season ?? -1));

/** Tells people that their download started, keeps that one message up to date until it is done, and tells them when it fails or gets stuck. */
export class Progress {
  readonly #store: Store;
  readonly #library: Library;
  readonly #downloads: Downloads;
  readonly #outbox: Outbox;
  readonly #defaultLanguage: string;
  readonly #log: (message: string) => void;
  readonly #failed = new Map<string, number>();
  #looked = 0;

  constructor(store: Store, library: Library, downloads: Downloads, outbox: Outbox, defaultLanguage: string, log: (message: string) => void) {
    this.#store = store;
    this.#library = library;
    this.#downloads = downloads;
    this.#outbox = outbox;
    this.#defaultLanguage = defaultLanguage;
    this.#log = log;
  }

  /** Which set of ids this server uses. Requests made on another can't be followed here. */
  #source(kind: Kind): string { return this.#library.source?.(kind) ?? ''; }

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
    if (this.#troubles(wanted, list)) await this.#outbox.flush();
  }

  /** Notices downloads that failed or got stuck. True when people were told about one. */
  #troubles(wanted: Wanted[], list: Download[]): boolean {
    const known = this.#store.all<Trouble>('SELECT * FROM troubles');
    const troubled = new Set<string>();
    const listed = new Set<string>();
    let told = false;
    for (const request of wanted) {
      for (const q of list.filter((d) => belongs(d, request))) {
        for (const id of q.ids) listed.add(`${request.id} ${id}`);
        const download = q.trouble?.ids.join(',');
        if (!download) continue;
        troubled.add(`${request.id} ${download}`);
        const row = known.find((t) => t.request_id === request.id && t.download === download);
        if (!row) this.#store.run('INSERT INTO troubles (request_id, download, since) VALUES (?, ?, ?)', request.id, download, Date.now());
        else if (!row.told && row.since <= Date.now() - PATIENCE) told = this.#alert(request, q, download) || told;
      }
    }
    for (const t of known) {
      // One that people were told about is not brought up again for as long as it is listed, also when it moves and stops once more.
      const still = t.told ? t.download.split(',').some((id) => listed.has(`${t.request_id} ${id}`)) : troubled.has(`${t.request_id} ${t.download}`);
      if (!still) this.#store.run('DELETE FROM troubles WHERE request_id = ? AND download = ?', t.request_id, t.download);
    }
    return told;
  }

  /** To everyone who waits for it, and to the admins, who are the ones that can look at the server. */
  #alert(request: Wanted, q: Download, download: string): boolean {
    const trouble = q.trouble!;
    const others = this.#store.all<{ user_id: number }>('SELECT user_id FROM watchers WHERE request_id = ?', request.id).map((w) => w.user_id);
    const waiting = new Set([request.user_id, ...others]);
    const admins = this.#store.users().filter((u) => atLeast(u, 'admin')).map((u) => u.id);
    const asker = this.#store.user(request.user_id)?.name;
    // Saved together with the messages, so a crash can't lose or repeat them.
    this.#store.transaction(() => {
      this.#store.run('UPDATE troubles SET told = 1 WHERE request_id = ? AND download = ?', request.id, download);
      for (const userId of new Set([...waiting, ...admins])) {
        const { user, say } = this.#say(userId);
        if (!user) continue;
        const title = q.season === undefined ? request.title : `${request.title} · ${q.season === 0 ? say('specials') : say('season', { n: q.season })}`;
        const words = [
          say(trouble.kind === 'failed' ? 'downloadFailedAlert' : 'downloadStuckAlert', { title }),
          !waiting.has(userId) && asker && say('askedBy', { name: asker }),
          atLeast(user, 'mod') && trouble.reason && say('serverSays', { reason: trouble.reason }),
          this.#library.retry && say('tryAnotherHint'),
        ].filter(Boolean).join('\n');
        const buttons = this.#library.retry ? [[{ label: say('tryAnother'), action: `dl:retry:${request.id}` }]] : [];
        this.#outbox.add(userId, { title: request.title, text: words, photo: request.poster ?? undefined, buttons }, userId === request.user_id ? request.origin : undefined);
      }
    });
    return true;
  }

  /** The button under that message: gives up on the download and has the server look for another. */
  async retry(ctx: Context, id: string | undefined): Promise<Reply> {
    const { say, user } = ctx;
    const request = this.#store.one<Wanted>(`SELECT * FROM requests WHERE id = ? AND status = 'approved'`, Number(id));
    if (!request || request.source !== this.#source(request.kind)) return { notice: say('downloadGone') };
    const waits = request.user_id === user.id || !!this.#store.one('SELECT 1 FROM watchers WHERE request_id = ? AND user_id = ?', request.id, user.id);
    if (!waits && !atLeast(user, 'mod')) return { notice: say('notAllowed') };
    // Only what is in trouble right now. The button may be old, and the download fine again.
    const ids = ((await this.#downloads.all(true)) ?? []).filter((q) => belongs(q, request)).flatMap((q) => q.trouble?.ids ?? []);
    if (!ids.length || !this.#library.retry) return onPoster(text(say('downloadGone')), request.poster);
    await this.#library.retry(request.kind, ids);
    return onPoster(text(`${say('lookingForAnother', { title: request.title })} ${say('willTell')}`), request.poster);
  }

  #say(userId: number) {
    const user = this.#store.user(userId);
    const lang = pickLanguage(user?.lang, this.#defaultLanguage);
    return { user, lang, say: speak(lang) };
  }

  async #show(request: Wanted, userId: number, list: Download[], track?: Track): Promise<void> {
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
