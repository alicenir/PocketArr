import { pickLanguage, speak } from '../lang/index.ts';
import type { Kind, Library, MediaItem, Quality } from '../library/types.ts';
import { titleOf, type Wish } from './cards.ts';
import { atLeast, capital, rows, onPoster, text, type Context } from './context.ts';
import type { Outbox } from './outbox.ts';
import type { Store } from './store.ts';
import type { Reply, User, View } from './types.ts';

const WEEK = 7 * 24 * 3_600_000;
/** How long a title may be missing from the library before we stop waiting for it. */
const SETTLE = 10 * 60_000;
const LIMIT_STEPS = [0, 1, 2, 3, 5, 10, 20, 50];

type Status = 'pending' | 'submitting' | 'approved' | 'ready' | 'denied' | 'cancelled' | 'gone';

interface Row {
  id: number;
  user_id: number;
  kind: Kind;
  key: number;
  title: string;
  poster: string | null;
  seasons: string | null;
  quality: string | null;
  status: Status;
  ready_seasons: string;
  origin: string;
  created: number;
  decided: number | null;
  decided_by: string | null;
  source: string;
}

export interface Rules { approval: boolean; movie: number; series: number }

/** Requests: who asked for what, whether it needs a yes, and when it is ready. */
export class Requests {
  readonly #store: Store;
  readonly #library: Library;
  readonly #outbox: Outbox;
  readonly #defaultLanguage: string;
  readonly #log: (message: string) => void;

  constructor(store: Store, library: Library, outbox: Outbox, defaultLanguage: string, log: (message: string) => void) {
    this.#store = store;
    this.#library = library;
    this.#outbox = outbox;
    this.#defaultLanguage = defaultLanguage;
    this.#log = log;
    // Stopped halfway through sending one? Let a person look at it again.
    store.run(`UPDATE requests SET status = 'pending' WHERE status = 'submitting'`);
  }

  rules(): Rules { return this.#store.setting<Rules>('rules', { approval: true, movie: 10, series: 5 }); }

  #say(user: User) { return speak(pickLanguage(user.lang, this.#defaultLanguage)); }
  #row(id: number): Row | undefined { return this.#store.one<Row>('SELECT * FROM requests WHERE id = ?', id); }

  /** Made on the server that is in use now. The others wait until that server is back. */
  #isHere = (row: { kind: Kind; source: string }): boolean => row.source === this.#source(row.kind);
  #source(kind: Kind): string { return this.#library.source?.(kind) ?? ''; }

  #seasonText(say: Context['say'], seasons: string | null): string {
    if (!seasons) return say('allSeasons');
    return (JSON.parse(seasons) as number[]).map((n) => (n === 0 ? say('specials') : say('season', { n }))).join(', ');
  }

  #describe(say: Context['say'], row: Row): string {
    const quality = row.quality && (JSON.parse(row.quality) as Quality).name;
    return [quality, row.kind === 'series' && this.#seasonText(say, row.seasons)].filter(Boolean).join(' · ');
  }

