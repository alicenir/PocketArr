import { ar } from './ar.ts';
import { en, type Strings } from './en.ts';
import { es } from './es.ts';
import { he } from './he.ts';
import { ru } from './ru.ts';

export const languages: Record<string, Strings> = { en, he, ar, ru, es };

export type Key = { [K in keyof Strings]: Strings[K] extends string ? K : never }[keyof Strings];
export type Say = (key: Key, values?: Record<string, string | number>) => string;

/** The closest language we have: "pt-BR" becomes "pt" if it exists. */
export function pickLanguage(...wanted: (string | null | undefined)[]): string {
  for (const code of wanted) {
    const short = code?.toLowerCase().split(/[-_]/)[0];
    if (short && short in languages) return short;
  }
  return 'en';
}

export function speak(lang: string): Say {
  const strings = languages[lang] ?? en;
  return (key, values = {}) => strings[key].replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
}
