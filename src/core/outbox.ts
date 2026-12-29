import type { Store } from './store.ts';
import type { Platform, View } from './types.ts';

const MINUTE = 60_000;
const MAX_TRIES = 10;

export interface Target {
  personId: string;
  /** Their private chat, or a group when `group` is true. */
  chatId: string | null;
  group: boolean;
}
/** Sends one message. Throws when it can't be delivered. */
export type Deliver = (target: Target, view: View) => Promise<void>;

/** For apps where a message can change after it was sent. `message` is whatever the app needs to find it again. */
export interface Live {
  /** Shows it in the group where they asked, when there is one, instead of privately. */
  inPlace?: boolean;
  send(target: Target, view: View): Promise<string>;
  /** False when the message is gone. */
  update(message: string, view: View): Promise<boolean>;
  remove(message: string): Promise<void>;
}

interface Row { id: number; user_id: number; view: string; origin: string | null; tries: number }

/** Messages we start ourselves. They wait in the database until an app accepts them. */
export class Outbox {
  readonly apps = new Map<Platform, Deliver>();
  readonly live = new Map<Platform, Live>();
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

  /** Where to reach someone, best first. */
  #targets(userId: number, from: string | null): [Platform, Target][] {
    const origin = from ? (JSON.parse(from) as { platform: Platform; chatId: string | null }) : null;
    // The app they asked in first, then the one they used last.
    const people = this.#store.identities(userId).sort((a, b) => Number(b.platform === origin?.platform) - Number(a.platform === origin?.platform));
    const tries: [Platform, Target][] = people.map((p) => [p.platform, { personId: p.person_id, chatId: p.chat_id, group: false }]);
    const here = people.find((p) => p.platform === origin?.platform);
    // Can't write to them privately? Then answer in the group where they asked.
    if (origin?.chatId && here) tries.push([origin.platform, { personId: here.person_id, chatId: origin.chatId, group: true }]);
    return tries;
  }

  /** Sends now. Returns how to change the message later, or null when that app can't. Throws when nobody could be reached. */
  async start(userId: number, view: View, origin?: string): Promise<string | null> {
    let problem = new Error('no chat app to reach this person');
    const targets = this.#targets(userId, origin ?? null);
    const [platform, target] = targets.at(-1) ?? [];
    if (platform && target?.group && this.live.get(platform)?.inPlace) targets.unshift(targets.pop()!);
    for (const [platform, target] of targets) {
      const live = this.live.get(platform);
      const deliver = this.apps.get(platform);
      try {
        if (live) return JSON.stringify([platform, await live.send(target, view)]);
        if (deliver) return await deliver(target, view), null;
      } catch (error) {
        problem = error as Error;
        this.#log(`Could not show the progress of a download in ${platform}: ${problem.message}`);
      }
    }
    throw problem;
  }

  /** False when the message is gone. */
  async update(message: string, view: View): Promise<boolean> {
    const [platform, id] = JSON.parse(message) as [Platform, string];
    // An app that is off right now may come back.
    return (await this.live.get(platform)?.update(id, view)) ?? true;
  }

  async remove(message: string): Promise<void> {
    const [platform, id] = JSON.parse(message) as [Platform, string];
    await this.live.get(platform)?.remove(id);
  }

  async #send(row: Row): Promise<void> {
    const view = JSON.parse(row.view) as View;
    let problem = 'no chat app to reach this person';
    for (const [platform, target] of this.#targets(row.user_id, row.origin)) {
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