  #insert({ from, user }: Context, item: MediaItem, status: Status, quality: Quality | null, seasons: number[] | null, watchOnly = false): number {
    const origin = JSON.stringify({ platform: from.platform, chatId: from.isPrivate ? null : from.chatId });
    return Number(this.#store.db.prepare(
      `INSERT INTO requests (user_id, kind, key, title, poster, seasons, quality, status, origin, created, decided, watch_only, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(user.id, item.kind, item.key, titleOf(item), item.poster ?? null, seasons && JSON.stringify(seasons), quality && JSON.stringify(quality), status, origin,
      Date.now(), status === 'approved' ? Date.now() : null, watchOnly ? 1 : 0, this.#source(item.kind)).lastInsertRowid);
  }

  /** An open request that already covers this wish. */
  #covering(kind: Kind, key: number, seasons: number[] | null): Row | undefined {
    return this.#store.all<Row>(`SELECT * FROM requests WHERE kind = ? AND key = ? AND source = ? AND watch_only = 0 AND status IN ('pending', 'submitting', 'approved')`, kind, key, this.#source(kind))
      .find((r) => {
        if (kind === 'movie' || r.seasons === null) return true;
        const has = JSON.parse(r.seasons) as number[];
        return seasons !== null && seasons.every((n) => has.includes(n));
      });
  }

  async submit(ctx: Context, { item, quality, seasons }: Wish): Promise<Reply> {
    const { say, user } = ctx;
    const title = titleOf(item);
    let same = this.#covering(item.kind, item.key, seasons);
    // It may have been deleted on the server since then.
    if (same?.status === 'approved' && await this.#isGone(item)) {
      this.forget(item.kind, item.key);
      same = this.#covering(item.kind, item.key, seasons);
    }
    if (same) {
      if (same.user_id !== user.id) this.#store.run('INSERT OR IGNORE INTO watchers (request_id, user_id) VALUES (?, ?)', same.id, user.id);
      return text(say('alreadyAsked', { title }));
    }

    const rules = this.rules();
    const member = !atLeast(user, 'mod');
    const limit = rules[item.kind];
    if (member && limit > 0) {
      const { n } = this.#store.one<{ n: number }>(
        `SELECT COUNT(*) n FROM requests WHERE user_id = ? AND kind = ? AND watch_only = 0 AND created > ? AND status NOT IN ('denied', 'cancelled')`,
        user.id, item.kind, Date.now() - WEEK)!;
      if (n >= limit) return text(say(item.kind === 'movie' ? 'limitMovies' : 'limitShows', { n: limit }));
    }

    if (member && rules.approval) {
      const id = this.#insert(ctx, item, 'pending', quality, seasons);
      const row = this.#row(id)!;
      for (const boss of this.#store.users().filter((u) => atLeast(u, 'mod'))) this.#outbox.add(boss.id, this.#card(boss, row));
      return text(say('sentForApproval', { title }));
    }

    const id = this.#insert(ctx, item, 'submitting', quality, seasons);
    try {
      await this.#library.add({ kind: item.kind, key: item.key, qualityId: quality.id, seasons });
    } catch (error) {
      this.#store.run('DELETE FROM requests WHERE id = ?', id);
      throw error;
    }
    this.#store.run(`UPDATE requests SET status = 'approved', decided = ? WHERE id = ?`, Date.now(), id);
    return text(`${say('added', { title })} ${say('willTell')}`);
  }

  /** Nobody waits any longer for a title that was removed. */
  forget(kind: Kind, key: number): void {
    this.#store.run(`UPDATE requests SET status = 'gone' WHERE kind = ? AND key = ? AND source = ? AND status = 'approved'`, kind, key, this.#source(kind));
  }

  /** False when the server can't tell. */
  async #isGone({ kind, key }: MediaItem): Promise<boolean> {
    try {
      return !(await this.#library.get(kind, key, this.#defaultLanguage))?.inLibrary;
    } catch {
      return false;
    }
  }

  /** For a title that is already on its way: only the alert. */
  watch(ctx: Context, item: MediaItem): Reply {
    const { say, user } = ctx;
    const same = this.#covering(item.kind, item.key, null);
    if (same && same.user_id !== user.id) this.#store.run('INSERT OR IGNORE INTO watchers (request_id, user_id) VALUES (?, ?)', same.id, user.id);
    const mine = this.#store.one(`SELECT 1 FROM requests WHERE user_id = ? AND kind = ? AND key = ? AND source = ? AND status = 'approved'`, user.id, item.kind, item.key, this.#source(item.kind));
    if (!same && !mine) {
      const id = this.#insert(ctx, item, 'approved', null, null, true);
      // Only tell about what is new from now on.
      this.#store.run('UPDATE requests SET ready_seasons = ? WHERE id = ?', JSON.stringify(item.seasons.filter((s) => s.available).map((s) => s.number)), id);
    }
    return { notice: say('willTell') };
  }

  // Approval

  #card(boss: User, row: Row): View {
    const say = this.#say(boss);
    const who = this.#store.one<{ name: string }>('SELECT name FROM users WHERE id = ?', row.user_id)!.name;
    return {
      title: row.title,
      text: `${say('asksFor', { name: who, title: row.title })}\n${this.#describe(say, row)}`,
      photo: row.poster ?? undefined,
      buttons: [[{ label: say('approve'), action: `r:${row.id}:ok` }, { label: say('decline'), action: `r:${row.id}:no` }]],
    };
  }

