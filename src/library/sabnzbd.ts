import { LibraryError } from './types.ts';

export interface SabnzbdConfig { url: string; apiKey: string }

export interface SabnzbdQueue {
  /** All of SABnzbd is paused, not just one download. */
  paused: boolean;
  /** Every download that can still be paused or deleted, by the id Radarr and Sonarr know it by. */
  downloads: Map<string, SabnzbdDownload>;
}

/** Sizes in bytes, 0 while unknown. */
export interface SabnzbdDownload { paused: boolean; size: number; left: number; minutesLeft: number | undefined; /** In bytes a second, 0 while it waits. */ speed: number }

/** Reads "0:09:30" or "1:02:30:00" (one day and more), rounded up. */
const minutes = (time = '') => Math.ceil(time.split(':').reverse().reduce((sum, n, i) => sum + (Number(n) || 0) * [1 / 60, 1, 60, 1440][i]!, 0));
const bytes = (megabytes?: string) => Math.round((Number(megabytes) || 0) * 1024 ** 2);

export class Sabnzbd {
  readonly #url: string;
  readonly #key: string;

  constructor(config: SabnzbdConfig) {
    this.#url = `${config.url.replace(/\/+$/, '')}/api`;
    this.#key = config.apiKey;
  }

  async #call<T>(params: Record<string, string>): Promise<T> {
    let text: string;
    let status: number;
    try {
      // The key goes in the body, so it doesn't end up in the log of a proxy.
      const response = await fetch(this.#url, { method: 'POST', body: new URLSearchParams({ ...params, output: 'json', apikey: this.#key }), signal: AbortSignal.timeout(10_000) });
      status = response.status;
      text = await response.text();
    } catch (error) {
      throw new LibraryError('unreachable', `SABnzbd did not answer: ${(error as Error).message}`);
    }
    // Older versions say these with status 200.
    if (/hostname verification/i.test(text)) throw new LibraryError('unreachable', 'SABnzbd refuses this host name');
    if (/api key (incorrect|required)/i.test(text)) throw new LibraryError('unreachable', 'SABnzbd answered 401: the key is wrong');
    if (status !== 200) throw new LibraryError('unreachable', `SABnzbd answered ${status}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new LibraryError('unreachable', 'SABnzbd sent something that is not JSON. Is the address right?');
    }
  }

  async version(): Promise<string> {
    return (await this.#call<{ version?: string }>({ mode: 'version' })).version ?? '?';
  }

  async queue(): Promise<SabnzbdQueue> {
    const { queue } = await this.#call<{ queue?: { paused?: boolean; kbpersec?: string; slots?: { nzo_id: string; status: string; mb?: string; mbleft?: string; timeleft?: string }[] } }>({ mode: 'queue' });
    if (!queue) throw new LibraryError('unreachable', 'SABnzbd sent no queue');
    const slots = queue.slots ?? [];
    // There is one speed for all of SABnzbd, and it also calls the ones that wait "Downloading". It starts at the top.
    const running = slots.find((s) => s.status === 'Downloading' && Number(s.mbleft) > 0);
    const speed = Math.round((Number(queue.kbpersec) || 0) * 1024);
    return {
      paused: !!queue.paused,
      downloads: new Map(slots.map((s) => [s.nzo_id, {
        paused: s.status === 'Paused', size: bytes(s.mb), left: bytes(s.mbleft), minutesLeft: minutes(s.timeleft) || undefined, speed: s === running ? speed : 0,
      }])),
    };
  }

  async #change(name: 'pause' | 'resume' | 'delete', ids: string[]): Promise<void> {
    // Without ids, some commands would mean everything.
    if (!ids.length) return;
    await this.#call({ mode: 'queue', name, value: ids.join(','), ...(name === 'delete' ? { del_files: '1' } : {}) });
  }

  pause(ids: string[]): Promise<void> { return this.#change('pause', ids); }
  resume(ids: string[]): Promise<void> { return this.#change('resume', ids); }
  /** Also deletes what was downloaded so far. */
  delete(ids: string[]): Promise<void> { return this.#change('delete', ids); }
  async resumeAll(): Promise<void> { await this.#call({ mode: 'resume' }); }
}
