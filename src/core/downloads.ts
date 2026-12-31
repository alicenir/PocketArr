import type { Sabnzbd, SabnzbdQueue } from '../library/sabnzbd.ts';
import { percentDone } from '../library/arr.ts';
import type { Library, QueueItem } from '../library/types.ts';
import { atLeast, downloadSpeed, duration, fileSize, isRtl, plain, text, type Context } from './context.ts';
import type { Art, Button, Reply, View } from './types.ts';

const SHOWN = 15;
/** More would make the picture too small to read. The rest is written below it. */
const DRAWN = 6;
/** Radarr and Sonarr look at SABnzbd only now and then, so they go on listing a deleted download for a while. */
const FORGET_AFTER = 5 * 60_000;

type Words = Pick<Context, 'say' | 'lang'>;

/** A download, with what SABnzbd can still change about it. */
interface Download extends QueueItem { active: string[]; paused: boolean }

/** Radarr and Sonarr repeat what SABnzbd said a while ago, so what SABnzbd says itself comes first. */
function live(q: QueueItem, sab: SabnzbdQueue): QueueItem {
  const now = q.parts.map((p) => (p.id === undefined ? undefined : sab.downloads.get(p.id)));
  if (!now.some((d) => d?.size)) return q;
  const parts = q.parts.map((p, i) => (now[i]?.size ? { ...p, size: now[i].size, left: now[i].left } : p));
  const size = parts.reduce((sum, p) => sum + p.size, 0);
  const left = parts.reduce((sum, p) => sum + p.left, 0);
  // SABnzbd counts what comes before a download too, so the last one tells when all are done.
  const time = Math.max(...now.map((d) => d?.minutesLeft ?? 0));
  const elsewhere = now.some((d) => !d) ? q.minutesLeft ?? 0 : 0;
  return { ...q, parts, size, left, percent: percentDone(size, left), minutesLeft: Math.max(time, elsewhere) || undefined, speed: now.reduce((sum, d) => sum + (d?.speed ?? 0), 0) };
}

/** What is downloading, with buttons for admins and moderators when SABnzbd is connected. */
export class Downloads {
  readonly #library: Library;
  readonly #sabnzbd: Sabnzbd | undefined;
  readonly #log: (message: string) => void;
  readonly #deleted = new Map<string, number>();

  constructor(library: Library, sabnzbd: Sabnzbd | undefined, log: (message: string) => void) {
    this.#library = library;
    this.#sabnzbd = sabnzbd;
    this.#log = log;
  }

  async #load(mayAsk: boolean, fresh = false): Promise<{ list: Download[] | null; sab: SabnzbdQueue | null; down: boolean }> {
    const mayChange = !!this.#sabnzbd && mayAsk;
    const [queue, sab] = await Promise.all([
      this.#library.queue(fresh),
      this.#sabnzbd?.queue().catch((error: Error) => { this.#log(error.message); return null; }) ?? null,
    ]);
    for (const [id, time] of this.#deleted) if (time < Date.now() - FORGET_AFTER) this.#deleted.delete(id);
    const list = queue?.filter((q) => !q.ids.length || !q.ids.every((id) => this.#deleted.has(id))).map((q) => {
      const active = mayChange ? q.ids.filter((id) => sab?.downloads.has(id)) : [];
      return { ...(sab ? live(q, sab) : q), active, paused: active.length > 0 && active.every((id) => sab!.downloads.get(id)!.paused) };
    });
    return { list: list ?? null, sab: mayChange ? sab : null, down: mayChange && !sab };
  }

  /** For the bot itself, not for one person. */
  async all(fresh: boolean): Promise<Download[] | null> { return (await this.#load(true, fresh)).list; }

  /** The message that a download started. It is changed as the download goes on. */
  started(ctx: Words, list: Download[], mayChange: boolean): View {
    const heading = ctx.say('downloadStarted');
    const buttons: Button[][] = mayChange && list.some((q) => q.active.length) ? [[{ label: ctx.say('changeDownload'), action: 'dl:new' }]] : [];
    return {
      art: this.#art(ctx, list.slice(0, DRAWN), { title: '', text: '' }, heading),
      title: heading,
      text: list.slice(0, DRAWN).map((q) => this.#lines(ctx, q)).join('\n\n'),
      buttons,
    };
  }

  #name({ say }: Words, q: QueueItem): string {
    return `${q.title}${q.season === undefined ? '' : ` · ${q.season === 0 ? say('specials') : say('season', { n: q.season })}`}`;
  }

  #lines(ctx: Words, q: Download): string {
    const { say } = ctx;
    const done = Math.floor(q.percent / 10);
    return [
      `${q.kind === 'movie' ? '🎬' : '📺'} ${this.#name(ctx, q)}`,
      `${'🟩'.repeat(done)}${'⬜'.repeat(10 - done)} ${q.percent}%`,
      q.size > 0 && `💾 ${this.#size(ctx, q)}`,
      q.trouble ? `⚠️ ${this.#trouble(ctx, q)}` : q.paused ? `⏸ ${say('paused')}` : this.#pace(ctx, q) && `⏱ ${this.#pace(ctx, q)}`,
    ].filter(Boolean).join('\n');
  }

  #art(ctx: Words, list: Download[], instead: Art['instead'], heading = ctx.say('queueTitle')): Art {
    const { say, lang } = ctx;
    return {
      kind: 'queue',
      rtl: isRtl(lang),
      heading,
      items: list.map((q) => ({
        title: this.#name(ctx, q),
        poster: q.poster,
        percent: q.percent,
        paused: q.paused,
        notes: [this.#size(ctx, q), this.#trouble(ctx, q) || (q.paused ? say('paused') : this.#pace(ctx, q))].filter((note) => !!note),
      })),
      instead,
    };
  }

  #size({ say, lang }: Words, q: QueueItem): string {
    if (!q.size) return '';
    return q.left > 0 ? say('sizeLeft', { left: fileSize(q.left, lang), size: fileSize(q.size, lang) }) : fileSize(q.size, lang);
  }

