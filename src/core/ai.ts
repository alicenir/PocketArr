import type { Kind } from '../library/types.ts';
import type { Meaning, Talk } from './understand.ts';
import { asker, vendor, type AiConfig, type Asker } from './vendors.ts';

const DAY = 24 * 3_600_000;
const PER_PERSON = 100;
const MAX_IDEAS = 10;
const INTENTS = ['find', 'suggest', 'queue', 'requests', 'help'] as const;

const SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: [...INTENTS] },
    title: { type: 'string' },
    kind: { type: 'string', enum: ['movie', 'series', 'unknown'] },
    seasons: { type: 'array', items: { type: 'integer' } },
    quality: { type: 'string' },
    heading: { type: 'string' },
    ideas: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, year: { type: 'integer' }, kind: { type: 'string', enum: ['movie', 'series'] } },
        required: ['title', 'year', 'kind'],
        additionalProperties: false,
      },
    },
  },
  required: ['intent', 'title', 'kind', 'seasons', 'quality', 'heading', 'ideas'],
  additionalProperties: false,
};

const SYSTEM = `People write to a bot that adds movies and TV shows to a home media server. Work out what one message asks for.

intent: "find" for one certain movie or show, "suggest" when they want ideas or a list, such as "five great mafia movies", "something like Breaking Bad" or "a funny movie for kids", "queue" for what is downloading, "requests" for what they asked for earlier, "help" for anything else, such as a greeting.
title: the one title they mean, as it is listed in English on TMDB, or the original title if there is no English one. If they describe it ("the one where he is stuck on Mars"), name it. Add the year only if they gave one or clearly mean a certain version. Empty if intent is not "find".
kind: "unknown" unless they say it or the title is only one of the two.
seasons: the season numbers they ask for. Empty for all seasons or if they name none.
quality: for example "4K" or "1080p", or empty if they name none.
ideas: only for "suggest", otherwise empty. Real, released titles that fit, best first, as many as they ask for but at most ${MAX_IDEAS}, or 5 if they give no number. title as it is listed in English on TMDB, without the year. year of the first release. Leave out any title they compare with, and any they have seen already.
heading: only for "suggest", otherwise empty. A heading of two to four words above the ideas, in the language of the message, such as "Rainy evening" or "Mafia movies".`;

export interface Idea { title: string; year: number; kind: Kind }
export type Understood = Meaning | { talk: Talk } | { ideas: Idea[]; quality: string | null; heading: string };

/** Optional. Understands sentences that the fixed rules don't. Only the message text is sent, never who wrote it. */
export class Ai {
  readonly #ask: Asker;
  readonly #name: string;
  readonly #log: (message: string) => void;
  readonly #used = new Map<number, { day: number; count: number }>();

  constructor(config: AiConfig, log: (message: string) => void) {
    this.#ask = asker(config);
    this.#name = `${vendor(config.vendor).title} (${config.model})`;
    this.#log = log;
  }

  /** Throws when something is wrong. */
  async ask(text: string, seen: string[] = []): Promise<Understood | null> {
    return read(await this.#ask(SYSTEM, text.slice(0, 500) + (seen.length ? `\n\n(Already seen: ${seen.join('; ')})` : ''), SCHEMA));
  }

  /** null when it can't help, so the fixed rules take over. */
  async understand(userId: number, text: string, seen: string[] = []): Promise<Understood | null> {
    const day = Math.floor(Date.now() / DAY);
    const used = this.#used.get(userId);
    const count = used?.day === day ? used.count : 0;
    if (count >= PER_PERSON) return null;
    this.#used.set(userId, { day, count: count + 1 });
    try {
      return await this.ask(text, seen);
    } catch (error) {
      this.#log(`The AI could not help, using the fixed rules. ${this.#name}: ${(error as Error).message}`);
      return null;
    }
  }
}

/** Never trusts the answer: some models only roughly follow the schema. */
function read(raw: any): Understood | null {
  const quality = String(raw.quality ?? '') || null;
  if (raw.intent === 'suggest') {
    const ideas = (Array.isArray(raw.ideas) ? raw.ideas : [])
      .map((i: any): Idea => ({ title: String(i?.title ?? '').trim().slice(0, 200), year: Number(i?.year) || 0, kind: i?.kind }))
      .filter((i: Idea) => i.title && (i.kind === 'movie' || i.kind === 'series'));
    return ideas.length ? { ideas: ideas.slice(0, MAX_IDEAS), quality, heading: String(raw.heading ?? '').trim().slice(0, 60) } : null;
  }
  if (raw.intent !== 'find') return INTENTS.includes(raw.intent) ? { talk: raw.intent as Talk } : null;
  const title = String(raw.title ?? '').trim().slice(0, 200);
  if (!title) return null;
  const seasons = Array.isArray(raw.seasons) ? raw.seasons.filter((n: unknown) => Number.isInteger(n) && (n as number) >= 0) : [];
  return { title, kind: raw.kind === 'movie' || raw.kind === 'series' ? raw.kind : null, seasons, quality };
}
