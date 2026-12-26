import { pickLanguage, speak, languages, type Key } from '../lang/index.ts';
import type { Library } from '../library/types.ts';
import type { Ai } from './ai.ts';
import { Cards } from './cards.ts';
import { atLeast, errorKey, roleKey, rows, text, typed, type Context } from './context.ts';
import { Outbox } from './outbox.ts';
import { Qualities } from './quality.ts';
import { Requests } from './requests.ts';
import { Serial } from './serial.ts';
import type { Store } from './store.ts';
import { sameTitle, smallTalk, understand } from './understand.ts';
import type { Incoming, Platform, Reply, Role } from './types.ts';

const CODE = /^[A-Z0-9]{8}$/;
const HOUR = 3_600_000;
const MAX_WRONG_CODES = 5;

export type Command =
  | 'start' | 'help' | 'movie' | 'series' | 'ask' | 'requests' | 'quality' | 'queue' | 'link' | 'language'
  | 'pending' | 'invite' | 'people' | 'qualities' | 'settings';

export const COMMANDS: Record<Command, { role: Role; private?: boolean }> = {
  start: { role: 'user' },
  help: { role: 'user' },
  movie: { role: 'user' },
  series: { role: 'user' },
  ask: { role: 'user' },
  requests: { role: 'user' },
  quality: { role: 'user' },
  queue: { role: 'user' },
  language: { role: 'user' },
  link: { role: 'user', private: true },
  pending: { role: 'mod' },
  invite: { role: 'admin', private: true },
  people: { role: 'admin', private: true },
  qualities: { role: 'admin' },
  settings: { role: 'admin' },
};

export interface EngineOptions {
  defaultLanguage?: string;
  ai?: Ai | undefined;
  log?: (message: string) => void;
}

/** Decides what to answer. Knows nothing about how any chat app shows it. */
/** "2 hr 5 min" in the person's language. Minutes stop mattering after a day. */
function duration(total: number, lang: string): string {
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  return new Intl.DurationFormat(lang, { style: 'short' }).format({ days, hours, minutes: days ? 0 : total % 60 });
}

export class Engine {
  readonly store: Store;
  readonly library: Library;
  readonly qualities: Qualities;
  readonly cards: Cards;
  readonly outbox: Outbox;
  readonly requests: Requests;
  /** Makes a link that joins with one tap, for apps that have one. */
  inviteLink: ((code: string) => string) | undefined;
  readonly defaultLanguage: string;
  readonly #ai: Ai | undefined;
  readonly #log: (message: string) => void;
  readonly #serial = new Serial();
  readonly #wrongCodes = new Map<string, number[]>();

