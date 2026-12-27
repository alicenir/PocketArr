const TILE = { width: 240, height: 360 };
const GAP = 12;
const BACK = '#15181d';
const MAX_BYTES = 8_000_000;
const KEEP = 20;

export type Load = (url: string) => Promise<Buffer>;

/** Digits drawn as lines, in a box of 1 by 1, because the Docker image has no fonts. */
const DIGITS = [
  'M.5 0A.42 .5 0 1 1 .49 0Z',
  'M.25 .2L.58 0V1',
  'M.1 .26C.1 -.09 .9 -.09 .9 .28C.9 .52 .1 .78 .1 1H.92',
  'M.1 .1C.45 -.1 .9 -.02 .9 .25C.9 .45 .6 .5 .4 .5C.7 .5 .95 .55 .95 .75C.95 1.06 .4 1.08 .06 .9',
  'M.7 1V0L.05 .7H.97',
  'M.85 0H.2L.14 .46C.5 .28 .95 .4 .95 .69C.95 1.06 .4 1.08 .06 .9',
  'M.78 0C.35 .12 .08 .45 .08 .7A.42 .3 0 1 0 .92 .7A.42 .3 0 1 0 .08 .7',
  'M.08 0H.92L.36 1',
  'M.5 0A.34 .23 0 1 1 .49 0ZM.5 .46A.42 .27 0 1 1 .49 .46Z',
  'M.22 1C.65 .88 .92 .55 .92 .3A.42 .3 0 1 0 .08 .3A.42 .3 0 1 0 .92 .3',
];

function badge(n: number): Buffer {
  const digits = [...String(n)];
  const start = 34 - (digits.length * 18 + (digits.length - 1) * 7) / 2;
  const paths = digits.map((d, i) => `<path transform="translate(${start + i * 25} 20) scale(18 28)" d="${DIGITS[Number(d)]}" vector-effect="non-scaling-stroke"/>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="68" height="68"><circle cx="34" cy="34" r="31" fill="#1fa9ef" stroke="${BACK}" stroke-width="5"/><g fill="none" stroke="#0c1722" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`);
}

const posters = new Map<string, Promise<Buffer>>();

/** Remembered for a while, because the list of downloads is refreshed often. */
export function download(url: string): Promise<Buffer> {
  const known = posters.get(url);
  if (known) return known;
  const loading = fetchPoster(url);
  posters.set(url, loading);
  if (posters.size > 60) posters.delete(posters.keys().next().value!);
  loading.catch(() => posters.delete(url));
  return loading;
}

async function fetchPoster(url: string): Promise<Buffer> {
  if (!url.startsWith('https://')) throw new Error('not https');
  // TMDB has smaller copies.
  const response = await fetch(url.replace(/(image\.tmdb\.org\/t\/p\/)(?:original|w\d+)\//, '$1w500/'), { signal: AbortSignal.timeout(6000) });
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('no poster');
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body!) {
    size += part.length;
    if (size > MAX_BYTES) throw new Error('too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** One picture of several posters, numbered from 1. null when there is nothing to show. */
export async function draw(urls: (string | undefined)[], load: Load = download): Promise<Buffer | null> {
  // Loaded only when needed: a computer it doesn't support still gets the list without a picture.
  const { default: sharp } = await import('sharp');
  const posters = await Promise.all(urls.map(async (url) => {
    try {
      return url ? await sharp(await load(url), { limitInputPixels: 40_000_000 }).resize(TILE.width, TILE.height, { fit: 'cover' }).toBuffer() : null;
    } catch {
      return null;
    }
  }));
  if (!posters.some(Boolean)) return null;

  const columns = posters.length <= 4 ? posters.length : Math.ceil(posters.length / 2);
  const lines = Math.ceil(posters.length / columns);
  const layers = posters.flatMap((poster, i) => {
    const line = Math.floor(i / columns);
    const inLine = Math.min(columns, posters.length - line * columns);
    const left = GAP + (i % columns) * (TILE.width + GAP) + Math.round(((columns - inLine) * (TILE.width + GAP)) / 2);
    const top = GAP + line * (TILE.height + GAP);
    const tile = poster ?? { create: { ...TILE, channels: 3 as const, background: '#2a303a' } };
    return [{ input: tile, left, top }, { input: badge(i + 1), left: left + 8, top: top + 8 }];
  });
  return sharp({ create: { width: GAP + columns * (TILE.width + GAP), height: GAP + lines * (TILE.height + GAP), channels: 3, background: BACK } })
    .composite(layers).jpeg({ quality: 85 }).toBuffer();
}

const recent = new Map<string, Buffer>();

/** The same, but remembered for when someone comes back to the list. Never fails. */
export async function collage(urls: (string | undefined)[]): Promise<Buffer | null> {
  const key = urls.join('\n');
  const known = recent.get(key);
  if (known) return known;
  const made = await draw(urls).catch(() => null);
  if (made) {
    recent.set(key, made);
    if (recent.size > KEEP) recent.delete(recent.keys().next().value!);
  }
  return made;
}
