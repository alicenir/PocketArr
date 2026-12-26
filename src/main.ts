import { Cloud } from './adapters/cloud.ts';
import { Discord } from './adapters/discord.ts';
import { Telegram } from './adapters/telegram.ts';
import { Waha } from './adapters/waha.ts';
import { Web } from './adapters/web.ts';
import { WhatsApp } from './adapters/whatsapp.ts';
import { readConfig, type Config } from './config.ts';
import { Ai } from './core/ai.ts';
import { Engine } from './core/engine.ts';
import { Store } from './core/store.ts';
import { ArrLibrary } from './library/arr.ts';
import { SeerrLibrary } from './library/seerr.ts';

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

let config: Config;
try {
  config = readConfig(process.env);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const arr = new ArrLibrary(config.radarr, config.sonarr);
const library = config.seerr ? new SeerrLibrary(config.seerr, arr) : arr;
const store = new Store(config.dataFile);
const engine = new Engine(store, library, { defaultLanguage: config.language, log, ai: config.ai && new Ai(config.ai, log) });

for (const kind of library.kinds()) {
  library.qualities(kind).then(
    (found) => log(`${kind}: connected, ${found.length} qualities`),
    (error: Error) => log(`${kind}: ${error.message}`),
  );
}

interface App { start(): Promise<void>; stop(): Promise<void> }
const apps: App[] = [];

/** One app with a wrong token or no connection must not stop the others. */
async function connect(name: string, make: () => App): Promise<void> {
  for (let wait = 10; ; wait = Math.min(wait * 2, 600)) {
    const app = make();
    try {
      await app.start();
      apps.push(app);
      return;
    } catch (error) {
      log(`${name} could not start, next try in ${wait} seconds: ${(error as Error).message}`);
      await app.stop().catch(() => {});
    }
    await new Promise((again) => setTimeout(again, wait * 1000));
  }
}
const web = new Web();
web.start(config.port).catch((error: Error) => log(`Could not open port ${config.port}: ${error.message}`));

if (config.telegram) void connect('Telegram', () => new Telegram(engine, config.telegram!.token, { log }));
if (config.discord) void connect('Discord', () => new Discord(engine, config.discord!.token, { log }));
if (config.waha) void connect('WhatsApp', () => new WhatsApp(engine, new Waha(config.waha!, log), log));
if (config.cloud) void connect('WhatsApp', () => new WhatsApp(engine, new Cloud(config.cloud!, web, log), log));

const adminCode = engine.adminCode();
if (adminCode) log(`No admin yet. Send this code to your bot within 24 hours to become the admin: ${adminCode}`);

const watcher = engine.watchLibrary(config.checkSeconds);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    watcher.stop();
    await Promise.allSettled([web.stop(), ...apps.map((app) => app.stop())]);
    store.close();
    process.exit(0);
  });
}
