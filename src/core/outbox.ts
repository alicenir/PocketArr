import type { Store } from './store.ts';
import type { Platform, View } from './types.ts';

const MINUTE = 60_000;
const MAX_TRIES = 10;

export interface Target {
  personId: string;
  /** Their private chat, or a group when `group` is true. */
  chatId: string | null;
  lastSeen: number;
  group: boolean;
}
/** Sends one message. Throws when it can't be delivered. */
export type Deliver = (target: Target, view: View) => Promise<void>;

interface Row { id: number; user_id: number; view: string; origin: string | null; tries: number }

/** Messages we start ourselves. They wait in the database until an app accepts them. */
export class Outbox {
  readonly apps = new Map<Platform, Deliver>();
  readonly #store: Store;
  readonly #log: (message: string) => void;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(store: Store, log: (message: string) => void) {
    this.#store = store;
    this.#log = log;
  }

  add(userId: number, view: View, origin?: string): void {
    this.#store.run('INSERT INTO outbox (user_id, view, origin, next_try) VALUES (?, ?, ?, ?)', userId, JSON.stringify(view), origin ?? null, Date.now());
  }

  /** Sends what is due. Safe to call at any time. */
  flush(): Promise<void> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      do {
        this.#again = false;
        for (const row of this.#store.all<Row>('SELECT * FROM outbox WHERE next_try <= ? ORDER BY id LIMIT 100', Date.now())) await this.#send(row);
      } while (this.#again);
    })().finally(() => { this.#running = null; });
    return this.#running;
  }

  async #send(row: Row): Promise<void> {
    const view = JSON.parse(row.view) as View;
    const origin = row.origin ? (JSON.parse(row.origin) as { platform: Platform; chatId: string | null }) : null;
    // The app they asked in first, then the one they used last.
    const people = this.#store.identities(row.user_id).sort((a, b) => Number(b.platform === origin?.platform) - Number(a.platform === origin?.platform));
    const tries: [Platform, Target][] = people.map((p) => [p.platform, { personId: p.person_id, chatId: p.chat_id, lastSeen: p.last_seen, group: false }]);
    const here = people.find((p) => p.platform === origin?.platform);
    // Can't write to them privately? Then answer in the group where they asked.
    if (origin?.chatId && here) tries.push([origin.platform, { personId: here.person_id, chatId: origin.chatId, lastSeen: here.last_seen, group: true }]);

    let problem = 'no chat app to reach this person';
    for (const [platform, target] of tries) {
      const deliver = this.apps.get(platform);
      if (!deliver) continue;
      try {
        await deliver(target, view);
        this.#store.run('DELETE FROM outbox WHERE id = ?', row.id);
        return;
      } catch (error) {
        problem = `${platform}: ${(error as Error).message}`;
      }
    }
    if (row.tries + 1 >= MAX_TRIES) {
      this.#log(`Gave up on a message to person ${row.user_id}: ${problem}`);
      this.#store.run('DELETE FROM outbox WHERE id = ?', row.id);
      return;
    }
    this.#store.run('UPDATE outbox SET tries = tries + 1, next_try = ? WHERE id = ?', Date.now() + MINUTE * 2 ** row.tries, row.id);
  }
}
