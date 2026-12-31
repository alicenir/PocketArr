import type { Idea } from './ai.ts';
import type { Kind, Library, MediaItem, Quality } from '../library/types.ts';
import { atLeast, duration, isRtl, longDate, onPoster, plain, rows, text, type Context } from './context.ts';
import type { Qualities } from './quality.ts';
import type { Requests } from './requests.ts';
import type { Store } from './store.ts';
import type { Button, Reply, Session, View } from './types.ts';
import { sameTitle } from './understand.ts';

const MAX_RESULTS = 20;
const SEASONS_PER_PAGE = 12;
const RESULTS_PER_PAGE = 8;
/** Ideas fit on one page, together with the picture of their posters. */
const pageSize = (session: Session) => (session.list ? IDEAS_PER_PAGE : RESULTS_PER_PAGE);

export interface Wish {
  item: MediaItem;
  quality: Quality;
  seasons: number[] | null;
}

export interface SearchHints {
  quality?: string | null;
  seasons?: number[];
}

export const titleOf = (item: Pick<MediaItem, 'title' | 'year'>): string =>
  item.year && !item.title.includes(String(item.year)) ? `${item.title} (${item.year})` : item.title;

const headingOf = (item: MediaItem): string => `${item.kind === 'movie' ? '🎬' : '📺'} ${titleOf(item)}`;

/** They wrote this title, with or without its year. */
export const isExactly = (item: MediaItem, words: string): boolean => sameTitle(item.title, words) || sameTitle(`${item.title} ${item.year}`, words);

const EXTRAS_WAIT = 4000;
/** More rows would make a picture that Telegram shows very small. */
const IDEAS_PER_PAGE = 5;

/** Waits for all of it, but not for long. Whatever fails or is late is done without. */
async function soon(work: Promise<unknown>[]): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((done) => { timer = setTimeout(done, EXTRAS_WAIT); });
  await Promise.race([Promise.allSettled(work), late]);
  clearTimeout(timer);
}

/** A list to pick from, and a card with a poster to choose quality and seasons and add. */

export class Cards {
  readonly #store: Store;
  readonly #library: Library;
  readonly #qualities: Qualities;
  readonly #requests: Requests;

  constructor(store: Store, library: Library, qualities: Qualities, requests: Requests) {
    this.#store = store;
    this.#library = library;
    this.#qualities = qualities;
    this.#requests = requests;
  }

  async search(ctx: Context, kind: Kind | null, title: string): Promise<Reply> {
    if (!title) return text(ctx.say('whatTitle', { example: kind === 'series' ? '/series Severance' : '/movie Dune' }));
    return this.show(ctx, title, await this.find(ctx, kind, title));
  }

