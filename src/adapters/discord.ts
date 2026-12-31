import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, ApplicationFlagsBitField, ContainerBuilder, DiscordAPIError, Events, GatewayIntentBits, InteractionContextType, IntentsBitField, Locale,
  MediaGalleryBuilder, MessageFlags, Options, Partials, RESTJSONErrorCodes, RateLimitError, Routes, SlashCommandBuilder, StringSelectMenuBuilder, TextDisplayBuilder, escapeMarkdown,
  type ChatInputCommandInteraction, type Interaction, type Message, type MessageActionRowComponentBuilder, type MessageComponentInteraction,
} from 'discord.js';
import { COMMANDS, type Command, type Engine } from '../core/engine.ts';
import { rows } from '../core/context.ts';
import type { Target } from '../core/outbox.ts';
import type { Button, Incoming, View } from '../core/types.ts';
import { languages } from '../lang/index.ts';
import { collage } from './collage.ts';
import { paint } from './drawing.ts';

/** Rows of buttons in one card. Discord counts everything in a card and stops at 40, so this leaves room. */
const MAX_ROWS = 8;
const PER_ROW = 5;
/** As many buttons as five full rows, which is what Discord allowed before. */
const MAX_BUTTONS = 25;
const PER_MENU = 25;
/** All the words of one message together. */
const MAX_WORDS = 4000;
/** How many messages we remember the picture of. */
const KEEP = 50;
const PICTURE = 'pocketarr.jpg';
/** What Discord says about a message that can't be reached any more. */
const GONE: unknown[] = [RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel, RESTJSONErrorCodes.MissingAccess];
const NOT_ALLOWED: unknown[] = [RESTJSONErrorCodes.MissingPermissions, RESTJSONErrorCodes.MissingAccess];
/** The edge of a card: blue, yellow for what was asked for, green for what can be watched. */
const EDGE = { none: 0x5865f2, waiting: 0xf0b232, ready: 0x23a55a };

const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** Commands whose answer only the person should see. */
const QUIET: Command[] = ['help', 'requests', 'quality', 'link', 'language', 'pending', 'invite', 'people', 'qualities', 'settings'];
const isQuiet = (name: string) => name === 'join' || QUIET.includes(name as Command);

/** Languages Discord itself knows, for the descriptions in its command list. */
const LOCALES: Record<string, Locale> = { ru: Locale.Russian, es: Locale.SpanishES };

export function slashCommands() {
  const { en } = languages as { en: (typeof languages)[string] };
  const texts = (lang: (typeof languages)[string]): Record<string, string> => ({ ...lang.commands, ...lang.moreCommands });
  return Object.entries(texts(en)).map(([name, description]) => {
    const command = new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild, InteractionContextType.BotDM);
    for (const [code, locale] of Object.entries(LOCALES)) {
      const translated = languages[code] && texts(languages[code])[name];
      if (translated) command.setDescriptionLocalization(locale, cut(translated, 100));
    }
    if (name === 'movie' || name === 'series') command.addStringOption((o) => o.setName('title').setDescription(en.optionTitle).setRequired(true).setMaxLength(200));
    if (name === 'ask') command.addStringOption((o) => o.setName('text').setDescription(en.optionAsk).setRequired(true).setMaxLength(500));
    if (name === 'join') command.addStringOption((o) => o.setName('code').setDescription(en.optionCode).setRequired(true).setMaxLength(20));
    if (name === 'invite') {
      command.addStringOption((o) => o.setName('name').setDescription(en.optionName).setRequired(true).setMaxLength(40));
      command.addStringOption((o) => o.setName('role').setDescription(en.optionRole).addChoices({ name: en.roleMod, value: 'mod' }, { name: en.roleAdmin, value: 'admin' }));
    }
    return command.toJSON();
  });
}

