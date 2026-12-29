import { Discord } from './adapters/discord.ts';
import { Telegram } from './adapters/telegram.ts';
import { ConfigError, readConfig, type Config, type Env } from './config.ts';
import { Ai } from './core/ai.ts';
import { Engine } from './core/engine.ts';
import type { Store } from './core/store.ts';
import { pickLanguage, speak } from './lang/index.ts';
import { ArrLibrary } from './library/arr.ts';
import { Sabnzbd } from './library/sabnzbd.ts';
import { SeerrLibrary } from './library/seerr.ts';

const CODE_LIFE = 23 * 3_600_000;

interface App { start(): Promise<void>; stop(): Promise<void>; readonly problem?: string | null }
export type AppName = 'telegram' | 'discord';

interface Running {
  engine: Engine;
  watcher: { stop(): void };
  stopped: AbortController;
  apps: Map<AppName, { app: App | null; problem: string | null }>;
  loops: Promise<void>[];
}

/** The bot itself. Can start again with other settings while the setup page stays open. */
export class Runtime {
  readonly store: Store;
  readonly #env: Env;
  readonly #log: (message: string) => void;
  readonly #telegramApi: string | undefined;
  #running: Running | null = null;
  #work: Promise<unknown> = Promise.resolve();
  #adminCode = { value: '', made: 0 };
  /** What has to be fixed before the bot can start. */
  problems: string[] = [];

  /** `telegramApi` is another address for the tests. */
  constructor(store: Store, env: Env, log: (message: string) => void, telegramApi?: string) {
    this.store = store;
    this.#env = env;
    this.#log = log;
    this.#telegramApi = telegramApi;
  }

