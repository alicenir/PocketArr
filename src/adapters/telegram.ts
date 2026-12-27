import { Bot, GrammyError, InlineKeyboard, InputFile, type Context } from 'grammy';
import type { Engine } from '../core/engine.ts';
import type { Button, Incoming, Reply, View } from '../core/types.ts';
import { languages } from '../lang/index.ts';
import { collage } from './collage.ts';
import { paint } from './drawing.ts';

const CAPTION_LIMIT = 1024;
const TEXT_LIMIT = 4096;

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** Longer stories are folded, so that the buttons stay on the screen. */
const LONG = 500;

/** Telegram counts the length without the tags, so cut first and add them after. */
export function toHtml(view: View, limit: number): string {
  const title = view.title ? cut(view.title, 200) : '';
  const about = cut(view.about ?? '', 400);
  const body = cut(view.text, limit - title.length - about.length - 6);
  const details = cut(view.details ?? '', Math.max(limit - title.length - about.length - body.length - 6, 0));
  return [
    `${title ? `<b>${escape(title)}</b>${view.details === undefined ? '\n\n' : '\n'}` : ''}${escape(body)}`.trimEnd(),
    details && (details.length > LONG ? `<blockquote expandable>${escape(details)}</blockquote>` : escape(details)),
    escape(about),
  ].filter(Boolean).join('\n\n');
}

const label = (b: Button) => (b.number ? `${b.number}. ${b.label}` : b.label);

/** What to show above the words, if anything. */
async function picture(view: View): Promise<string | InputFile | undefined> {
  if (!view.posters) return view.photo;
  const made = await collage(view.posters);
  return made ? new InputFile(made, 'posters.jpg') : undefined;
}

function keyboard(view: View): InlineKeyboard {
  return new InlineKeyboard((view.buttons ?? []).map((row) => row.map((b) => (b.url ? { text: b.label, url: b.url } : { text: label(b), callback_data: b.action ?? 'none', ...(b.tone ? { style: b.tone === 'main' ? 'primary' as const : 'danger' as const } : {}) }))));
}

const unchanged = (error: unknown) => error instanceof GrammyError && error.description.includes('message is not modified');

/** The chat, the message, and whether it has a picture. */
type Sent = [chat: string, id: number, photo: boolean];

export class Telegram {
  readonly bot: Bot;
  readonly #engine: Engine;
  readonly #log: (message: string) => void;
  readonly #retryAfter: number;
  readonly #stopping = new AbortController();
  #failed = { at: 0, reason: '' };