/** Buttons in rows, as given where that fits. Longer lists become menus. */
function components(buttons: Button[][]): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  const all = buttons.flat();
  if (all.length > MAX_BUTTONS) {
    return rows(all.filter((b) => b.action), PER_MENU).slice(0, MAX_ROWS).map((group, i) =>
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`menu${i}`).setPlaceholder(cut(`${group[0]!.label} … ${group.at(-1)!.label}`, 150))
          .addOptions(group.map((b) => ({ label: cut(b.label, 100), value: b.action! })))));
  }
  let layout = buttons.filter((row) => row.length).flatMap((row) => rows(row, PER_ROW));
  while (layout.length > MAX_ROWS) {
    // Join the two neighbours that fit together best.
    let best = -1;
    for (let i = 0; i < layout.length - 1; i++) {
      const size = layout[i]!.length + layout[i + 1]!.length;
      if (size <= PER_ROW && (best < 0 || size < layout[best]!.length + layout[best + 1]!.length)) best = i;
    }
    layout = best < 0 ? rows(all, PER_ROW) : [...layout.slice(0, best), [...layout[best]!, ...layout[best + 1]!], ...layout.slice(best + 2)];
  }
  return layout.map((row) =>
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(row.map((b) => {
      const button = new ButtonBuilder().setLabel(cut(b.number ? `${b.number}. ${b.label}` : b.label, 80));
      return b.url ? button.setStyle(ButtonStyle.Link).setURL(b.url) : button.setStyle(b.tone === 'main' ? ButtonStyle.Primary : b.tone === 'danger' ? ButtonStyle.Danger : ButtonStyle.Secondary).setCustomId(b.action ?? 'none');
    })));
}

const safe = (words: string) => escapeMarkdown(words, { heading: true, maskedLink: true });