  #trouble({ say }: Words, q: QueueItem): string {
    return q.trouble ? say(q.trouble.kind === 'failed' ? 'downloadFailed' : 'downloadStuck') : '';
  }

  /** How long it still takes, and how fast it goes. */
  #pace({ say, lang }: Words, q: QueueItem): string {
    return [q.minutesLeft && say('timeLeft', { time: duration(q.minutesLeft, lang) }), q.speed && downloadSpeed(q.speed, lang)].filter(Boolean).join(' · ');
  }

  #controls({ say }: Context, q: Download): Button[] {
    const id = q.active[0]!;
    return [
      q.paused ? { label: say('resume'), action: `dl:resume:${id}` } : { label: say('pause'), action: `dl:pause:${id}` },
      { label: say('deleteDownload'), action: `dl:del:${id}` },
    ];
  }

  #open(ctx: Context, q: Download): Button[] {
    return [{ label: `${q.paused ? '⏸' : q.kind === 'movie' ? '🎬' : '📺'} ${this.#name(ctx, q)}`, action: `dl:open:${q.active[0]}` }];
  }

  /** `news` is said first, for example what was just deleted. */
  async show(ctx: Context, news?: string, fresh = false): Promise<Reply> {
    const { say } = ctx;
    const { list, sab, down } = await this.#load(atLeast(ctx.user, 'mod'), fresh);
    if (!list) return text(say('queueNone'));
    const shown = list.slice(0, SHOWN);
    const active = shown.filter((q) => q.active.length);
    const notes = [news, sab?.paused && `⏸ ${say('allPaused')}`, down && `⚠️ ${say('sabnzbdDown')}`];
    const lines = [
      ...notes,
      ...(shown.length ? shown.map((q) => this.#lines(ctx, q)) : [say('queueEmpty')]),
    ].filter(Boolean);
    if (!shown.length && lines.length === 1) return text(lines[0] as string);
    const all: Button[][] = sab?.paused ? [[{ label: say('resumeAll'), action: 'dl:all' }]] : [];
    const refresh: Button = { label: say('refresh'), action: 'queue' };
    const instead = {
      title: '',
      text: [...notes, ...shown.slice(DRAWN).map((q) => this.#lines(ctx, q))].filter(Boolean).join('\n\n'),
      buttons: [
        [{ ...refresh, label: plain(refresh.label), tone: 'main' as const }],
        ...(active.length === 1 ? [this.#controls(ctx, active[0]!).map((b) => ({ ...b, label: plain(b.label) }))] : active.length ? [[{ label: say('changeDownload'), action: 'dl:pick' }]] : []),
        ...all,
      ],
    };
    return {
      view: {
        ...(shown.length ? { art: this.#art(ctx, shown.slice(0, DRAWN), instead) } : {}),
        title: say('queueTitle'),
        text: lines.join('\n\n'),
        buttons: [
          ...(active.length === 1 ? [this.#controls(ctx, active[0]!)] : active.map((q) => this.#open(ctx, q))),
          ...all,
          [refresh],
        ],
      },
    };
  }

  async action(ctx: Context, [verb, id]: string[]): Promise<Reply> {
    const { say } = ctx;
    if (!atLeast(ctx.user, 'mod')) return { notice: say('notAllowed') };
    if (!this.#sabnzbd) return this.show(ctx);
    if (verb === 'new') return { ...(await this.show(ctx)), fresh: true };
    if (verb === 'all') {
      await this.#sabnzbd.resumeAll();
      return this.show(ctx);
    }

    // Only what Radarr or Sonarr asked for. SABnzbd may have other downloads that are nobody's business here.
    const { list, down } = await this.#load(true);
    if (down) return { notice: say('sabnzbdDown') };
    const active = (list ?? []).filter((q) => q.active.length);
    if (verb === 'pick' && active.length) return { view: { text: say('changeDownload'), samePhoto: true, buttons: [...active.map((d) => this.#open(ctx, d)), [{ label: say('back'), action: 'queue' }]] } };
    const q = active.find((d) => d.active.includes(id ?? ''));
    if (!q) return this.show(ctx, say('downloadGone'));
    const title = this.#name(ctx, q);
    const card = (d: Download): Reply => {
      const buttons = [this.#controls(ctx, d), [{ label: say('back'), action: 'queue' }]];
      const instead = { title: '', text: '', buttons: buttons.map((row) => row.map((b) => ({ ...b, label: plain(b.label) }))) };
      return { view: { art: this.#art(ctx, [d], instead), title: say('queueTitle'), text: this.#lines(ctx, d), buttons } };
    };
    switch (verb) {
      case 'pause':
      case 'resume':
        await this.#sabnzbd[verb](q.active);
        return active.length === 1 ? this.show(ctx) : card({ ...q, paused: verb === 'pause' });
      case 'del':
        return {
          view: {
            text: say('deleteDownloadSure', { title }),
            samePhoto: true,
            buttons: [[{ label: say('removeYes'), action: `dl:dely:${id}`, tone: 'danger' }, { label: say('back'), action: 'queue' }]],
          },
        };
      case 'dely':
        await this.#library.cancel?.(q.kind, q.active);
        await this.#sabnzbd.delete(q.active);
        for (const one of q.active) this.#deleted.set(one, Date.now());
        return this.show(ctx, `🗑 ${say('downloadDeleted', { title })}`);
    }
    return card(q);
  }
}
