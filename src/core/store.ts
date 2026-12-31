import { chmodSync, mkdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Kind, Quality } from '../library/types.ts';
import type { Platform, Role, Session, User } from './types.ts';

const HOUR = 3_600_000;
const SESSION_LIFE = 24 * HOUR;
// No 0, O, 1, I or L: people type these by hand.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, lang TEXT,
     quality_movie TEXT, quality_series TEXT, created INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE identities (
     platform TEXT NOT NULL, person_id TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
     chat_id TEXT, last_seen INTEGER NOT NULL, PRIMARY KEY (platform, person_id));
   CREATE TABLE codes (
     code TEXT PRIMARY KEY, role TEXT, name TEXT, user_id INTEGER REFERENCES users(id), expires INTEGER NOT NULL);
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY, platform TEXT NOT NULL, person_id TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `CREATE TABLE requests (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL, key INTEGER NOT NULL,
     title TEXT NOT NULL, poster TEXT, seasons TEXT, quality TEXT, status TEXT NOT NULL, ready_seasons TEXT NOT NULL DEFAULT '[]',
     origin TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER, decided_by TEXT, watch_only INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX requests_open ON requests (status, kind, key);
   CREATE TABLE watchers (
     request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id),
     PRIMARY KEY (request_id, user_id));
   CREATE TABLE outbox (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), view TEXT NOT NULL, origin TEXT,
     tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL);`,
  `CREATE TABLE menus (person_id TEXT PRIMARY KEY, actions TEXT NOT NULL, updated INTEGER NOT NULL);
   CREATE TABLE seen_messages (id TEXT PRIMARY KEY, at INTEGER NOT NULL);`,
  `CREATE TABLE progress (
     request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id),
     message TEXT, shown TEXT NOT NULL, missing INTEGER, PRIMARY KEY (request_id, user_id));`,
  // WhatsApp is no longer supported. Forget its links and keys.
  `DROP TABLE menus;
   DROP TABLE seen_messages;
   DELETE FROM identities WHERE platform = 'whatsapp';
   DELETE FROM sessions WHERE platform = 'whatsapp';
   UPDATE settings SET value = json_remove(value,
     '$.WHATSAPP_MODE', '$.WAHA_URL', '$.WAHA_API_KEY', '$.WAHA_SESSION',
     '$.WHATSAPP_PHONE_NUMBER_ID', '$.WHATSAPP_ACCESS_TOKEN', '$.WHATSAPP_VERIFY_TOKEN', '$.WHATSAPP_APP_SECRET',
     '$.WHATSAPP_TEMPLATE', '$.WHATSAPP_TEMPLATE_LANGUAGE') WHERE key = 'config';`,
  // Which server a request belongs to, see Library.source.
  `ALTER TABLE requests ADD COLUMN source TEXT NOT NULL DEFAULT '';`,
  // Downloads that failed or got stuck: since when, and whether people were told. See Progress.
  `CREATE TABLE troubles (
     request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE, download TEXT NOT NULL,
     since INTEGER NOT NULL, told INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (request_id, download));`,
];

export interface Code { role: Role | null; name: string | null; user_id: number | null }
export interface Identity { platform: Platform; person_id: string; chat_id: string | null; last_seen: number }