/** One card. `picture` is an address, or `attachment://` and the name of a file that is sent along. */
export function toMessage(view: View, picture = view.photo) {
  const card = new ContainerBuilder().setAccentColor(EDGE[view.state ?? 'none']);
  if (picture) card.addMediaGalleryComponents(new MediaGalleryBuilder().addItems({ media: { url: picture } }));
  const title = view.title ? `## ${cut(safe(view.title.replace(/\s+/g, ' ')), 256)}` : '';
  const text = view.state && view.text && !view.title ? `**${safe(view.text)}**` : safe(view.text);
  const words = cut([title, text, safe(view.details ?? ''), safe(view.about ?? '')].filter(Boolean).join('\n\n').replace(/^(## .*)\n\n/, '$1\n'), MAX_WORDS);
  if (words) card.addTextDisplayComponents(new TextDisplayBuilder().setContent(words));
  card.addActionRowComponents(...components(view.compact ?? view.buttons ?? []));
  // Discord doesn't take a card with nothing in it.
  if (!card.components.length) card.addTextDisplayComponents(new TextDisplayBuilder().setContent('…'));
  return { components: [card], flags: MessageFlags.IsComponentsV2 as const, allowedMentions: { parse: [] } };
}

const withFile = (view: View, file: Buffer) => ({ ...toMessage(view, `attachment://${PICTURE}`), files: [{ attachment: file, name: PICTURE }] });

// What we listen to. Without more, Discord shows us only the words in channels that mention the bot.
const INTENTS = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages];

/** The channel and the message. */
type Sent = [channel: string, id: string];

export class Discord {
  readonly client: Client;
  readonly #engine: Engine;
  readonly #token: string;
  readonly #log: (message: string) => void;
  /** The pictures we made, by message, because Discord wants them again with every change. */
  readonly #pictures = new Map<string, Buffer>();
  /** Who was told how to join, so that others can talk in a channel where everything is answered. */
  readonly #told = new Set<string>();

  constructor(engine: Engine, token: string, options: { api?: string; log?: (message: string) => void } = {}) {
    this.#engine = engine;
    this.#token = token;
    this.#log = options.log ?? console.log;
    this.client = new Client({
      intents: INTENTS,
      // Other people's messages are none of our business, so don't keep any.
      makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 0 }),
      // Needed to receive the first private message of someone.
      partials: [Partials.Channel],
      rest: {
        // Discord slows down changes to older messages. Skip those instead of holding up everybody's.
        rejectOnRateLimit: ({ method, route }) => method === 'PATCH' && route === '/channels/:id/messages/:id',
        ...(options.api ? { api: options.api } : {}),
      },
    });
    this.client.on(Events.InteractionCreate, (interaction) => { void this.#guard(() => this.#interaction(interaction)); });
    this.client.on(Events.MessageCreate, (message) => { void this.#guard(() => this.#message(message)); });
    this.client.on(Events.Error, (error) => this.#log(`Discord: ${error.message}`));
    engine.outbox.apps.set('discord', async (to, view) => { await this.#deliver(to, view); });
    engine.outbox.live.set('discord', {
      // People ask in a channel here, and a private message is easily missed.
      inPlace: true,
      send: async (to, view) => {
        const { channelId, id } = await this.#deliver(to, view);
        return JSON.stringify([channelId, id] satisfies Sent);
      },
      update: (message, view) => this.#change(message, view),
      remove: async (message) => {
        const [channel, id] = JSON.parse(message) as Sent;
        this.#pictures.delete(id);
        await (await this.#channel(channel)).messages.delete(id);
      },
    });
  }

  async #channel(id: string) {
    const channel = await this.client.channels.fetch(id);
    if (!channel?.isSendable()) throw new Error('cannot write in that channel');
    return channel;
  }

  async #deliver(to: Target, view: View): Promise<Message> {
    if (!to.group) return this.#send(view, (message) => this.client.users.send(to.personId, message));
    const channel = await this.#channel(to.chatId!);
    return this.#send(view, (message) => channel.send(message));
  }

  /** Changes a message that was sent before. False when it is gone. */
  async #change(message: string, view: View): Promise<boolean> {
    const [channelId, id] = JSON.parse(message) as Sent;
    try {
      const { messages } = await this.#channel(channelId);
      const { look, file } = await this.#look(view, id);
      const edit = (body: ReturnType<typeof toMessage>) => messages.edit(id, { ...body, attachments: [] });
      if (file) await this.#orPlain(() => edit(withFile(look, file)), () => edit(toMessage(view)));
      else await edit(toMessage(look));
      this.#remember(id, file);
      return true;
    } catch (error) {
      if (error instanceof RateLimitError) return true;
      if (error instanceof DiscordAPIError && GONE.includes(error.code)) return false;
      throw error;
    }
  }

  /** In a channel where the bot may not attach files, the plain card has to do. */
  async #orPlain<T>(drawn: () => Promise<T>, plain: () => Promise<T>): Promise<T> {
    try {
      return await drawn();
    } catch (error) {
      if (!(error instanceof DiscordAPIError) || error.code !== RESTJSONErrorCodes.MissingPermissions) throw error;
      return plain();
    }
  }

  /** The picture that belongs to a view, if we make one, and the view that goes with it. */
  async #look(view: View, before?: string): Promise<{ look: View; file: Buffer | undefined }> {
    const drawn = view.art && await paint(view.art, this.#log);
    if (drawn) return { look: { ...view, ...view.art!.instead }, file: drawn };
    const file = (view.posters && (await collage(view.posters))) || (view.samePhoto && before && this.#pictures.get(before)) || undefined;
    return { look: view, file };
  }

  #remember(id: string, file: Buffer | undefined): void {
    this.#pictures.delete(id);
    if (file) this.#pictures.set(id, file);
    if (this.#pictures.size > KEEP) this.#pictures.delete(this.#pictures.keys().next().value!);
  }

  async #send(view: View, send: (message: ReturnType<typeof toMessage> & { files?: { attachment: Buffer; name: string }[] }) => Promise<Message>): Promise<Message> {
    const { look, file } = await this.#look(view);
    if (!file) return send(toMessage(look));
    const sent = await this.#orPlain(() => send(withFile(look, file)), () => send(toMessage(view)));
    this.#remember(sent.id, file);
    return sent;
  }

  /** Changes the message of a command or a button. */
  async #edit(interaction: ChatInputCommandInteraction | MessageComponentInteraction, view: View): Promise<void> {
    const { look, file } = await this.#look(view, interaction.isMessageComponent() ? interaction.message.id : undefined);
    const sent = await interaction.editReply({ ...(file ? withFile(look, file) : toMessage(look)), attachments: [] });
    this.#remember(sent.id, file);
  }

  /** Asking for all words while the switch for it is off would end the connection, so look first. */
  async #mayReadAll(): Promise<boolean> {
    try {
      const { flags = 0 } = await this.client.rest.setToken(this.#token).get(Routes.currentApplication()) as { flags?: number };
      return new ApplicationFlagsBitField(flags).any(['GatewayMessageContent', 'GatewayMessageContentLimited']);
    } catch (error) {
      // Logging in explains a wrong token better.
      if (error instanceof DiscordAPIError && error.status === 401) return false;
      throw error;
    }
  }

  async start(): Promise<void> {
    const all = await this.#mayReadAll();
    this.#engine.canListen = all;
    if (all) this.client.options.intents = new IntentsBitField([...INTENTS, GatewayIntentBits.MessageContent]).freeze();
    const ready = new Promise<Client<true>>((done) => { this.client.once(Events.ClientReady, done); });
    await this.client.login(this.#token);
    const client = await ready;
    await client.application.commands.set(slashCommands());
    this.#log(`Discord: connected as ${client.user.username}`);
  }

  get problem(): string | null { return this.client.isReady() ? null : 'no connection to Discord right now'; }

  async stop(): Promise<void> { await this.client.destroy(); }

  async #guard(work: () => Promise<void>): Promise<void> {
    try { await work(); } catch (error) { this.#log(`Discord: ${(error as Error).message}`); }
  }

  async #interaction(interaction: Interaction): Promise<void> {
    if (interaction.isChatInputCommand()) return this.#command(interaction);
    if (interaction.isButton()) return this.#press(interaction, interaction.customId);
    if (interaction.isStringSelectMenu()) return this.#press(interaction, interaction.values[0] ?? '');
  }

  #from(interaction: ChatInputCommandInteraction | MessageComponentInteraction, quiet: boolean): Incoming {
    return {
      platform: 'discord',
      personId: interaction.user.id,
      chatId: interaction.channelId,
      isPrivate: quiet || interaction.context === InteractionContextType.BotDM,
      name: interaction.user.displayName,
      lang: interaction.locale,
    };
  }

  async #command(interaction: ChatInputCommandInteraction): Promise<void> {
    const name = interaction.commandName;
    if (name !== 'join' && !(name in COMMANDS)) return;
    // People who haven't joined get their answer quietly too.
    const quiet = isQuiet(name) || !this.#engine.store.findUser('discord', interaction.user.id);
    // Discord wants a sign of life within three seconds.
    await interaction.deferReply(quiet ? { flags: MessageFlags.Ephemeral } : {});
    const words = interaction.options.data.map((o) => String(o.value)).join(' ');
    const reply = await this.#engine.handle({ ...this.#from(interaction, quiet), text: `/${name} ${words}` });
    await this.#edit(interaction, reply?.view ?? { text: reply?.notice ?? '…' });
  }

  async #press(interaction: MessageComponentInteraction, action: string): Promise<void> {
    await interaction.deferUpdate();
    const quiet = interaction.message.flags.has(MessageFlags.Ephemeral);
    const reply = await this.#engine.handle({ ...this.#from(interaction, quiet), action });
    if (reply?.notice) await interaction.followUp({ content: cut(reply.notice, 2000), flags: MessageFlags.Ephemeral });
    if (!reply?.view) return;
    // Messages from before this design can't turn into a card, so they get a new one.
    const old = !interaction.message.flags.has(MessageFlags.IsComponentsV2);
    if (reply.fresh || old) await this.#send(reply.view, (message) => interaction.followUp({ ...message, flags: quiet ? [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] : message.flags }));
    else await this.#edit(interaction, reply.view);
  }

  /** What someone said to the bot in a channel. null when it wasn't for the bot. */
  #said(message: Message): string | null {
    const { content, mentions } = message;
    const me = this.client.user!.id;
    // The bot also has a role with its own name, which is easily picked instead.
    const role = mentions.roles.find((r) => r.tags?.botId === me);
    if (!mentions.users.has(me) && !role) return this.#overheard(message);
    return content.replace(new RegExp(`<@!?${me}>${role ? `|<@&${role.id}>` : ''}`, 'g'), ' ').trim();
  }

  /** Where everything is for the bot, except what people say to each other. */
  #overheard({ content, mentions, author, channelId, system }: Message): string | null {
    if (system || !content.trim() || !this.#engine.listensTo(channelId)) return null;
    if (mentions.users.size || mentions.roles.size || mentions.everyone || (mentions.repliedUser && mentions.repliedUser.id !== this.client.user!.id)) return null;
    if (!this.#engine.store.findUser('discord', author.id)) {
      if (this.#told.has(author.id)) return null;
      this.#told.add(author.id);
    }
    return content.trim();
  }

  /** Plain words: in private messages, and in a channel when they are meant for the bot. */
  async #message(message: Message): Promise<void> {
    const { author, channel } = message;
    if (author.bot || !channel.isSendable()) return;
    const isPrivate = channel.isDMBased();
    const words = isPrivate ? message.content : this.#said(message);
    if (words === null) return;
    channel.sendTyping().catch(() => {});
    const reply = await this.#engine.handle({
      platform: 'discord', personId: author.id, chatId: message.channelId, isPrivate, toBot: !isPrivate, name: author.displayName, text: words,
    });
    if (!reply) return;
    const view = reply.view ?? { text: reply.notice ?? '' };
    try {
      await this.#send(view, (card) => channel.send(card));
    } catch (error) {
      // It can read that channel, but not write there.
      if (isPrivate || !(error instanceof DiscordAPIError) || !NOT_ALLOWED.includes(error.code)) throw error;
      await this.#send(view, (card) => author.send(card));
    }
  }
}
