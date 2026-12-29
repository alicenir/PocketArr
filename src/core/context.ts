import type { Say } from '../lang/index.ts';
import { LibraryError } from '../library/types.ts';
import type { Key } from '../lang/index.ts';
import type { Incoming, Reply, Role, User } from './types.ts';

/** Everything a handler needs to know about the message it answers. */
export interface Context {
  from: Incoming;
  user: User;
  lang: string;
  say: Say;
}

const RANK: Record<Role, number> = { user: 0, mod: 1, admin: 2 };
export const atLeast = (user: User, role: Role): boolean => RANK[user.role] >= RANK[role];

export const roleKey = { admin: 'roleAdmin', mod: 'roleMod', user: 'roleUser' } as const satisfies Record<Role, Key>;

export const errorKey = (error: unknown): Key => (error instanceof LibraryError ? error.reason : 'oops');

/** For words that stand alone on a button. */
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const text = (value: string): Reply => ({ view: { text: value } });

/** An answer to a button on a poster card. The poster stays and only the words change. */
export const onPoster = (reply: Reply, poster: string | null | undefined): Reply =>
  reply.view && poster ? { ...reply, view: { ...reply.view, photo: poster, samePhoto: true } } : reply;

/** Hebrew and Arabic start on the right. */
export const isRtl = (lang: string): boolean => lang === 'he' || lang === 'ar';

/** A label without the emoji or plus in front. */
export const plain = (label: string): string => label.replace(/^[\p{Extended_Pictographic}\uFE0F＋\s]+/u, '');

/** "October 22, 2021" in the person's language. */
export function longDate(day: string, lang: string): string {
  const date = new Date(day);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

/** Buttons in rows of `size`. */
export function rows<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** "1.5 GB", counted the way Radarr and Sonarr do. */
export function fileSize(bytes: number, lang: string): string {
  const inGigabytes = bytes >= 1024 ** 3;
  const n = bytes / 1024 ** (inGigabytes ? 3 : 2);
  return new Intl.NumberFormat(lang, { style: 'unit', unit: inGigabytes ? 'gigabyte' : 'megabyte', maximumFractionDigits: inGigabytes && n < 100 ? 1 : 0 }).format(n);
}

/** "12.4 MB/s", counted the way SABnzbd does. Empty when it is next to nothing. */
export function downloadSpeed(bytes: number, lang: string): string {
  if (bytes < 1024) return '';
  const inMegabytes = bytes >= 1024 ** 2;
  const n = bytes / 1024 ** (inMegabytes ? 2 : 1);
  return new Intl.NumberFormat(lang, { style: 'unit', unit: inMegabytes ? 'megabyte-per-second' : 'kilobyte-per-second', maximumFractionDigits: inMegabytes && n < 100 ? 1 : 0 }).format(n);
}

/** "2 hr 5 min" in the person's language. Minutes stop mattering after a day. */
export function duration(total: number, lang: string, style: 'short' | 'narrow' = 'short'): string {
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  return new Intl.DurationFormat(lang, { style }).format({ days, hours, minutes: days ? 0 : total % 60 });
}
