import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, Locale, MessageFlags, Partials,
  SlashCommandBuilder, StringSelectMenuBuilder, escapeMarkdown,
  type ChatInputCommandInteraction, type Interaction, type Message, type MessageComponentInteraction,
} from 'discord.js';
import { COMMANDS, type Command, type Engine } from '../core/engine.ts';
import { rows } from '../core/context.ts';
import type { Button, Incoming, View } from '../core/types.ts';
import { languages } from '../lang/index.ts';
import { collage } from './collage.ts';

const MAX_ROWS = 5;
const PER_ROW = 5;
const PER_MENU = 25;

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

/** Discord allows five rows of five buttons. Longer lists become menus. */
function components(buttons: Button[][]) {
  const all = buttons.flat();
  if (all.length > MAX_ROWS * PER_ROW) {
    return rows(all.filter((b) => b.action), PER_MENU).slice(0, MAX_ROWS).map((group, i) =>
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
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
    new ActionRowBuilder<ButtonBuilder>().addComponents(row.map((b) => {
      const button = new ButtonBuilder().setLabel(cut(b.number ? `${b.number}. ${b.label}` : b.label, 80));
      return b.url ? button.setStyle(ButtonStyle.Link).setURL(b.url) : button.setStyle(b.tone === 'main' ? ButtonStyle.Primary : b.tone === 'danger' ? ButtonStyle.Danger : ButtonStyle.Secondary).setCustomId(b.action ?? 'none');
    })));
}

export function toMessage(view: View) {
  const card = !!(view.title || view.photo);
  const links = (view.links ?? []).map((l) => `[${l.label}](${l.url})`).join(' · ');
  const words = [view.text, view.details].filter(Boolean).join('\n\n');
  const description = [cut(escapeMarkdown(words), 4094 - links.length), links].filter(Boolean).join('\n\n');
  const embed = card ? new EmbedBuilder().setDescription(description || null) : null;
  if (view.title) embed?.setTitle(cut(view.title, 256));
  if (view.photo) embed?.setImage(view.photo);
  return {
    content: card ? '' : cut(escapeMarkdown(view.text), 2000),
    embeds: embed ? [embed] : [],
    components: components(view.buttons ?? []),
    allowedMentions: { parse: [] },
  };
}

/** The same, with the picture of posters when there is one. */
async function withPicture(view: View) {
  const made = view.posters && (await collage(view.posters));
  return made ? { ...toMessage({ ...view, photo: 'attachment://posters.jpg' }), files: [{ attachment: made, name: 'posters.jpg' }] } : toMessage(view);
}

export class Discord {
  readonly client: Client;
  readonly #engine: Engine;
  readonly #token: string;
  readonly #log: (message: string) => void;

  constructor(engine: Engine, token: string, options: { api?: string; log?: (message: string) => void } = {}) {
    this.#engine = engine;
    this.#token = token;
    this.#log = options.log ?? console.log;
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.DirectMessages],
      // Needed to receive the first private message of someone.
      partials: [Partials.Channel],
      ...(options.api ? { rest: { api: options.api } } : {}),
    });
    this.client.on(Events.InteractionCreate, (interaction) => { void this.#guard(() => this.#interaction(interaction)); });
    this.client.on(Events.MessageCreate, (message) => { void this.#guard(() => this.#message(message)); });
    this.client.on(Events.Error, (error) => this.#log(`Discord: ${error.message}`));
    engine.outbox.apps.set('discord', async (to, view) => {
      if (!to.group) return void (await this.client.users.send(to.personId, await withPicture(view)));
      const channel = await this.client.channels.fetch(to.chatId!);
      if (!channel?.isSendable()) throw new Error('cannot write in that channel');
      await channel.send(await withPicture(view));
    });
  }

  async start(): Promise<void> {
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
    await interaction.editReply({ ...await withPicture(reply?.view ?? { text: reply?.notice ?? '…' }), attachments: [] });
  }

  async #press(interaction: MessageComponentInteraction, action: string): Promise<void> {
    await interaction.deferUpdate();
    const quiet = interaction.message.flags.has(MessageFlags.Ephemeral);
    const reply = await this.#engine.handle({ ...this.#from(interaction, quiet), action });
    if (reply?.notice) await interaction.followUp({ content: cut(reply.notice, 2000), flags: MessageFlags.Ephemeral });
    if (!reply?.view) return;
    if (reply.fresh) await interaction.followUp({ ...await withPicture(reply.view), ...(quiet ? { flags: MessageFlags.Ephemeral } : {}) });
    else await interaction.editReply({ ...await withPicture(reply.view), attachments: [] });
  }

  /** Plain words, in private messages only. */
  async #message(message: Message): Promise<void> {
    if (message.author.bot || !message.channel.isDMBased() || !message.channel.isSendable()) return;
    message.channel.sendTyping().catch(() => {});
    const reply = await this.#engine.handle({
      platform: 'discord', personId: message.author.id, chatId: message.channelId, isPrivate: true, name: message.author.displayName, text: message.content,
    });
    if (reply) await message.channel.send(await withPicture(reply.view ?? { text: reply.notice ?? '' }));
  }
}
