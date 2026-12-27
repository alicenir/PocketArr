import type { Engine } from '../core/engine.ts';
import { Serial } from '../core/serial.ts';
import type { Button, Reply, View } from '../core/types.ts';
import { pickLanguage, speak, type Say } from '../lang/index.ts';

const DAY = 24 * 3_600_000;
const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1024;

export interface Received {
  /** The message's own id, to ignore it when it is delivered twice. */
  id: string;
  personId: string;
  chatId: string;
  name: string;
  text: string;
}

/** One way to reach WhatsApp: WAHA or Meta's own service. */
export interface Transport {
  start(receive: (message: Received) => void): Promise<void>;
  stop(): Promise<void>;
  send(chatId: string, text: string, image?: string): Promise<void>;
  /** For messages we start ourselves, which may follow other rules. `plain` is the text without the numbered choices. */
  alert(chatId: string, lastSeen: number, text: string, plain: string, image?: string): Promise<'sent' | 'plain'>;
}

type Choice = Required<Pick<Button, 'label' | 'action'>>;

const choicesOf = (view: View): Choice[] => (view.buttons ?? []).flat().filter((b): b is Choice => !!b.action);

/** The view as text, with its buttons as a numbered list starting at `first`. */
export function toText(view: View, say: Say, limit: number, first = 1): string {
  const title = view.title ? `*${view.title.replaceAll('*', '')}*\n\n` : '';
  const choices = choicesOf(view).map((c, i) => `*${first + i}.* ${c.label}`).join('\n');
  const list = choices ? `\n\n${choices}\n\n${say('replyNumber')}` : '';
  // Shorten the description, never the choices.
  const room = Math.max(limit - title.length - list.length, 0);
  const words = [view.text, view.details, view.about].filter(Boolean).join('\n\n');
  const text = words.length <= room ? words : `${words.slice(0, Math.max(room - 1, 0)).trimEnd()}…`;
  return `${title}${text}${list}`.slice(0, limit);
}

/** Reads "2", "2." or "1, 3", also in Arabic digits. null when it is not only numbers. */
export function readNumbers(text: string): number[] | null {
  const plain = text.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  if (!/^\d{1,2}(?:[\s,.]+\d{1,2})*[.)]?$/.test(plain)) return null;
  return plain.match(/\d+/g)!.map(Number);
}

/** WhatsApp has no buttons for this, so people answer with the number of their choice. */
export class WhatsApp {
  readonly #engine: Engine;
  readonly #transport: Transport;
  readonly #serial = new Serial();
  readonly #log: (message: string) => void;

  constructor(engine: Engine, transport: Transport, log: (message: string) => void = console.log) {
    this.#engine = engine;
    this.#transport = transport;
    this.#log = log;
    engine.outbox.apps.set('whatsapp', (to, view) => this.#serial.run(to.personId, async () => {
      if (!to.chatId) throw new Error('this person has not written yet');
      const say = this.#say(to.personId);
      // Keep the numbers of the list they may be answering right now, and count on from there.
      const open = this.#menu(to.personId);
      const image = view.photo;
      const text = toText(view, say, image ? CAPTION_LIMIT : TEXT_LIMIT, open.length + 1);
      const how = await transport.alert(to.chatId, to.lastSeen, text, view.text, image);
      if (how === 'sent' && choicesOf(view).length) this.#saveMenu(to.personId, [...open, ...choicesOf(view).map((c) => c.action)]);
    }));
  }

  start(): Promise<void> {
    return this.#transport.start((message) => {
      this.#serial.run(message.personId, () => this.#receive(message)).catch((error: Error) => this.#log(`WhatsApp: ${error.message}`));
    });
  }

  stop(): Promise<void> { return this.#transport.stop(); }

  #say(personId: string): Say { return speak(pickLanguage(this.#engine.store.findUser('whatsapp', personId)?.lang, this.#engine.defaultLanguage)); }

  #menu(personId: string): string[] {
    const row = this.#engine.store.one<{ actions: string }>('SELECT actions FROM menus WHERE person_id = ? AND updated > ?', personId, Date.now() - DAY);
    return row ? (JSON.parse(row.actions) as string[]) : [];
  }

  #saveMenu(personId: string, actions: string[]): void {
    this.#engine.store.run('INSERT INTO menus (person_id, actions, updated) VALUES (?, ?, ?) ON CONFLICT (person_id) DO UPDATE SET actions = excluded.actions, updated = excluded.updated', personId, JSON.stringify(actions), Date.now());
  }

  async #receive(message: Received): Promise<void> {
    const { store } = this.#engine;
    store.run('DELETE FROM seen_messages WHERE at < ?', Date.now() - 2 * DAY);
    if (!store.run('INSERT OR IGNORE INTO seen_messages (id, at) VALUES (?, ?)', message.id, Date.now())) return;

    const from = { platform: 'whatsapp' as const, personId: message.personId, chatId: message.chatId, isPrivate: true, name: message.name };
    const menu = this.#menu(message.personId);
    const numbers = menu.length && store.findUser('whatsapp', message.personId) ? readNumbers(message.text) : null;
    if (!numbers) return this.#answer(message, await this.#engine.handle({ ...from, text: message.text }));

    const actions = numbers.map((n) => menu[n - 1]);
    // Several at once makes sense only for ticking seasons.
    const fine = actions.every((a) => a !== undefined) && (actions.length === 1 || actions.every((a) => /^s:\w+:t:/.test(a!)));
    if (!fine) return this.#transport.send(message.chatId, this.#say(message.personId)('menuRange', { n: menu.length }));
    let reply: Reply | null = null;
    for (const action of new Set(actions)) reply = await this.#engine.handle({ ...from, action: action! });
    await this.#answer(message, reply);
  }

  async #answer({ personId, chatId }: Received, reply: Reply | null): Promise<void> {
    if (!reply) return;
    if (!reply.view) return void (await this.#transport.send(chatId, reply.notice ?? ''));
    const { view } = reply;
    const image = view.samePhoto ? undefined : view.photo;
    await this.#transport.send(chatId, toText(view, this.#say(personId), image ? CAPTION_LIMIT : TEXT_LIMIT), image);
    this.#saveMenu(personId, choicesOf(view).map((c) => c.action));
  }
}
