import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Received, Transport } from './whatsapp.ts';
import type { Web, WebRequest, WebResponse } from './web.ts';

/** Meta allows free answers for 24 hours. Stop a little earlier. */
const WINDOW = 23.5 * 3_600_000;
const REMEMBER = 200;

export interface CloudConfig {
  phoneNumberId: string;
  accessToken: string;
  verifyToken: string;
  appSecret: string;
  /** Approved template for alerts after 24 hours, with one variable for the text. */
  template?: { name: string; language: string } | undefined;
  api?: string;
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** WhatsApp through Meta's official Cloud API. */
export class Cloud implements Transport {
  readonly #config: CloudConfig;
  readonly #web: Web;
  readonly #log: (message: string) => void;
  /** Meta reports an unusable poster later, so keep the words to send them again. */
  readonly #withImage = new Map<string, { chatId: string; text: string }>();

  constructor(config: CloudConfig, web: Web, log: (message: string) => void) {
    this.#config = config;
    this.#web = web;
    this.#log = log;
  }

  async start(receive: (message: Received) => void): Promise<void> {
    this.#web.routes.set('/webhooks/whatsapp', (request) => (request.method === 'GET' ? this.#verify(request) : this.#webhook(request, receive)));
    this.#log('WhatsApp: waiting for messages at /webhooks/whatsapp');
  }

  async stop(): Promise<void> { this.#web.routes.delete('/webhooks/whatsapp'); }

  #verify({ query }: WebRequest): WebResponse {
    const right = query.get('hub.mode') === 'subscribe' && same(query.get('hub.verify_token') ?? '', this.#config.verifyToken);
    return right ? { status: 200, text: query.get('hub.challenge') ?? '' } : { status: 403 };
  }

  #webhook({ headers, body }: WebRequest, receive: (message: Received) => void): WebResponse {
    // Without this check anyone who finds the address could pretend to be the admin.
    const expected = `sha256=${createHmac('sha256', this.#config.appSecret).update(body).digest('hex')}`;
    if (!same(String(headers['x-hub-signature-256'] ?? ''), expected)) return { status: 401 };
    const data = JSON.parse(body.toString()) as any;
    for (const change of (data.entry ?? []).flatMap((e: any) => e.changes ?? [])) {
      const value = change.value ?? {};
      if (value.metadata?.phone_number_id !== this.#config.phoneNumberId) continue;
      for (const message of value.messages ?? []) {
        const text = String(message.text?.body ?? '').trim();
        if (!text || !message.from || message.group_id) continue;
        const name = value.contacts?.find((c: any) => c.wa_id === message.from)?.profile?.name ?? 'WhatsApp';
        receive({ id: String(message.id), personId: String(message.from), chatId: String(message.from), name, text });
      }
      for (const status of value.statuses ?? []) if (status.status === 'failed') this.#failed(status);
    }
    return { status: 200 };
  }

  #failed(status: any): void {
    const lost = this.#withImage.get(status.id);
    this.#withImage.delete(status.id);
    this.#log(`WhatsApp: a message was not delivered: ${status.errors?.[0]?.title ?? 'unknown reason'}`);
    if (lost) this.send(lost.chatId, lost.text).catch((error: Error) => this.#log(`WhatsApp: ${error.message}`));
  }

  async #post(chatId: string, content: object): Promise<string> {
    const { api = 'https://graph.facebook.com/v23.0', phoneNumberId, accessToken } = this.#config;
    const response = await fetch(`${api}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: chatId.replace(/@.*/, ''), ...content }),
      signal: AbortSignal.timeout(30_000),
    });
    const result = (await response.json().catch(() => ({}))) as any;
    if (!response.ok) throw new Error(`Meta answered ${response.status}: ${result.error?.message ?? 'no reason given'}`);
    return String(result.messages?.[0]?.id ?? '');
  }

  async send(chatId: string, text: string, image?: string): Promise<void> {
    if (!image) return void (await this.#post(chatId, { type: 'text', text: { body: text, preview_url: false } }));
    const id = await this.#post(chatId, { type: 'image', image: { link: image, caption: text } });
    this.#withImage.set(id, { chatId, text });
    if (this.#withImage.size > REMEMBER) this.#withImage.delete(this.#withImage.keys().next().value!);
  }

  async alert(chatId: string, lastSeen: number, text: string, plain: string, image?: string): Promise<'sent' | 'plain'> {
    if (lastSeen > Date.now() - WINDOW) {
      await this.send(chatId, text, image);
      return 'sent';
    }
    const { template } = this.#config;
    if (!template) throw new Error('more than 24 hours since they wrote, and no message template is set');
    // Template values may not hold line breaks.
    const value = plain.replace(/\s+/g, ' ').slice(0, 900);
    await this.#post(chatId, { type: 'template', template: { name: template.name, language: { code: template.language }, components: [{ type: 'body', parameters: [{ type: 'text', text: value }] }] } });
    return 'plain';
  }
}