export function randomCode(length: number): string {
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    // It may hold keys and tokens, so only the owner may read it.
    if (file !== ':memory:') chmodSync(file, 0o600);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    MIGRATIONS.slice(version).forEach((sql, i) => {
      this.transaction(() => this.db.exec(`${sql} PRAGMA user_version = ${version + i + 1};`));
    });
  }

  close(): void { this.db.close(); }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  one<T>(sql: string, ...values: SQLInputValue[]): T | undefined { return this.db.prepare(sql).get(...values) as T | undefined; }
  all<T>(sql: string, ...values: SQLInputValue[]): T[] { return this.db.prepare(sql).all(...values) as T[]; }
  /** Returns how many rows changed. */
  run(sql: string, ...values: SQLInputValue[]): number { return Number(this.db.prepare(sql).run(...values).changes); }

  // People

  user(id: number): User | undefined {
    return this.one<User>('SELECT id, name, role, lang FROM users WHERE id = ? AND removed = 0', id);
  }

  findUser(platform: Platform, personId: string): User | undefined {
    return this.one<User>(
      `SELECT u.id, u.name, u.role, u.lang FROM users u JOIN identities i ON i.user_id = u.id
       WHERE i.platform = ? AND i.person_id = ? AND u.removed = 0`, platform, personId);
  }

  users(): User[] { return this.all<User>('SELECT id, name, role, lang FROM users WHERE removed = 0 ORDER BY name COLLATE NOCASE'); }
  /** Only those who can still write to the bot. */
  admins(): number { return this.one<{ n: number }>(`SELECT COUNT(*) n FROM users WHERE role = 'admin' AND removed = 0 AND id IN (SELECT user_id FROM identities)`)!.n; }

  identities(userId: number): Identity[] {
    return this.all<Identity>('SELECT platform, person_id, chat_id, last_seen FROM identities WHERE user_id = ? ORDER BY last_seen DESC', userId);
  }

  /** Remembers when someone wrote and, for private chats, where to reach them. */
  seen(platform: Platform, personId: string, privateChat: string | null): void {
    this.run('UPDATE identities SET last_seen = ?, chat_id = COALESCE(?, chat_id) WHERE platform = ? AND person_id = ?', Date.now(), privateChat, platform, personId);
  }

  addUser(name: string, role: Role): number {
    return Number(this.db.prepare('INSERT INTO users (name, role, created) VALUES (?, ?, ?)').run(name, role, Date.now()).lastInsertRowid);
  }

  addIdentity(platform: Platform, personId: string, userId: number, privateChat: string | null): void {
    this.run('INSERT INTO identities (platform, person_id, user_id, chat_id, last_seen) VALUES (?, ?, ?, ?, ?)', platform, personId, userId, privateChat, Date.now());
  }

  setRole(id: number, role: Role): void { this.run('UPDATE users SET role = ? WHERE id = ?', role, id); }
  setLang(id: number, lang: string): void { this.run('UPDATE users SET lang = ? WHERE id = ?', lang, id); }

  removeUser(id: number): void {
    this.transaction(() => {
      this.run('DELETE FROM sessions WHERE (platform, person_id) IN (SELECT platform, person_id FROM identities WHERE user_id = ?)', id);
      this.run('DELETE FROM identities WHERE user_id = ?', id);
      this.run('DELETE FROM codes WHERE user_id = ?', id);
      this.run('DELETE FROM watchers WHERE user_id = ?', id);
      this.run('DELETE FROM outbox WHERE user_id = ?', id);
      this.run('DELETE FROM progress WHERE user_id = ?', id);
      this.run(`UPDATE requests SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'`, id);
      this.run('UPDATE users SET removed = 1 WHERE id = ?', id);
    });
  }

  // Codes for joining and for linking another app

  addCode(code: { role?: Role; name?: string; userId?: number; hours: number }): string {
    const value = randomCode(8);
    this.run('INSERT INTO codes (code, role, name, user_id, expires) VALUES (?, ?, ?, ?, ?)', value, code.role ?? null, code.name ?? null, code.userId ?? null, Date.now() + code.hours * HOUR);
    return value;
  }

  /** Gives the code back once, then it is gone. */
  takeCode(value: string): Code | undefined {
    this.run('DELETE FROM codes WHERE expires < ?', Date.now());
    return this.one<Code>('DELETE FROM codes WHERE code = ? RETURNING role, name, user_id', value);
  }

  // Quality

  quality(userId: number, kind: Kind): Quality | null {
    const value = this.one<{ q: string | null }>(`SELECT quality_${kind} q FROM users WHERE id = ?`, userId)?.q;
    return value ? (JSON.parse(value) as Quality) : null;
  }

  setQuality(userId: number, kind: Kind, quality: Quality | null): void {
    this.run(`UPDATE users SET quality_${kind} = ? WHERE id = ?`, quality && JSON.stringify(quality), userId);
  }

  // Settings

  setting<T>(key: string, fallback: T): T {
    const row = this.one<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
    return row ? (JSON.parse(row.value) as T) : fallback;
  }

  setSetting(key: string, value: unknown): void {
    this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  // Search cards. Each belongs to the one person who searched.

  addSession(platform: Platform, personId: string, session: Session): string {
    this.run('DELETE FROM sessions WHERE updated < ?', Date.now() - SESSION_LIFE);
    const id = randomCode(8);
    this.run('INSERT INTO sessions (id, platform, person_id, data, updated) VALUES (?, ?, ?, ?, ?)', id, platform, personId, JSON.stringify(session), Date.now());
    return id;
  }

  session(id: string): { platform: Platform; person_id: string; session: Session } | undefined {
    const row = this.one<{ platform: Platform; person_id: string; data: string }>('SELECT platform, person_id, data FROM sessions WHERE id = ? AND updated >= ?', id, Date.now() - SESSION_LIFE);
    return row && { platform: row.platform, person_id: row.person_id, session: JSON.parse(row.data) as Session };
  }

  saveSession(id: string, session: Session): void { this.run('UPDATE sessions SET data = ?, updated = ? WHERE id = ?', JSON.stringify(session), Date.now(), id); }
  dropSession(id: string): void { this.run('DELETE FROM sessions WHERE id = ?', id); }
}
