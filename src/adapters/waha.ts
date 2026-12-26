import type { Received, Transport } from './whatsapp.ts';

const OLD = 10 * 60_000;

export interface WahaConfig { url: string; apiKey: string; session: string }

/** WhatsApp through WAHA, a program that links to a phone like WhatsApp Web does. */
export class Waha implements Transport {
  readonly #config: WahaConfig;
  readonly #log: (message: string) => void;
  readonly #checkEvery: number;
  readonly #numbers = new Map<string, string>();
  #socket: WebSocket | undefined;
  #stopped = false;
  #timer: NodeJS.Timeout | undefined;
  #status = '';

  constructor(config: WahaConfig, log: (message: string) => void, checkEvery = 60_000) {
    this.#config = { ...config, url: config.url.replace(/\/+$/, '') };
    this.#log = log;
    this.#checkEvery = checkEvery;
  }

  async #call(method: string, path: string, body?: object): Promise<any> {
    const response = await fetch(`${this.#config.url}/api/${path}`, {
      method,
      headers: { 'X-Api-Key': this.#config.apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`WAHA answered ${response.status}`);
    return response.json().catch(() => ({}));
  }

  async start(receive: (message: Received) => void): Promise<void> {
    await this.#check();
    await this.#connect(receive);
    const round = async () => {
      // Also notices a connection that died without saying so.
      await this.#check().catch(() => this.#socket?.close());
      if (this.#socket?.readyState !== WebSocket.OPEN) await this.#connect(receive).catch((error: Error) => this.#log(`WhatsApp: ${error.message}, trying again`));
      if (!this.#stopped) this.#timer = setTimeout(round, this.#checkEvery);
    };
    // It may have been stopped while it was connecting.
    if (!this.#stopped) this.#timer = setTimeout(round, this.#checkEvery);
  }

  /** Says in the log when the phone needs attention. */
  async #check(): Promise<void> {
    const { status } = await this.#call('GET', `sessions/${encodeURIComponent(this.#config.session)}`);
    if (status !== this.#status) this.#log(`WhatsApp: the session is ${status}${status === 'WORKING' ? '' : '. Open the WAHA dashboard to link the phone'}`);
    this.#status = status;
  }

  #connect(receive: (message: Received) => void): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const query = new URLSearchParams({ 'x-api-key': this.#config.apiKey, session: this.#config.session, events: 'message' });
    const socket = new WebSocket(`${this.#config.url.replace(/^http/, 'ws')}/ws?${query}`);
    this.#socket = socket;
    socket.addEventListener('message', (event) => { void this.#event(String(event.data), receive); });
    return new Promise((done, failed) => {
      socket.addEventListener('open', () => done());
      // The address holds the key, so it must not reach the log.
      socket.addEventListener('error', () => failed(new Error('no connection to WAHA')));
      socket.addEventListener('close', () => failed(new Error('WAHA closed the connection')));
    });
  }

  async #event(data: string, receive: (message: Received) => void): Promise<void> {
    try {
      const { event, payload } = JSON.parse(data) as { event?: string; payload?: any };
      if (event !== 'message' || !payload || payload.fromMe) return;
      const from = String(payload.from ?? '');
      const text = String(payload.body ?? '').trim();
      // Only private chats: no groups, channels or status updates.
      if (!/@(c\.us|s\.whatsapp\.net|lid)$/.test(from) || !text) return;
      // WhatsApp delivers what was missed while offline. Nobody waits for an answer to that any more.
      if (Number(payload.timestamp) * 1000 < Date.now() - OLD) return;
      const extra = payload._data ?? {};
      receive({
        id: String(payload.id),
        personId: await this.#person(from),
        chatId: from.replace('@s.whatsapp.net', '@c.us'),
        name: String(extra.notifyName ?? extra.pushName ?? extra.Info?.PushName ?? 'WhatsApp'),
        text,
      });
    } catch (error) {
      this.#log(`WhatsApp: could not read a message: ${(error as Error).message}`);
    }
  }

  /** WhatsApp names one person by number or by a "lid". Use the number for both. */
  async #person(from: string): Promise<string> {
    if (!from.endsWith('@lid')) return from.replace(/@.*/, '');
    const known = this.#numbers.get(from);
    if (known) return known;
    const found = await this.#call('GET', `${encodeURIComponent(this.#config.session)}/lids/${encodeURIComponent(from)}`).catch(() => null);
    const number = String(found?.pn ?? '').replace(/@.*/, '');
    if (!number) return from;
    this.#numbers.set(from, number);
    return number;
  }

  async send(chatId: string, text: string, image?: string): Promise<void> {
    const to = chatId.includes('@') ? chatId : `${chatId}@c.us`;
    const { session } = this.#config;
    if (image) {
      try {
        await this.#call('POST', 'sendImage', { session, chatId: to, file: { mimetype: 'image/jpeg', url: image, filename: 'poster.jpg' }, caption: text });
        return;
      } catch (error) {
        this.#log(`WhatsApp: sent without the poster, ${(error as Error).message}`);
      }
    }
    await this.#call('POST', 'sendText', { session, chatId: to, text });
  }

  async alert(chatId: string, _lastSeen: number, text: string, _plain: string, image?: string): Promise<'sent'> {
    await this.send(chatId, text, image);
    return 'sent';
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#socket?.close();
  }
}