  pending({ say, user }: Context): Reply {
    if (!atLeast(user, 'mod')) return { notice: say('notAllowed') };
    const waiting = this.#store.all<Row & { name: string }>(`SELECT r.*, u.name FROM requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.created`).filter(this.#isHere).slice(0, 20);
    if (!waiting.length) return text(say('nothingPending'));
    return { view: { text: say('pendingTitle'), buttons: rows(waiting.map((r) => ({ label: `${r.title} · ${r.name}`, action: `r:${r.id}` })), 1) } };
  }

  async action(ctx: Context, [idText, verb]: string[]): Promise<Reply> {
    const { say, user } = ctx;
    const row = this.#row(Number(idText));
    if (!row) return { notice: say('expired') };

    if (verb === 'cancel') {
      if (row.user_id !== user.id) return { notice: say('notAllowed') };
      const changed = this.#store.run(`UPDATE requests SET status = 'cancelled' WHERE id = ? AND status = 'pending'`, row.id);
      return changed ? this.mine(ctx) : { notice: say('alreadyHandled', { title: row.title }) };
    }
    if (!atLeast(user, 'mod')) return { notice: say('notAllowed') };
    if (row.status !== 'pending') return onPoster(text(say('alreadyHandled', { title: row.title })), row.poster);
    if (verb === 'ok') return this.#approve(ctx, row);
    if (verb === 'no') {
      this.#store.run(`UPDATE requests SET status = 'denied', decided = ?, decided_by = ? WHERE id = ? AND status = 'pending'`, Date.now(), user.name, row.id);
      this.#tell(row, (s) => ({ text: s('wasDeclined', { title: row.title }) }));
      return onPoster(text(say('youDeclined', { title: row.title })), row.poster);
    }
    return { view: this.#card(user, row), fresh: true };
  }

  async #approve({ say, user }: Context, row: Row): Promise<Reply> {
    if (!this.#isHere(row)) return { notice: say('otherServer') };
    // Only the first of two admins gets past this line.
    if (!this.#store.run(`UPDATE requests SET status = 'submitting' WHERE id = ? AND status = 'pending'`, row.id)) return onPoster(text(say('alreadyHandled', { title: row.title })), row.poster);
    try {
      await this.#library.add({ kind: row.kind, key: row.key, qualityId: (JSON.parse(row.quality!) as Quality).id, seasons: row.seasons ? (JSON.parse(row.seasons) as number[]) : null });
    } catch (error) {
      this.#store.run(`UPDATE requests SET status = 'pending' WHERE id = ?`, row.id);
      throw error;
    }
    this.#store.run(`UPDATE requests SET status = 'approved', decided = ?, decided_by = ? WHERE id = ?`, Date.now(), user.name, row.id);
    this.#tell(row, (s) => ({ text: `${s('wasApproved', { title: row.title })} ${s('willTell')}` }));
    return onPoster(text(say('youApproved', { title: row.title })), row.poster);
  }

  /** Sends to whoever asked, and to everyone who asked for the same thing later. */
  #tell(row: Row, view: (say: Context['say']) => View): void {
    const others = this.#store.all<{ user_id: number }>('SELECT user_id FROM watchers WHERE request_id = ?', row.id).map((w) => w.user_id);
    for (const id of new Set([row.user_id, ...others])) {
      const user = this.#store.user(id);
      if (user) this.#outbox.add(id, view(this.#say(user)), id === row.user_id ? row.origin : undefined);
    }
  }

  mine({ say, user }: Context): Reply {
    const list = this.#store.all<Row>(`SELECT * FROM requests WHERE user_id = ? AND watch_only = 0 ORDER BY id DESC LIMIT 10`, user.id);
    if (!list.length) return text(say('noRequests'));
    const status = { pending: 'statusPending', submitting: 'statusPending', approved: 'statusApproved', ready: 'statusReady', denied: 'statusDenied', cancelled: 'statusCancelled', gone: 'statusGone' } as const;
    return {
      view: {
        title: say('requestsTitle'),
        text: list.map((r) => `${r.title}\n${say(status[r.status])} · ${this.#describe(say, r)}`).join('\n\n'),
        buttons: rows(list.filter((r) => r.status === 'pending').map((r) => ({ label: say('cancelOne', { title: r.title }), action: `r:${r.id}:cancel` })), 1),
      },
    };
  }

  // Rules

  settings({ say, user }: Context, [name, step]: string[]): Reply {
    if (!atLeast(user, 'admin')) return { notice: say('notAllowed') };
    const rules = this.rules();
    if (name === 'approval') rules.approval = !rules.approval;
    if (name === 'movie' || name === 'series') {
      const at = Math.max(LIMIT_STEPS.findIndex((s) => s >= rules[name]), 0);
      rules[name] = LIMIT_STEPS[Math.min(Math.max(at + (step === 'up' ? 1 : -1), 0), LIMIT_STEPS.length - 1)]!;
    }
    if (name) this.#store.setSetting('rules', rules);
    const shown = (n: number) => n || say('noLimit');
    const line = (kind: Kind) => {
      const label = capital(say(kind === 'movie' ? 'movies' : 'shows'));
      return [{ label: `➖ ${label}`, action: `cfg:${kind}:down` }, { label: `➕ ${label}`, action: `cfg:${kind}:up` }];
    };
    return {
      view: {
        text: say('settings', { approval: say(rules.approval ? 'on' : 'off'), movie: shown(rules.movie), series: shown(rules.series) }),
        buttons: [[{ label: say(rules.approval ? 'approvalOff' : 'approvalOn'), action: 'cfg:approval' }], line('movie'), line('series')],
      },
    };
  }

  // Ready to watch

  /** Looks at everything still on its way and queues alerts for what arrived. */
  async check(): Promise<void> {
    const open = this.#store.all<Row>(`SELECT * FROM requests WHERE status = 'approved' ORDER BY id`).filter(this.#isHere);
    const groups = Map.groupBy(open, (r) => `${r.kind}:${r.key}`);
    for (const group of groups.values()) {
      const { kind, key, title } = group[0]!;
      let item: MediaItem | null;
      try {
        item = await this.#library.get(kind, key, this.#defaultLanguage);
      } catch (error) {
        this.#log(`Could not check ${title}: ${(error as Error).message}`);
        continue;
      }
      for (const row of group) this.#compare(row, item);
    }
  }

  #compare(row: Row, item: MediaItem | null): void {
    if (!item?.inLibrary) {
      if ((row.decided ?? row.created) < Date.now() - SETTLE) this.#store.run(`UPDATE requests SET status = 'gone' WHERE id = ? AND status = 'approved'`, row.id);
      return;
    }
    if (row.kind === 'movie') {
      if (item.available) this.#arrived(row, 'ready', [], (say) => say('movieReady', { title: row.title }));
      return;
    }
    const asked = row.seasons ? (JSON.parse(row.seasons) as number[]) : null;
    const told = JSON.parse(row.ready_seasons) as number[];
    const relevant = item.seasons.filter((s) => (asked ? asked.includes(s.number) : s.wanted));
    const fresh = relevant.filter((s) => s.available && !told.includes(s.number)).map((s) => s.number);
    const complete = relevant.length > 0 && relevant.some((s) => s.available) && relevant.every((s) => s.available || (!asked && !s.aired));
    if (!fresh.length) {
      if (complete) this.#store.run(`UPDATE requests SET status = 'ready' WHERE id = ? AND status = 'approved'`, row.id);
      return;
    }
    this.#arrived(row, complete ? 'ready' : 'approved', [...told, ...fresh], (say) => say('seasonsReady', { title: row.title, seasons: this.#seasonText(say, JSON.stringify(fresh)) }));
  }

  /** Saves the new state and the alert together, so a crash can't lose or repeat one. */
  #arrived(row: Row, status: Status, seasons: number[], words: (say: Context['say']) => string): void {
    this.#store.transaction(() => {
      if (!this.#store.run(`UPDATE requests SET status = ?, ready_seasons = ? WHERE id = ? AND status = 'approved'`, status, JSON.stringify(seasons), row.id)) return;
      this.#tell(row, (say) => ({ title: row.title, text: words(say), photo: row.poster ?? undefined }));
    });
  }
}
