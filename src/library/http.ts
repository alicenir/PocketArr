import { LibraryError } from './types.ts';

/** Radarr and Sonarr send a list of failed checks, the others one message. */
function explanation(text: string): string {
  try {
    const answer = JSON.parse(text);
    const said = (Array.isArray(answer) ? answer : [answer]).map((a) => a?.errorMessage ?? a?.message ?? a?.error).filter((s) => typeof s === 'string');
    return said.join('. ');
  } catch {
    return '';
  }
}

export class Api {
  readonly #base: string;
  readonly #key: string;
  readonly #name: string;

  constructor(name: string, url: string, path: string, key: string) {
    this.#name = name;
    this.#base = url.replace(/\/+$/, '') + path;
    this.#key = key;
  }

  async call<T>(method: string, path: string, options: { query?: Record<string, string | number | boolean>; body?: unknown } = {}): Promise<T> {
    const query = Object.entries(options.query ?? {})
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.#base}${path}${query ? `?${query}` : ''}`, {
        method,
        headers: { 'X-Api-Key': this.#key, Accept: 'application/json', ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(30_000),
      });
      text = await response.text();
    } catch (error) {
      throw new LibraryError('unreachable', `${this.#name} did not answer: ${(error as Error).message}`);
    }
    if (!response.ok) {
      const reason = response.status >= 500 || response.status === 401 ? 'unreachable' : 'refused';
      throw new LibraryError(reason, `${this.#name} answered ${response.status} to ${method} ${path}: ${text.slice(0, 300)}`, reason === 'refused' ? { name: this.#name, reason: explanation(text) || String(response.status) } : undefined);
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new LibraryError('unreachable', `${this.#name} sent something that is not JSON. Is the address right?`);
    }
  }

  get<T>(path: string, query?: Record<string, string | number | boolean>): Promise<T> {
    return this.call<T>('GET', path, query ? { query } : {});
  }
}