  constructor(store: Store, library: Library, options: EngineOptions = {}) {
    this.store = store;
    this.library = library;
    this.defaultLanguage = options.defaultLanguage ?? 'en';
    this.#ai = options.ai;
    this.#log = options.log ?? console.log;
    this.qualities = new Qualities(store, library);
    this.outbox = new Outbox(store, this.#log);
    this.requests = new Requests(store, library, this.outbox, this.defaultLanguage, this.#log);
    this.cards = new Cards(store, library, this.qualities, this.requests);
  }

  /** Until someone is an admin, a new code to become one is made at every start. */
  adminCode(): string | null {
    return this.store.admins() ? null : this.store.addCode({ role: 'admin', hours: 24 });
  }

  /** Answers one person's messages one at a time, so a double tap can't add something twice. null means say nothing. */
  handle(from: Incoming): Promise<Reply | null> {
    const work = this.#serial.run(`${from.platform}:${from.personId}`, () => this.#answer(from));
    void work.finally(() => {
      this.outbox.flush().catch((error: Error) => this.#log(`Could not send messages: ${error.message}`));
    });
    return work;
  }

  async #answer(from: Incoming): Promise<Reply | null> {
    const user = this.store.findUser(from.platform, from.personId);
    const lang = pickLanguage(user?.lang, from.lang, this.defaultLanguage);
    const say = speak(lang);
    try {
      if (!user) return this.#stranger(from, say);
      this.store.seen(from.platform, from.personId, from.isPrivate ? from.chatId : null);
      const ctx: Context = { from, user, lang, say };
      return from.action ? await this.#action(ctx, from.action) : await this.#text(ctx, (from.text ?? '').trim());
    } catch (error) {
      this.#log(`Could not answer: ${(error as Error).stack ?? error}`);
      return from.action ? { notice: say(errorKey(error)) } : text(say(errorKey(error)));
    }
  }

  // Joining

  #stranger(from: Incoming, say: Context['say']): Reply | null {
    const words = (from.text ?? '').trim();
    const command = words.startsWith('/');
    if (from.action) return { notice: say('needCode') };
    if (!from.isPrivate) return command ? text(say('privateOnly')) : null;
    const code = words.replace(/^\/?(start|join)(?=\s|$)/i, '').replace(/[\s-]/g, '').toUpperCase();
    if (!CODE.test(code)) {
      // On WhatsApp strangers may be friends of the number's owner who know nothing about a bot.
      return from.platform === 'whatsapp' ? null : text(say('needCode'));
    }
    return this.#useCode(from, code, say);
  }

  #useCode(from: Incoming, value: string, say: Context['say']): Reply {
    const key = `${from.platform}:${from.personId}`;
    const recent = (this.#wrongCodes.get(key) ?? []).filter((time) => time > Date.now() - HOUR);
    if (recent.length >= MAX_WRONG_CODES) return text(say('tooManyCodes'));
    const code = this.store.takeCode(value);
    if (!code) {
      this.#wrongCodes.set(key, [...recent, Date.now()]);
      return text(say('badCode'));
    }
    this.#wrongCodes.delete(key);
    const linked = code.user_id === null ? undefined : this.store.user(code.user_id);
    const userId = linked?.id ?? this.store.addUser(code.name ?? from.name, code.role ?? 'user');
    this.store.addIdentity(from.platform, from.personId, userId, from.chatId);
    const user = this.store.user(userId)!;
    if (linked) return text(speak(pickLanguage(user.lang, from.lang, this.defaultLanguage))('linked', { name: user.name }));
    return text(`${say('welcome', { name: user.name })}\n\n${this.#helpText({ from, user, lang: '', say })}`);
  }

  // Words

  async #text(ctx: Context, words: string): Promise<Reply | null> {
    if (!words) return null;
    const slash = /^\/(\w+)\s*([\s\S]*)$/.exec(words);
    const [, name = '', rest = ''] = slash ?? /^(\S+)\s*([\s\S]*)$/.exec(words) ?? [];
    const command = name.toLowerCase();
    if (command === 'join' && (slash || CODE.test(rest.trim().toUpperCase()))) return text(ctx.say('alreadyJoined'));
    if (command in COMMANDS && (slash || (ctx.from.isPrivate && this.#isCommand(ctx, command as Command, rest.trim())))) return this.#command(ctx, command as Command, rest.trim());
    if (slash) return ctx.from.isPrivate ? text(this.#helpText(ctx)) : null;
    if (!ctx.from.isPrivate) return null;
    if (CODE.test(words) && /\d/.test(words)) return text(ctx.say('alreadyJoined'));
    return this.#plain(ctx, words);
  }

  /** A title, or a whole sentence in someone's own words. */
  async #plain(ctx: Context, words: string): Promise<Reply> {
    const { cards } = this;
    const talk = smallTalk(words);
    if (talk) return this.#command(ctx, talk, '');
    if (words.length > 500) return text(this.#helpText(ctx));

    // "Get Out" is a movie, not an order. So first look for exactly what was written.
    const literal = await cards.find(ctx, null, words);
    if (literal.some((item) => sameTitle(item.title, words) || sameTitle(`${item.title} ${item.year}`, words))) return cards.show(ctx, words, literal);

    const smart = await this.#ai?.understand(ctx.user.id, words);
    if (smart && 'talk' in smart) return this.#command(ctx, smart.talk, '');
    if (smart && 'ideas' in smart) return (await cards.suggest(ctx, smart.ideas, smart.quality)) ?? text(ctx.say('noIdeas'));
    for (const meaning of smart ? [smart, understand(words)] : [understand(words)]) {
      const items = await cards.find(ctx, meaning.kind, meaning.title);
      if (items.length) return cards.show(ctx, meaning.title, items, meaning);
    }
    return cards.show(ctx, words, literal);
  }

  /** Without a slash, "Search Party" or "People" may well be a title. */
  #isCommand({ user }: Context, command: Command, rest: string): boolean {
    if (command === 'movie' || command === 'series') return true;
    if (command === 'ask' || !atLeast(user, COMMANDS[command].role)) return false;
    return command === 'invite' || !rest;
  }

  async #command(ctx: Context, command: Command, rest: string): Promise<Reply> {
    const { say, from, user } = ctx;
    const rule = COMMANDS[command];
    if (!atLeast(user, rule.role)) return text(say('notAllowed'));
    if (rule.private && !from.isPrivate) return text(say('privateOnly'));
    switch (command) {
      case 'start':
      case 'help': return text(this.#helpText(ctx));
      case 'movie':
      case 'series': return this.cards.search(ctx, command, rest);
      case 'ask': return rest ? this.#plain(ctx, rest) : text(this.#helpText(ctx));
      case 'quality': return this.qualities.overview(ctx);
      case 'qualities': return this.qualities.permissionAction(ctx, []);
      case 'queue': return this.#queue(ctx);
      case 'requests': return this.requests.mine(ctx);
      case 'pending': return this.requests.pending(ctx);
      case 'settings': return this.requests.settings(ctx, []);
      case 'invite': return this.#invite(ctx, rest);
      case 'people': return this.#people(ctx, []);
      case 'link': return text(say('linkCode', { code: this.store.addCode({ userId: user.id, hours: 0.25 }) }));
      case 'language': return this.#language(ctx, []);
    }
  }

  // Buttons. Every handler checks the role again: hiding a button is not a lock.

  async #action(ctx: Context, action: string): Promise<Reply> {
    const [area, ...rest] = action.split(':');
    switch (area) {
      case 's': return this.cards.action(ctx, rest);
      case 'dq': return this.qualities.defaultAction(ctx, rest);
      case 'aq': return this.qualities.permissionAction(ctx, rest);
      case 'p': return this.#people(ctx, rest);
      case 'r': return this.requests.action(ctx, rest);
      case 'cfg': return this.requests.settings(ctx, rest);
      case 'lang': return this.#language(ctx, rest);
      case 'queue': return this.#queue(ctx);
    }
    return { notice: ctx.say('expired') };
  }

  #helpText({ from, user, say }: Context): string {
    const names = Object.fromEntries((Object.keys(COMMANDS) as Command[]).map((c) => [c, typed(from, c)]));
    return say('help', names) + (this.#ai ? say('helpIdeas') : '') + (atLeast(user, 'mod') ? say('helpMod', names) : '') + (atLeast(user, 'admin') ? say('helpAdmin', names) : '');
  }

  /** Checks for new arrivals now and then until `stop` is called. */
  watchLibrary(seconds: number): { stop(): void } {
    let timer: NodeJS.Timeout;
    let stopped = false;
    const round = async () => {
      try {
        await this.requests.check();
        await this.outbox.flush();
      } catch (error) {
        this.#log(`Checking for new arrivals failed: ${(error as Error).message}`);
      }
      if (!stopped) timer = setTimeout(round, seconds * 1000);
    };
    timer = setTimeout(round, 5000);
    return { stop: () => { stopped = true; clearTimeout(timer); } };
  }

  async #queue({ say, lang }: Context): Promise<Reply> {
    const queue = await this.library.queue();
    if (!queue) return text(say('queueNone'));
    if (!queue.length) return text(say('queueEmpty'));
    const lines = queue.slice(0, 15).map((q) => {
      const season = q.season === undefined ? '' : ` · ${q.season === 0 ? say('specials') : say('season', { n: q.season })}`;
      const done = Math.floor(q.percent / 10);
      return [
        `${q.kind === 'movie' ? '🎬' : '📺'} ${q.title}${season}`,
        `${'🟩'.repeat(done)}${'⬜'.repeat(10 - done)} ${q.percent}%`,
        q.minutesLeft && `⏱ ${say('timeLeft', { time: duration(q.minutesLeft, lang) })}`,
      ].filter(Boolean).join('\n');
    });
    return { view: { title: say('queueTitle'), text: lines.join('\n\n'), buttons: [[{ label: say('refresh'), action: 'queue' }]] } };
  }

  // People

  #invite({ say, from }: Context, rest: string): Reply {
    const words = rest.split(/\s+/).filter(Boolean);
    const last = words.at(-1)?.toLowerCase();
    const role: Role = words.length > 1 && (last === 'admin' || last === 'mod') ? last : 'user';
    const name = (role === 'user' ? words : words.slice(0, -1)).join(' ').slice(0, 40);
    if (!name) return text(say('inviteNeedsName', { example: typed(from, 'invite Dana') }));
    const code = this.store.addCode({ role, name, hours: 24 * 7 });
    const link = this.inviteLink?.(code);
    return text(say('invite', { name, role: say(roleKey[role]), code }) + (link ? `\nTelegram: ${link}` : ''));
  }