  get isRunning(): boolean { return this.#running !== null; }

  saved(): Record<string, string> { return this.store.setting<Record<string, string>>('config', {}); }
  /** Set outside the page, in .env or Portainer. Those win, so nobody wonders why a change there does nothing. */
  isFixed(name: string): boolean { return !!this.#env[name]?.trim(); }
  settings(saved = this.saved()): Env {
    return { ...saved, ...Object.fromEntries(Object.entries(this.#env).filter(([, value]) => value?.trim())) };
  }

  /** Saves and starts again. Settings that would stop a working bot are refused. Returns what is wrong. */
  save(changes: Record<string, string | null>): Promise<{ saved: boolean; problems: string[] }> {
    return this.#inOrder(async () => {
      const next = this.saved();
      for (const [name, value] of Object.entries(changes)) {
        if (this.isFixed(name)) continue;
        if (value) next[name] = value;
        else delete next[name];
      }
      const problems = check(this.settings(next));
      if (problems.length && this.#running) return { saved: false, problems };
      this.store.setSetting('config', next);
      await this.#restart();
      return { saved: true, problems };
    });
  }

  start(): Promise<void> { return this.#inOrder(() => this.#restart()); }
  stop(): Promise<void> { return this.#inOrder(() => this.#stop()); }

  #inOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#work.then(work, work);
    this.#work = next.catch(() => {});
    return next;
  }

  async #restart(): Promise<void> {
    await this.#stop();
    let config: Config;
    try {
      config = readConfig(this.settings());
      this.problems = [];
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      this.problems = error.problems;
      this.#log(error.message);
      return;
    }
    const arr = new ArrLibrary(config.radarr, config.sonarr);
    const library = config.seerr ? new SeerrLibrary(config.seerr, arr) : arr;
    // Buttons on older cards belong to the server that made them.
    const source = config.seerr ? 'seerr' : `${arr.source('movie')}/${arr.source('series')}`;
    if (this.store.setting('source', source) !== source) this.store.run('DELETE FROM sessions');
    this.store.setSetting('source', source);
    const sabnzbd = config.sabnzbd && new Sabnzbd(config.sabnzbd);
    const engine = new Engine(this.store, library, { defaultLanguage: config.language, log: this.#log, ai: config.ai && new Ai(config.ai, this.#log), sabnzbd });
    for (const kind of library.kinds()) {
      library.qualities(kind).then(
        (found) => this.#log(`${kind}: connected, ${found.length} qualities`),
        (error: Error) => this.#log(`${kind}: ${error.message}`),
      );
    }
    sabnzbd?.queue().then(() => this.#log('SABnzbd: connected'), (error: Error) => this.#log(error.message));
    const running: Running = { engine, watcher: engine.watchLibrary(config.checkSeconds), stopped: new AbortController(), apps: new Map(), loops: [] };
    this.#running = running;
    const log = this.#log;
    const apiRoot = this.#telegramApi;
    const { telegram, discord } = config;
    if (telegram) this.#connect(running, 'telegram', () => new Telegram(engine, telegram.token, { log, ...(apiRoot && { apiRoot }) }));
    if (discord) this.#connect(running, 'discord', () => new Discord(engine, discord.token, { log }));
    const code = this.adminCode();
    if (code) log(`No admin yet. Send this code to your bot within 24 hours to become the admin: ${code}`);
  }

  #connect(running: Running, name: AppName, make: () => App): void {
    const state: { app: App | null; problem: string | null } = { app: null, problem: null };
    running.apps.set(name, state);
    running.loops.push(this.#keepTrying(running.stopped.signal, name, state, make));
  }

  /** One app with a wrong token or no connection must not stop the others. */
  async #keepTrying(stopped: AbortSignal, name: AppName, state: { app: App | null; problem: string | null }, make: () => App): Promise<void> {
    for (let wait = 10; !stopped.aborted; wait = Math.min(wait * 2, 600)) {
      const app = make();
      try {
        await Promise.race([app.start(), new Promise((_done, failed) => { stopped.addEventListener('abort', () => failed(new Error('stopped')), { once: true }); })]);
        state.app = app;
        state.problem = null;
        return;
      } catch (error) {
        await quickly(app.stop());
        if (stopped.aborted) return;
        state.problem = (error as Error).message;
        this.#log(`${name} could not start, next try in ${wait} seconds: ${state.problem}`);
      }
      await new Promise<void>((again) => {
        const timer = setTimeout(again, wait * 1000);
        stopped.addEventListener('abort', () => { clearTimeout(timer); again(); }, { once: true });
      });
    }
  }

  async #stop(): Promise<void> {
    const running = this.#running;
    if (!running) return;
    this.#running = null;
    running.watcher.stop();
    running.stopped.abort();
    await Promise.all(running.loops);
    await Promise.all([...running.apps.values()].map(({ app }) => app && quickly(app.stop())));
  }

  /** null while everything is fine. */
  appProblem(name: AppName): string | null {
    const state = this.#running?.apps.get(name);
    if (!state) return 'not started';
    if (!state.app) return state.problem ?? 'connecting';
    return state.app.problem ?? null;
  }

  /** Sends every admin a message in one app, the same way alerts go out. Says what to do when that fails. */
  async testAlert(name: AppName): Promise<{ ok: boolean; text: string }> {
    const engine = this.#running?.engine;
    const problem = this.appProblem(name);
    const deliver = engine?.outbox.apps.get(name);
    if (!engine || !deliver || problem) return { ok: false, text: `The bot isn't connected here yet: ${problem ?? 'not started'}.` };
    const app = name === 'discord' ? 'Discord' : 'Telegram';
    const people = this.store.users().filter((u) => u.role === 'admin').flatMap((user) => this.store.identities(user.id).filter((i) => i.platform === name).map((i) => ({ user, to: i })));
    if (!people.length) {
      const enter = name === 'discord' ? 'In Discord, type /join and that code' : 'Send that code to the bot in Telegram';
      return { ok: false, text: this.store.admins()
        ? `No admin uses the bot in ${app} yet. In your other app, send /link to the bot. ${enter} within 15 minutes. Then try again.`
        : 'The bot has no admin yet. Become the admin first, with the code on the overview.' };
    }
    const failed: string[] = [];
    for (const { user, to } of people) {
      const say = speak(pickLanguage(user.lang, engine.defaultLanguage));
      try {
        await deliver({ personId: to.person_id, chatId: to.chat_id, group: false }, { text: say('testAlert') });
      } catch (error) {
        const why = (error as Error).message;
        this.#log(`${name}: the test message could not be sent: ${why}`);
        failed.push(`${user.name}: ${/Cannot send messages to this user/i.test(why) ? "Discord doesn't allow it. Allow direct messages in the privacy settings of the server you share with the bot"
          : /blocked by the user|chat not found|initiate conversation/i.test(why) ? 'the bot may not write to them. Open the bot in Telegram and press Start' : why}`);
      }
    }
    if (failed.length) return { ok: false, text: `The message didn't arrive for ${failed.join('. ')}.` };
    return { ok: true, text: `Sent to ${people.map((p) => p.user.name).join(', ')}. Look in your private chat with the bot in ${app}.` };
  }

  /** The code for the first admin, or null when there is one. */
  adminCode(): string | null {
    if (this.store.admins() || !this.#running) return null;
    if (this.#adminCode.made < Date.now() - CODE_LIFE) this.#adminCode = { value: this.#running.engine.adminCode() ?? '', made: Date.now() };
    return this.#adminCode.value;
  }
}

function check(env: Env): string[] {
  try {
    readConfig(env);
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
}

/** Never let an app that hangs hold up everything else. */
async function quickly(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work.catch(() => {}), new Promise<void>((done) => { timer = setTimeout(done, 5000); })]);
  clearTimeout(timer);
}