  constructor(engine: Engine, token: string, options: { apiRoot?: string; retryAfter?: number; log?: (message: string) => void } = {}) {
    this.#engine = engine;
    this.#retryAfter = options.retryAfter ?? 15_000;
    this.#log = options.log ?? console.log;
    this.bot = new Bot(token, options.apiRoot ? { client: { apiRoot: options.apiRoot } } : {});
    // Not awaited: one person's slow search must not hold up everybody else.
    this.bot.on('message:text', (ctx) => { void this.#guard(() => this.#message(ctx, ctx.msg.text)); });
    this.bot.on('callback_query:data', (ctx) => { void this.#guard(() => this.#press(ctx, ctx.callbackQuery.data)); });
    // A person's private chat has the same id as the person.
    engine.outbox.apps.set('telegram', async (to, view) => { await this.send(to.group ? to.chatId! : to.personId, view); });
    engine.outbox.live.set('telegram', {
      send: async (to, view) => {
        const chat = to.group ? to.chatId! : to.personId;
        const { id, photo } = await this.send(chat, view);
        return JSON.stringify([chat, id, photo]);
      },
      update: (message, view) => this.#change(message, view),
      remove: async (message) => {
        const [chat, id] = JSON.parse(message) as Sent;
        await this.bot.api.deleteMessage(chat, id);
      },
    });
    this.bot.catch((error) => this.#log(`Telegram: ${error.message}`));
  }

  async start(): Promise<void> {
    // Without this it would go on trying to connect after it was stopped.
    await this.bot.init(this.#stopping.signal as Parameters<Bot['init']>[0]);
    this.#engine.inviteLink = (code) => `https://t.me/${this.bot.botInfo.username}?start=${code}`;
    await this.#setCommands();
    this.#log(`Telegram: connected as @${this.bot.botInfo.username}`);
    void this.#poll();
  }

  /** Starts again when it stops by itself, for example because an old copy was still running. */
  async #poll(): Promise<void> {
    while (!this.#stopping.signal.aborted) {
      try {
        await this.bot.start({ allowed_updates: ['message', 'callback_query'] });
      } catch (error) {
        this.#failed = { at: Date.now(), reason: (error as Error).message };
        this.#log(`Telegram stopped, trying again: ${(error as Error).message}`);
        await new Promise((again) => setTimeout(again, this.#retryAfter));
      }
    }
  }

  /** What went wrong within the last minute. */
  get problem(): string | null { return this.#failed.at > Date.now() - 60_000 ? this.#failed.reason : null; }

  async stop(): Promise<void> {
    this.#stopping.abort();
    await this.bot.stop();
  }

  async #setCommands(): Promise<void> {
    for (const [code, strings] of Object.entries(languages)) {
      const commands = Object.entries(strings.commands).map(([command, description]) => ({ command, description }));
      await this.bot.api.setMyCommands(commands, code === 'en' ? {} : { language_code: code as 'en' });
    }
  }

  async #guard(work: () => Promise<void>): Promise<void> {
    try { await work(); } catch (error) { this.#log(`Telegram: ${(error as Error).message}`); }
  }

  #from(ctx: Context): Incoming | null {
    if (!ctx.from || !ctx.chat || ctx.from.is_bot) return null;
    return {
      platform: 'telegram',
      personId: String(ctx.from.id),
      chatId: String(ctx.chat.id),
      isPrivate: ctx.chat.type === 'private',
      name: ctx.from.first_name,
      lang: ctx.from.language_code,
    };
  }

  async #message(ctx: Context, words: string): Promise<void> {
    const from = this.#from(ctx);
    if (!from) return;
    const addressed = /^(\/\w+)@(\w+)/.exec(words);
    if (addressed && (addressed[2] ?? '').toLowerCase() !== (this.bot.botInfo.username ?? '').toLowerCase()) return;
    const typing = words.startsWith('/') || from.isPrivate ? ctx.replyWithChatAction('typing').catch(() => {}) : undefined;
    const reply = await this.#engine.handle({ ...from, text: words.replace(/^(\/\w+)@\w+/, '$1') });
    await typing;
    if (reply) await this.send(from.chatId, reply.view ?? { text: reply.notice ?? '' }, ctx.msg?.message_thread_id && ctx.msg.is_topic_message ? ctx.msg.message_thread_id : undefined);
  }

  async #press(ctx: Context, action: string): Promise<void> {
    const from = this.#from(ctx);
    if (!from) return;
    const reply = await this.#engine.handle({ ...from, action });
    await ctx.answerCallbackQuery(reply?.notice ? { text: cut(reply.notice, 200), show_alert: true } : {}).catch(() => {});
    if (reply?.view) await this.#update(ctx, reply);
  }

  /** The drawing with the few words it leaves, or the plain message when there is no drawing. */
  async #look(view: View): Promise<{ look: View; photo: string | InputFile | undefined }> {
    const drawn = view.art && await paint(view.art, this.#log);
    if (drawn) return { look: { ...view, ...view.art!.instead }, photo: new InputFile(drawn, 'pocketarr.jpg') };
    return { look: view, photo: await picture(view) };
  }

  async #update(ctx: Context, { view, fresh }: Reply): Promise<void> {
    const message = ctx.callbackQuery?.message;
    if (!view) return;
    const chat = String(ctx.chat!.id);
    const thread = message && 'is_topic_message' in message && message.is_topic_message ? message.message_thread_id : undefined;
    if (!message || fresh) return void (await this.send(chat, view, thread));
    const hasPhoto = 'photo' in message && !!message.photo;
    try {
      const { look, photo } = await this.#look(view);
      const more = { parse_mode: 'HTML' as const, reply_markup: keyboard(hasPhoto ? look : view) };
      if (hasPhoto && view.samePhoto) {
        await ctx.editMessageCaption({ caption: toHtml(look, CAPTION_LIMIT), ...more });
      } else if (hasPhoto && photo) {
        await ctx.editMessageMedia({ type: 'photo', media: photo, caption: toHtml(look, CAPTION_LIMIT), parse_mode: 'HTML' }, { reply_markup: keyboard(look) });
      } else if (!hasPhoto && (!photo || view.samePhoto)) {
        await ctx.editMessageText(toHtml(view, TEXT_LIMIT), more);
      } else {
        await this.send(chat, view, thread);
        await ctx.deleteMessage().catch(() => {});
      }
    } catch (error) {
      if (unchanged(error)) return;
      // The message may be too old to change, or its poster gone.
      await this.send(chat, view, thread);
      await ctx.deleteMessage().catch(() => {});
    }
  }

  /** Changes a message that was sent before. False when it is gone. */
  async #change(message: string, view: View): Promise<boolean> {
    const [chat, id, hasPhoto] = JSON.parse(message) as Sent;
    const { look, photo } = await this.#look(view);
    try {
      if (!hasPhoto) await this.bot.api.editMessageText(chat, id, toHtml(view, TEXT_LIMIT), { parse_mode: 'HTML', reply_markup: keyboard(view) });
      else if (photo) await this.bot.api.editMessageMedia(chat, id, { type: 'photo', media: photo, caption: toHtml(look, CAPTION_LIMIT), parse_mode: 'HTML' }, { reply_markup: keyboard(look) });
      else await this.bot.api.editMessageCaption(chat, id, { caption: toHtml(look, CAPTION_LIMIT), parse_mode: 'HTML', reply_markup: keyboard(look) });
      return true;
    } catch (error) {
      if (unchanged(error)) return true;
      if (error instanceof GrammyError && (error.error_code === 400 || error.error_code === 403)) return false;
      throw error;
    }
  }

  async send(chatId: string, view: View, thread?: number): Promise<{ id: number; photo: boolean }> {
    const { look, photo } = await this.#look(view);
    const place = { parse_mode: 'HTML' as const, ...(thread ? { message_thread_id: thread } : {}) };
    if (photo) {
      try {
        const sent = await this.bot.api.sendPhoto(chatId, photo, { caption: toHtml(look, CAPTION_LIMIT), ...place, reply_markup: keyboard(look) });
        return { id: sent.message_id, photo: true };
      } catch (error) {
        // 400 here means Telegram could not use the poster. Anything else is a real failure.
        if (!(error instanceof GrammyError) || error.error_code !== 400) throw error;
      }
    }
    const sent = await this.bot.api.sendMessage(chatId, toHtml(view, TEXT_LIMIT), { ...place, reply_markup: keyboard(view), link_preview_options: { is_disabled: true } });
    return { id: sent.message_id, photo: false };
  }
}
