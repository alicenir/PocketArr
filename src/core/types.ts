import type { Kind, MediaItem } from '../library/types.ts';

export type Platform = 'telegram' | 'discord';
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
  /** The one thing most people want here, or something that can't be undone. */
  tone?: 'main' | 'danger';
  /** Its number in the picture of posters. */
  number?: number;
}

/** One message, without any app's formatting. */
export interface View {
  title?: string;
  text: string;
  /** Longer reading, folded up where the app can do that. */
  details?: string;
  /** A few short facts, below the details. */
  about?: string;
  photo?: string | undefined;
  /** The photo is the one already shown, so only the words need to change. */
  samePhoto?: boolean;
  /** Posters for one numbered picture, instead of `photo`. Apps that can't show it leave it out. */
  posters?: (string | undefined)[];
  buttons?: Button[][];
  /** The same buttons for apps where a button is only as wide as its words. */
  compact?: Button[][];
  /** Whether a title was asked for already, for apps that show that with a colour. */
  state?: 'waiting' | 'ready';
  /** The whole screen as a drawing, for apps that show one. All words are in the person's language. */
  art?: Art;
}

/** `instead` is what changes about the message when the drawing is there, because the words are in it already. */
export type Art = { rtl: boolean; instead: Partial<View> } & (
  | { kind: 'title'; title: string; poster?: string | undefined; banner?: string | undefined; logo?: string | undefined; facts: string; about: string[]; rating: string; length: string }
  | { kind: 'ideas'; heading: string; items: IdeaRow[] }
  | { kind: 'queue'; heading: string; items: { title: string; notes: string[]; percent: number; paused: boolean; poster?: string | undefined }[] }
);

/** One title in a list of ideas. `facts` are a few words, such as the year and the length. `rating` is out of 10. */
export interface IdeaRow { title: string; facts: string; rating: string; story: string; state?: { text: string; tone: 'waiting' | 'ready' } | undefined; poster?: string | undefined }

export interface Incoming {
  platform: Platform;
  /** The person's id in that app. */
  personId: string;
  chatId: string;
  /** False when others can read the answer. */
  isPrivate: boolean;
  /** In a group, but clearly said to the bot. */
  toBot?: boolean;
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
  /** What they searched for. */
  query?: string;
  /** Seasons named in the search. */
  wantSeasons?: number[];
  /** A poster has been shown, so it stays behind the list. */
  opened?: boolean;
  /** A list of ideas to pick from. It stays open after adding one. */
  list?: boolean;
  /** What they wrote to get these ideas, a heading for them, and the titles they have seen so far. */
  wish?: { words: string; heading: string; seen: string[] };
  /** The quality they named for the whole list. */
  named?: string | null;
}

export type { Kind };