  #people(ctx: Context, [idText, verb, arg]: string[]): Reply {
    const { say, user } = ctx;
    if (!atLeast(user, 'admin')) return { notice: say('notAllowed') };
    const person = this.store.user(Number(idText));
    if (!person) {
      const buttons = this.store.users().map((u) => ({ label: `${u.name} · ${say(roleKey[u.role])}`, action: `p:${u.id}` }));
      return { view: { text: say('peopleTitle'), buttons: rows(buttons.slice(0, 90), 1) } };
    }
    const lastAdmin = person.role === 'admin' && this.store.admins() === 1;
    if (verb === 'role' && (arg === 'admin' || arg === 'mod' || arg === 'user')) {
      if (lastAdmin && arg !== 'admin') return { notice: say('lastAdmin') };
      this.store.setRole(person.id, arg);
      return this.#people({ ...ctx, user: this.store.user(user.id)! }, person.id === user.id && arg !== 'admin' ? [] : [String(person.id)]);
    }
    if (verb === 'del' || verb === 'dely') {
      if (lastAdmin) return { notice: say('lastAdmin') };
      if (verb === 'dely') {
        this.store.removeUser(person.id);
        return text(say('personRemoved', { name: person.name }));
      }
      return {
        view: {
          text: say('removePersonSure', { name: person.name }),
          buttons: [[{ label: say('removePerson'), action: `p:${person.id}:dely` }, { label: say('back'), action: `p:${person.id}` }]],
        },
      };
    }
    const names: Record<Platform, string> = { telegram: 'Telegram', discord: 'Discord', whatsapp: 'WhatsApp' };
    const apps = this.store.identities(person.id).map((i) => names[i.platform]).join(', ');
    const others = (['user', 'mod', 'admin'] as const).filter((r) => r !== person.role);
    return {
      view: {
        text: say('person', { name: person.name, role: say(roleKey[person.role]), apps }),
        buttons: [
          others.map((r) => ({ label: say('makeRole', { role: say(roleKey[r]) }), action: `p:${person.id}:role:${r}` })),
          [{ label: say('removePerson'), action: `p:${person.id}:del` }, { label: say('back'), action: 'p' }],
        ],
      },
    };
  }

  #language({ user, say }: Context, [code]: string[]): Reply {
    if (code && code in languages) {
      this.store.setLang(user.id, code);
      return text(speak(code)('languageSet'));
    }
    const buttons = Object.entries(languages).map(([id, strings]) => ({ label: strings.languageName, action: `lang:${id}` }));
    return { view: { text: say('languagePick'), buttons: rows(buttons, 2) } };
  }
}

export type { Key };
