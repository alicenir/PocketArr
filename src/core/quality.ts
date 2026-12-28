import type { Kind, Library, Quality } from '../library/types.ts';
import { atLeast, capital, rows, text, type Context } from './context.ts';
import type { Store } from './store.ts';
import type { Reply, User, View } from './types.ts';

const isKind = (value: string | undefined): value is Kind => value === 'movie' || value === 'series';

/** Which qualities exist, which each person may pick, and their defaults. */
export class Qualities {
  readonly #store: Store;
  readonly #library: Library;

  constructor(store: Store, library: Library) {
    this.#store = store;
    this.#library = library;
  }

  /** Another server has other qualities under the same numbers. */
  #blockedName(kind: Kind): string { return ['blocked', kind, this.#library.source?.(kind)].filter(Boolean).join('_'); }
  #blocked(kind: Kind): number[] { return this.#store.setting<number[]>(this.#blockedName(kind), []); }

  async allowed(user: User, kind: Kind): Promise<Quality[]> {
    const all = await this.#library.qualities(kind);
    if (atLeast(user, 'admin')) return all;
    const blocked = this.#blocked(kind);
    return all.filter((q) => !blocked.includes(q.id));
  }

  /** The saved default, as long as it still exists and is still allowed. The only quality counts as the default. */
  preferred(user: User, kind: Kind, allowed: Quality[]): Quality | null {
    if (allowed.length === 1) return allowed[0]!;
    const saved = this.#store.quality(user.id, kind);
    return allowed.find((q) => q.id === saved?.id && q.name === saved.name) ?? null;
  }

  save(user: User, kind: Kind, quality: Quality | null): void { this.#store.setQuality(user.id, kind, quality); }

  // "quality": a person's own defaults

  async overview({ user, say }: Context): Promise<Reply> {
    const kinds = this.#library.kinds();
    const names: Record<string, string> = {};
    for (const kind of kinds) names[kind] = this.preferred(user, kind, await this.allowed(user, kind))?.name ?? say('askEachTime');
    return {
      view: {
        text: kinds.length === 2 ? say('yourQuality', names) : say('yourQualityOne', { quality: names[kinds[0]!] ?? '' }),
        buttons: [kinds.map((kind) => ({ label: capital(say(kind === 'movie' ? 'movies' : 'shows')), action: `dq:${kind}` }))],
      },
    };
  }

  async #pick({ user, say }: Context, kind: Kind): Promise<View> {
    const allowed = await this.allowed(user, kind);
    const current = this.preferred(user, kind, allowed);
    const buttons = allowed.map((q) => ({ label: `${q.id === current?.id ? '⭐ ' : ''}${q.name}`, action: `dq:${kind}:${q.id}` }));
    return {
      text: say('qualityFor', { kind: say(kind === 'movie' ? 'movies' : 'shows') }),
      buttons: [...rows(buttons, 2), [{ label: say('askEachTime'), action: `dq:${kind}:0` }], [{ label: say('back'), action: 'dq' }]],
    };
  }

  async defaultAction(ctx: Context, [kind, id]: string[]): Promise<Reply> {
    if (!isKind(kind)) return this.overview(ctx);
    if (id === undefined) return { view: await this.#pick(ctx, kind) };
    const quality = (await this.allowed(ctx.user, kind)).find((q) => q.id === Number(id)) ?? null;
    this.save(ctx.user, kind, quality);
    return this.overview(ctx);
  }

  // "qualities": what the admin lets others pick

  async #permissions({ say }: Context, kind: Kind): Promise<View> {
    const blocked = this.#blocked(kind);
    const all = await this.#library.qualities(kind);
    const other = this.#library.kinds().find((k) => k !== kind);
    return {
      text: say('allowedFor', { kind: say(kind === 'movie' ? 'movies' : 'shows') }),
      buttons: [
        ...rows(all.map((q) => ({ label: `${blocked.includes(q.id) ? '⬜' : '✅'} ${q.name}`, action: `aq:${kind}:${q.id}` })), 2),
        ...(other ? [[{ label: capital(say(other === 'movie' ? 'movies' : 'shows')), action: `aq:${other}` }]] : []),
      ],
    };
  }

  async permissionAction(ctx: Context, [kind, id]: string[]): Promise<Reply> {
    if (!atLeast(ctx.user, 'admin')) return { notice: ctx.say('notAllowed') };
    const chosen = isKind(kind) ? kind : this.#library.kinds()[0];
    if (!chosen) return text(ctx.say('noQualities'));
    if (id !== undefined) {
      const blocked = this.#blocked(chosen);
      const next = blocked.includes(Number(id)) ? blocked.filter((b) => b !== Number(id)) : [...blocked, Number(id)];
      const all = await this.#library.qualities(chosen);
      if (all.every((q) => next.includes(q.id))) return { notice: ctx.say('lastQuality') };
      this.#store.setSetting(this.#blockedName(chosen), next);
    }
    return { view: await this.#permissions(ctx, chosen) };
  }
}
