import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const MAX_BODY = 1_000_000;

export interface WebRequest { method: string; query: URLSearchParams; headers: IncomingMessage['headers']; body: Buffer }
export interface WebResponse { status: number; text?: string | Buffer; type?: string; headers?: Record<string, string> }

/** A small web server. One serves WhatsApp's official service and health checks, another the setup page. */
export class Web {
  readonly routes = new Map<string, (request: WebRequest) => WebResponse | Promise<WebResponse>>([['/health', () => ({ status: 200, text: 'ok' })]]);
  readonly #server = createServer((request, response) => { this.#handle(request, response); });

  /** Returns the port it listens on. */
  async start(port: number, host?: string): Promise<number> {
    await new Promise<void>((done, failed) => {
      this.#server.once('error', failed);
      this.#server.listen(port, host, done);
    });
    return (this.#server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((done) => { this.#server.close(() => done()); });
  }

  #handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const route = this.routes.get(url.pathname);
    const answer = ({ status, text = '', type = 'text/plain; charset=utf-8', headers = {} }: WebResponse) => response.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...headers }).end(text);
    if (!route) return void answer({ status: 404 });
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) return void chunks.push(chunk);
      answer({ status: 413 });
      request.destroy();
    });
    request.on('end', async () => {
      if (size > MAX_BODY) return;
      try {
        answer(await route({ method: request.method ?? 'GET', query: url.searchParams, headers: request.headers, body: Buffer.concat(chunks) }));
      } catch {
        answer({ status: 400 });
      }
    });
  }
}
