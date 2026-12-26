import { Web } from './adapters/web.ts';
import { Store } from './core/store.ts';
import { Page } from './page/page.ts';
import { Runtime } from './runtime.ts';

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);
const { env } = process;

const store = new Store(`${env.DATA_DIR?.trim() || './data'}/pocketarr.db`);
const web = new Web();
const pageWeb = new Web();
const runtime = new Runtime(store, web, env, log);
new Page(runtime, pageWeb, { password: env.PAGE_PASSWORD, log });

const open = (what: string, server: Web, port: number, host?: string) =>
  server.start(port, host).catch((error: Error) => log(`Could not open port ${port} for ${what}: ${error.message}`));
await open('WhatsApp and health checks', web, Number(env.PORT) || 8484);
// Only this computer can open the page, unless the Docker image says otherwise: there, Docker decides.
await open('the setup page', pageWeb, Number(env.PAGE_PORT) || 8485, env.PAGE_HOST?.trim() || '127.0.0.1');
await runtime.start();

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await Promise.allSettled([web.stop(), pageWeb.stop(), runtime.stop()]);
    store.close();
    process.exit(0);
  });
}
