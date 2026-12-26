import type { Kind, MediaItem } from '../library/types.ts';

export type Platform = 'telegram' | 'discord' | 'whatsapp';
export type Role = 'admin' | 'mod' | 'user';

export interface User {
  id: number;
  name: string;
  role: Role;
  lang: string | null;
}

export interface Button {
  label: string;
  /** What to do when it is pressed. Short enough for Telegram's 64 bytes. */
  action?: string;
  url?: string;
}

/** One message, without any app's formatting. */
export interface View {
  title?: string;
  text: string;
  photo?: string | undefined;
  /** The photo is the one already shown, so only the words need to change. */
  samePhoto?: boolean;
  buttons?: Button[][];
}

export interface Incoming {
  platform: Platform;
  /** The person's id in that app. */
  personId: string;
  chatId: string;
  /** False when others can read the answer. */
  isPrivate: boolean;
  name: string;
  /** The language of the person's app, if known. */
  lang?: string | undefined;
  text?: string;
  action?: string;
}

export interface Reply {
  view?: View;
  /** A short notice only the person who pressed the button should see. */
  notice?: string;
  /** Send as a new message even though a button was pressed. */
  fresh?: boolean;
}

export interface Session {
  items: MediaItem[];
  index: number;
  menu: 'list' | 'card' | 'quality' | 'keep' | 'seasons' | 'remove';
  quality: { id: number; name: string } | null;
  /** null means all seasons. */
  seasons: number[] | null;
  page: number;
  /** Quality was asked because Add was pressed, so carry on adding afterwards. */
  adding: boolean;
  /** A list of ideas to pick from. It stays open after adding one. */
  list?: boolean;
  /** The quality they named for the whole list. */
  named?: string | null;
}

export type { Kind };