  async find({ lang }: Context, kind: Kind | null, title: string): Promise<MediaItem[]> {
    const kinds = kind ? [kind] : this.#library.kinds();
    const lists = await Promise.all(kinds.map((k) => this.#library.search(k, title, lang)));
    // With both kinds, take turns: best movie, best show, second movie...
    return Array.from({ length: MAX_RESULTS }, (_, i) => lists.map((list) => list[i])).flat().filter((x) => x !== undefined).slice(0, MAX_RESULTS);
  }

  /** Opens the title they clearly meant, or lets them pick from a list. */
  async show(ctx: Context, title: string, items: MediaItem[], hints: SearchHints = {}): Promise<Reply> {
    const { say, from } = ctx;
    if (!items.length) return text(say('nothingFound', { title }));
    const session: Session = {
      items, index: 0, menu: 'list', quality: null, seasons: null, page: 0, adding: false,
      query: title, named: hints.quality ?? null, wantSeasons: hints.seasons ?? [],
    };
    const exact = items.length === 1 ? 0 : items.findIndex((item) => isExactly(item, title));
    if (exact >= 0) await this.#open(ctx, session, exact);
    const id = this.#store.addSession(from.platform, from.personId, session);
    return { view: exact >= 0 ? await this.#card(ctx, id, session) : this.#listView(ctx, id, session) };
  }

  /** Looks up every idea, so that only titles that can really be added are shown. null when there are none. */
  async suggest(ctx: Context, ideas: Idea[], named: string | null, wish?: NonNullable<Session['wish']>): Promise<Reply | null> {
    const kinds = this.#library.kinds();
    const looked = await Promise.allSettled(ideas.filter((i) => kinds.includes(i.kind)).map(async (idea) => {
      const list = await this.#library.search(idea.kind, idea.title, ctx.lang);
      // Titles may come back translated, so the year decides then.
      return list.find((x) => sameTitle(x.title, idea.title) && (!idea.year || Math.abs((x.year ?? 0) - idea.year) <= 1)) ?? list.find((x) => idea.year && x.year === idea.year);
    }));
    const found = new Map<string, MediaItem>();
    const seen = new Set(wish?.seen);
    for (const one of looked) if (one.status === 'fulfilled' && one.value && !seen.has(titleOf(one.value))) found.set(`${one.value.kind}:${one.value.key}`, one.value);
    if (!found.size) {
      const failed = looked.find((one) => one.status === 'rejected');
      if (failed) throw failed.reason;
      return null;
    }
    const items = await this.#fill(ctx, [...found.values()]);
    const session: Session = { items, index: 0, menu: 'list', quality: null, seasons: null, page: 0, adding: false, list: true, named, ...(wish ? { wish: { ...wish, seen: [...wish.seen, ...[...found.values()].map(titleOf)].slice(-50) } } : {}) };
    return { view: this.#listView(ctx, this.#store.addSession(ctx.from.platform, ctx.from.personId, session), session) };
  }

  /** Nice to have, so nobody waits long for them. */
  async #addLogos(items: MediaItem[]): Promise<void> {
    await soon(items.filter((item) => !item.logo).map(async (item) => { item.logo = await this.#library.logo?.(item); }));
  }

  /** What a search leaves out, such as the trailer and the length. A list is worth more with them, but not worth a long wait. */
  async #fill({ lang }: Context, items: MediaItem[]): Promise<MediaItem[]> {
    const fuller: (MediaItem | null)[] = items.map(() => null);
    await Promise.all([
      this.#addLogos(items),
      soon(items.map(async (item, i) => { if (!item.complete) fuller[i] = await this.#library.get(item.kind, item.key, lang); })),
    ]);
    return items.map((item, i) => (fuller[i] ? { ...fuller[i], logo: fuller[i].logo ?? item.logo } : item));
  }

  /** Their own search, if it is still there. */
  own({ from }: Context, id: string): Session | null {
    const found = this.#store.session(id);
    return found && found.platform === from.platform && found.person_id === from.personId ? found.session : null;
  }

  #listView({ say, lang }: Context, id: string, session: Session, page = 0): View {
    const size = pageSize(session);
    const pages = Math.ceil(session.items.length / size);
    const at = Math.min(Math.max(page, 0), pages - 1);
    const first = at * size;
    const shown = session.items.slice(first, first + size);
    Object.assign(session, { menu: 'list', adding: false });
    const turn: Button[] = [];
    if (at > 0) turn.push({ label: say('previous'), action: `s:${id}:list:${at - 1}` });
    if (at < pages - 1) turn.push({ label: say('next'), action: `s:${id}:list:${at + 1}` });
    const leave: Button[] = [...(session.wish ? [{ label: say('moreIdeas'), action: `s:${id}:more` }] : []), { label: say('cancel'), action: `s:${id}:x` }];
    const go = (i: number) => `s:${id}:go:${first + i}`;
    const facts = (item: MediaItem) => [item.year, item.kind === 'series' && say('series'), item.genres?.slice(0, 2).join(', '), item.runtime && duration(item.runtime, lang, 'narrow')].filter(Boolean).join(' · ');
    const state = (item: MediaItem) => (item.available ? { text: plain(say('inLibraryReady')), tone: 'ready' as const } : item.inLibrary ? { text: plain(say('statusApproved')), tone: 'waiting' as const } : undefined);
    // Two films of the same name are told apart by their year.
    const name = (item: MediaItem) => (shown.some((other) => other !== item && other.title === item.title) ? titleOf(item) : item.title);
    return {
      ...(session.list ? {
        art: {
          kind: 'ideas' as const,
          rtl: isRtl(lang),
          heading: session.wish?.heading ?? '',
          items: shown.map((item) => ({ title: item.title, facts: facts(item), rating: item.rating ? item.rating.toFixed(1) : '', story: item.overview, state: state(item), poster: item.poster })),
          instead: {
            buttons: [
              // Each title with its trailer beside it.
              ...shown.map((item, i) => [{ label: name(item), action: go(i) }, ...(item.trailer ? [{ label: plain(say('trailer')), url: item.trailer }] : [])]),
              ...(turn.length ? [turn] : []),
              leave.map((b) => ({ ...b, label: plain(b.label) })),
            ],
          },
        },
      } : {}),
      text: session.list ? say('ideas') : say('pickOne', { title: session.query ?? '' }),
      // Coming back from a card to search results only changes the words, so nothing jumps.
      ...(session.list ? { posters: shown.map((item) => item.poster) } : session.opened ? { photo: session.items[session.index]!.poster, samePhoto: true } : {}),
      buttons: [
        ...shown.map((item, i) => [{ ...(session.list ? { number: i + 1 } : {}), label: `${item.available ? '✅' : item.inLibrary ? '⏳' : item.kind === 'movie' ? '🎬' : '📺'} ${titleOf(item)}`, action: go(i) }]),
        ...(turn.length ? [turn] : []),
        leave,
      ],
    };
  }

  /** Goes to a result and fills in what the search left out. */
  async #open({ lang, user, from }: Context, session: Session, index: number): Promise<void> {
    const item = session.items[index]!;
    const [full] = await Promise.all([
      item.complete ? item : this.#library.get(item.kind, item.key, lang),
      // Only Telegram gets the picture with the logo.
      from.platform === 'telegram' ? this.#addLogos([item]) : undefined,
    ]);
    session.items[index] = { ...(full ?? { ...item, complete: true }), logo: full?.logo ?? item.logo };
    const opened = session.items[index]!;
    Object.assign(session, { index, menu: 'card', quality: null, seasons: opened.kind === 'series' && opened.inLibrary ? [] : null, page: 0, adding: false, opened: true });
    const known = opened.kind === 'series' ? (session.wantSeasons ?? []).filter((n) => opened.seasons.some((s) => s.number === n && !s.wanted)) : [];
    if (known.length) session.seasons = known;
    if (session.named) session.quality = matchQuality(await this.#qualities.allowed(user, opened.kind), session.named);
  }

  async action(ctx: Context, [id = '', verb = '', arg = '']: string[]): Promise<Reply> {
    const { say, from, user } = ctx;
    const found = this.#store.session(id);
    if (!found) return { notice: say('expired') };
    if (found.platform !== from.platform || found.person_id !== from.personId) return { notice: say('notYours') };
    const { session } = found;
    const item = session.items[session.index]!;
    const show = async (view: View | Promise<View>): Promise<Reply> => {
      const ready = await view;
      this.#store.saveSession(id, session);
      return { view: ready };
    };
    const card = async (samePhoto = true): Promise<Reply> => {
      session.menu = 'card';
      session.adding = false;
      return show({ ...(await this.#card(ctx, id, session)), samePhoto });
    };

    switch (verb) {
      case 'go': {
        const index = Number(arg);
        if (!session.items[index]) return card();
        await this.#open(ctx, session, index);
        return card(false);
      }
      case 'card': return card();
      case 'list': return show(this.#listView(ctx, id, session, arg ? Number(arg) || 0 : Math.floor(session.index / pageSize(session))));
      case 'x':
        this.#store.dropSession(id);
        return text(say('cancelled'));

      case 'ql': return show(this.#qualityMenu(ctx, id, session));
      case 'q': {
        const allowed = await this.#qualities.allowed(user, item.kind);
        const quality = allowed.find((q) => q.id === Number(arg));
        if (!quality) return show(this.#qualityMenu(ctx, id, session));
        session.quality = quality;
        if (this.#qualities.preferred(user, item.kind, allowed)?.id === quality.id) return session.adding ? this.#add(ctx, id, session) : card();
        session.menu = 'keep';
        return show({
          title: headingOf(item),
          text: say('keepQuality', { quality: quality.name }),
          photo: item.poster,
          samePhoto: true,
          buttons: [[{ label: say('keepOnce'), action: `s:${id}:keep:0` }, { label: say('keepAlways'), action: `s:${id}:keep:1` }]],
        });
      }
      case 'keep':
        if (session.menu !== 'keep' || !session.quality) return card();
        if (arg === '1') this.#qualities.save(user, item.kind, session.quality);
        return session.adding ? this.#add(ctx, id, session) : card();

      case 'se':
        session.page = Number(arg) || 0;
        return show(this.#seasonMenu(ctx, id, session));
      case 't': {
        const picked = new Set(session.seasons ?? []);
        const n = Number(arg);
        if (!item.seasons.some((s) => s.number === n && !s.wanted)) return show(this.#seasonMenu(ctx, id, session));
        if (!picked.delete(n)) picked.add(n);
        session.seasons = picked.size || item.inLibrary ? [...picked].sort((a, b) => a - b) : null;
        return show(this.#seasonMenu(ctx, id, session));
      }
      case 'all':
        session.seasons = item.inLibrary ? item.seasons.filter((s) => !s.wanted && s.number > 0).map((s) => s.number) : null;
        return card();

      case 'add': return this.#add(ctx, id, session);
      case 'w': return item.inLibrary && !item.available ? this.#requests.watch(ctx, item) : card();

      case 'rm':
        if (!atLeast(user, 'mod')) return { notice: say('notAllowed') };
        session.menu = 'remove';
        return show({
          title: headingOf(item),
          text: say('removeSure', { title: titleOf(item) }),
          photo: item.poster,
          samePhoto: true,
          buttons: [[{ label: say('removeYes'), action: `s:${id}:rmy`, tone: 'danger' }, { label: say('back'), action: `s:${id}:card` }]],
        });
      case 'rmy':
        if (!atLeast(user, 'mod')) return { notice: say('notAllowed') };
        if (session.menu !== 'remove') return card();
        await this.#library.remove(item.kind, item.key);
        this.#requests.forget(item.kind, item.key);
        this.#store.dropSession(id);
        return text(say('removed', { title: titleOf(item) }));
    }
    return card();
  }

  async #add(ctx: Context, id: string, session: Session): Promise<Reply> {
    const item = session.items[session.index]!;
    const allowed = await this.#qualities.allowed(ctx.user, item.kind);
    if (!allowed.length) return { notice: ctx.say('noQualities') };
    if (item.inLibrary && (item.kind === 'movie' || !session.seasons?.length)) {
      return { view: { ...(await this.#card(ctx, id, session)), samePhoto: true } };
    }
    // A title that is already there keeps the quality it has.
    const quality = allowed.find((q) => q.id === session.quality?.id) ?? this.#qualities.preferred(ctx.user, item.kind, allowed) ?? (item.inLibrary ? allowed[0]! : null);
    if (!quality) {
      session.adding = true;
      const view = await this.#qualityMenu(ctx, id, session);
      this.#store.saveSession(id, session);
      return { view };
    }
    const reply = await this.#requests.submit(ctx, { item, quality, seasons: item.kind === 'series' ? session.seasons : null });
    if (!reply.view) return reply;
    if (!session.list) {
      this.#store.dropSession(id);
      return onPoster(reply, item.poster);
    }
    // The list shows what has been added. It isn't worth an error if that can't be looked up.
    session.items[session.index] = (await this.#library.get(item.kind, item.key, ctx.lang).catch(() => null)) ?? item;
    session.menu = 'card';
    session.adding = false;
    this.#store.saveSession(id, session);
    return onPoster({ view: { ...reply.view, buttons: [[{ label: ctx.say('backToList'), action: `s:${id}:list` }]] } }, item.poster);
  }

  async #qualityMenu({ user, say }: Context, id: string, session: Session): Promise<View> {
    session.menu = 'quality';
    const item = session.items[session.index]!;
    const allowed = await this.#qualities.allowed(user, item.kind);
    const current = session.quality ?? this.#qualities.preferred(user, item.kind, allowed);
    return {
      title: headingOf(item),
      text: say('pickQuality'),
      photo: item.poster,
      samePhoto: true,
      buttons: [
        ...rows(allowed.map((q) => ({ label: `${q.id === current?.id ? '● ' : ''}${q.name}`, action: `s:${id}:q:${q.id}` })), 2),
        [{ label: say('back'), action: `s:${id}:card` }],
      ],
    };
  }

  #seasonMenu({ say }: Context, id: string, session: Session): View {
    session.menu = 'seasons';
    const item = session.items[session.index]!;
    const pages = Math.ceil(item.seasons.length / SEASONS_PER_PAGE);
    const page = Math.min(Math.max(session.page, 0), pages - 1);
    const shown = item.seasons.slice(page * SEASONS_PER_PAGE, (page + 1) * SEASONS_PER_PAGE);
    const picked = session.seasons ?? [];
    const turn: Button[] = [];
    if (page > 0) turn.push({ label: say('previous'), action: `s:${id}:se:${page - 1}` });
    if (page < pages - 1) turn.push({ label: say('next'), action: `s:${id}:se:${page + 1}` });
    return {
      title: headingOf(item),
      text: say('chooseSeasons', { seasons: this.#seasonNames(say, session) }),
      photo: item.poster,
      samePhoto: true,
      buttons: [
        ...rows(shown.map((s) => ({
          label: `${s.available ? '✅ ' : s.wanted ? '⏳ ' : picked.includes(s.number) ? '☑ ' : '☐ '}${s.number === 0 ? say('specials') : say('season', { n: s.number })}`,
          action: `s:${id}:t:${s.number}`,
        })), 3),
        ...(turn.length ? [turn] : []),
        [{ label: say('allSeasons'), action: `s:${id}:all` }, { label: say('done'), action: `s:${id}:card` }],
      ],
    };
  }

  #seasonNames(say: Context['say'], session: Session): string {
    if (!session.seasons) return say('allSeasons');
    return session.seasons.map((n) => (n === 0 ? say('specials') : n)).join(', ') || say('noneYet');
  }

  async #card({ user, say, lang }: Context, id: string, session: Session): Promise<View> {
    const item = session.items[session.index]!;
    const others = session.items.length - 1;
    const facts = [
      item.rating && `⭐ ${item.rating.toFixed(1)}/10`,
      item.runtime && `⏳ ${duration(item.runtime, lang, 'narrow')}`,
      item.genres?.length && `🎭 ${item.genres.slice(0, 3).join(', ')}`,
    ].filter(Boolean).join(' | ');
    const state = item.available ? say('inLibraryReady') : item.inLibrary ? say('inLibraryWaiting') : '';
    const released = item.released && longDate(item.released, lang);
    const about = [
      released && `📅 ${say('releaseDate', { date: released })}`,
      item.makers?.length && `👥 ${say(item.kind === 'movie' ? 'director' : 'creator', { names: item.makers.join(', ') })}`,
      item.cast?.length && `🎭 ${say('cast', { names: item.cast.join(', ') })}`,
    ].filter((line) => !!line) as string[];
    const act = (label: string, action: string): Button => ({ label, action: `s:${id}:${action}` });

    const page = item.imdbId ? `https://www.imdb.com/title/${encodeURIComponent(item.imdbId)}/`
      : item.tmdbId ? `https://www.themoviedb.org/${item.kind === 'movie' ? 'movie' : 'tv'}/${item.tmdbId}` : '';
    const main: Button[] = [];
    const choices: Button[] = [];
    const narrow: Button[] = [];
    /** `other` is what is different about it in the compact layout. */
    const choice = (button: Button, other: Partial<Button> = {}) => { choices.push(button); narrow.push({ ...button, ...other }); };
    const canPickSeasons = item.kind === 'series' && item.seasons.some((s) => !s.wanted);
    if (!item.inLibrary) {
      const allowed = await this.#qualities.allowed(user, item.kind);
      const quality = session.quality ?? this.#qualities.preferred(user, item.kind, allowed);
      main.push(act(say(item.kind === 'movie' ? 'addMovie' : 'addSeries'), 'add'));
      if (quality && allowed.length > 1) choice(act(`🎞 ${quality.name}`, 'ql'), { label: say('qualityIs', { quality: quality.name }) });
    } else {
      if (canPickSeasons && session.seasons?.length) main.push(act(say('addSeasons', { seasons: this.#seasonNames(say, session) }), 'add'));
      const tellMe = act(say('tellMe'), 'w');
      if (!item.available) { if (main.length) choice(tellMe); else main.push(tellMe); }
    }
    if (canPickSeasons) choice(act(say('chooseSeasons', { seasons: this.#seasonNames(say, session) }), 'se:0'));
    if (item.inLibrary && atLeast(user, 'mod')) choice(act(say('remove'), 'rm'), { tone: 'danger' });
    const leave = [act(say('cancel'), 'x')];
    // From one idea straight to the next, without the list in between.
    const turn: Button[] = [];
    if (session.list && session.index > 0) turn.push(act(say('previous'), `go:${session.index - 1}`));
    if (session.list && session.index < session.items.length - 1) turn.push(act(say('next'), `go:${session.index + 1}`));
    if (session.list) leave.unshift(act(say('backToList'), 'list'));
    else if (others) leave.unshift(act(say('moreResults', { n: others }), 'list'));

    const more: Button[] = page ? [{ label: say('moreInfo'), url: page }] : [];
    // What opens a page goes after what the bot does.
    const links: Button[] = item.trailer ? [{ label: say('trailer'), url: item.trailer }] : [];
    const compact = [
      [...main.map((b, i) => (i ? b : { ...b, tone: 'main' as const })), ...links, ...more],
      turn.map((b) => ({ ...b, label: b.label.replace(/^[◀▶]\s*|\s*[◀▶]$/g, '') })),
      [...narrow, ...leave],
    ].filter((row) => row.length).map((row) => row.map((b): Button => ({ ...b, label: plain(b.label) })));
    return {
      compact,
      ...(item.available ? { state: 'ready' as const } : item.inLibrary ? { state: 'waiting' as const } : {}),
      art: {
        kind: 'title',
        rtl: isRtl(lang),
        title: item.title,
        poster: item.poster,
        banner: item.banner,
        logo: item.logo,
        facts: [item.year, item.kind === 'series' && say('series'), item.genres?.slice(0, 2).join(', ')].filter(Boolean).join(' · '),
        rating: item.rating ? item.rating.toFixed(1) : '',
        length: item.runtime ? duration(item.runtime, lang) : '',
        about: about.map(plain),
        instead: { title: '', text: state, about: '' },
      },
      title: headingOf(item),
      text: [facts, state].filter(Boolean).join('\n'),
      details: item.overview,
      about: about.join('\n'),
      photo: item.poster,
      buttons: [links, [...main, ...more], ...rows(choices, 2), turn, leave].filter((row) => row.length),
    };
  }
}

/** Finds the quality someone named, such as "4k" or "1080p". */
export function matchQuality(qualities: Quality[], wanted: string): Quality | null {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const want = plain(wanted);
  if (!want) return null;
  const same = /^(4k|uhd|ultrahd|2160p?)$/.test(want) ? ['4k', 'uhd', 'ultrahd', '2160'] : /^(1080p?|fullhd|fhd)$/.test(want) ? ['1080', 'fullhd'] : /^720p?$/.test(want) ? ['720'] : [want];
  return qualities.find((q) => plain(q.name) === want) ?? qualities.find((q) => same.some((s) => plain(q.name).includes(s))) ?? null;
}
