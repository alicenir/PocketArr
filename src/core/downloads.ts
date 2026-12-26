import type { Sabnzbd, SabnzbdQueue } from '../library/sabnzbd.ts';
import { percentDone } from '../library/arr.ts';
import type { Library, QueueItem } from '../library/types.ts';
import { atLeast, duration, fileSize, text, type Context } from './context.ts';
import type { Button, Reply } from './types.ts';

const SHOWN = 15;
/** Radarr and Sonarr look at SABnzbd only now and then, so they go on listing a deleted download for a while. */
const FORGET_AFTER = 5 * 60_000;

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
  return { ...q, parts, size, left, percent: percentDone(size, left), minutesLeft: Math.max(time, elsewhere) || undefined };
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

  async #load({ user }: Context, fresh = false): Promise<{ list: Download[] | null; sab: SabnzbdQueue | null; down: boolean }> {
    const mayChange = !!this.#sabnzbd && atLeast(user, 'mod');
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

  #name({ say }: Context, q: QueueItem): string {
    return `${q.title}${q.season === undefined ? '' : ` · ${q.season === 0 ? say('specials') : say('season', { n: q.season })}`}`;
  }

  #lines(ctx: Context, q: Download): string {
    const { say, lang } = ctx;
    const done = Math.floor(q.percent / 10);
    return [
      `${q.kind === 'movie' ? '🎬' : '📺'} ${this.#name(ctx, q)}`,
      `${'🟩'.repeat(done)}${'⬜'.repeat(10 - done)} ${q.percent}%`,
      q.size > 0 && `💾 ${q.left > 0 ? say('sizeLeft', { left: fileSize(q.left, lang), size: fileSize(q.size, lang) }) : fileSize(q.size, lang)}`,
      q.paused ? `⏸ ${say('paused')}` : q.minutesLeft && `⏱ ${say('timeLeft', { time: duration(q.minutesLeft, lang) })}`,
    ].filter(Boolean).join('\n');
  }

  #controls({ say }: Context, q: Download): Button[] {
    const id = q.active[0]!;
    return [
      q.paused ? { label: say('resume'), action: `dl:resume:${id}` } : { label: say('pause'), action: `dl:pause:${id}` },
      { label: say('deleteDownload'), action: `dl:del:${id}` },
    ];
  }

  /** `news` is said first, for example what was just deleted. */
  async show(ctx: Context, news?: string, fresh = false): Promise<Reply> {
    const { say } = ctx;
    const { list, sab, down } = await this.#load(ctx, fresh);
    if (!list) return text(say('queueNone'));
    const shown = list.slice(0, SHOWN);
    const active = shown.filter((q) => q.active.length);
    const lines = [
      news,
      sab?.paused && `⏸ ${say('allPaused')}`,
      down && `⚠️ ${say('sabnzbdDown')}`,
      ...(shown.length ? shown.map((q) => this.#lines(ctx, q)) : [say('queueEmpty')]),
    ].filter(Boolean);
    if (!shown.length && lines.length === 1) return text(lines[0] as string);
    return {
      view: {
        title: say('queueTitle'),
        text: lines.join('\n\n'),
        buttons: [
          ...(active.length === 1 ? [this.#controls(ctx, active[0]!)] : active.map((q) => [{ label: `${q.paused ? '⏸' : q.kind === 'movie' ? '🎬' : '📺'} ${this.#name(ctx, q)}`, action: `dl:open:${q.active[0]}` }])),
          ...(sab?.paused ? [[{ label: say('resumeAll'), action: 'dl:all' }]] : []),
          [{ label: say('refresh'), action: 'queue' }],
        ],
      },
    };
  }

  async action(ctx: Context, [verb, id]: string[]): Promise<Reply> {
    const { say } = ctx;
    if (!atLeast(ctx.user, 'mod')) return { notice: say('notAllowed') };
    if (!this.#sabnzbd) return this.show(ctx);
    if (verb === 'all') {
      await this.#sabnzbd.resumeAll();
      return this.show(ctx);
    }

    // Only what Radarr or Sonarr asked for. SABnzbd may have other downloads that are nobody's business here.
    const { list, down } = await this.#load(ctx);
    if (down) return { notice: say('sabnzbdDown') };
    const active = (list ?? []).filter((q) => q.active.length);
    const q = active.find((d) => d.active.includes(id ?? ''));
    if (!q) return this.show(ctx, say('downloadGone'));
    const title = this.#name(ctx, q);
    const card = (d: Download): Reply => ({ view: { title: say('queueTitle'), text: this.#lines(ctx, d), buttons: [this.#controls(ctx, d), [{ label: say('back'), action: 'queue' }]] } });
    switch (verb) {
      case 'pause':
      case 'resume':
        await this.#sabnzbd[verb](q.active);
        return active.length === 1 ? this.show(ctx) : card({ ...q, paused: verb === 'pause' });
      case 'del':
        return {
          view: {
            text: say('deleteDownloadSure', { title }),
            buttons: [[{ label: say('removeYes'), action: `dl:dely:${id}`, tone: 'danger' }, { label: say('back'), action: 'queue' }]],
          },
        };
      case 'dely':
        await this.#sabnzbd.delete(q.active);
        for (const one of q.active) this.#deleted.set(one, Date.now());
        return this.show(ctx, `🗑 ${say('downloadDeleted', { title })}`);
    }
    return card(q);
  }
}
