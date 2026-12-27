import { fileURLToPath } from 'node:url';
import type { Sharp, OverlayOptions } from 'sharp';
import type { Art } from '../core/types.ts';
import { download, type Load } from './collage.ts';

const WIDTH = 1000;
const EDGE = 40;
/** Telegram writes the time over the lowest part of a picture. */
const CLOCK = 60;
const BACK = '#0c1722';
const ACCENT = '#1fa9ef';
const KEEP = 20;

type Color = [number, number, number];
interface Poster { image: Buffer; color: Color }
interface Line { input: Buffer; width: number; height: number; pad: number; rtl: boolean }
interface Words { size: number; bold?: boolean; color?: string }

// The Docker image has no fonts, so this one comes along. It has Latin, Cyrillic, Hebrew and Arabic letters.
const font = (name: string) => fileURLToPath(import.meta.resolve(`@expo-google-fonts/rubik/${name}/Rubik_${name}.ttf`));
const OTHER_LETTERS = /[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Common}\p{Script=Inherited}]/u;
const RIGHT_TO_LEFT = /^\P{L}*[\p{Script=Hebrew}\p{Script=Arabic}]/u;

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const svg = (width: number, height: number, inside: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${inside}</svg>`);
const box = (width: number, height: number, radius: number, fill: string) => svg(width, height, `<rect width="${width}" height="${height}" rx="${radius}" fill="${fill}"/>`);
const css = ([r, g, b]: Color) => `rgb(${r},${g},${b})`;

/** The liveliest colour of a picture, dark enough for white letters. */
export function mainColor(pixels: Uint8Array): Color {
  const hues = Array.from({ length: 12 }, () => ({ weight: 0, sum: [0, 0, 0] }));
  for (let i = 0; i + 2 < pixels.length; i += 3) {
    const [r, g, b] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    const most = Math.max(r, g, b);
    const range = most - Math.min(r, g, b);
    if (range < 30) continue;
    const hue = most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
    const one = hues[Math.floor(hue * 2) % 12]!;
    one.weight += range;
    [r, g, b].forEach((v, k) => { one.sum[k]! += v * range; });
  }
  const best = hues.reduce((a, b) => (b.weight > a.weight ? b : a));
  if (best.weight < pixels.length) return [42, 56, 74];
  const color = best.sum.map((v) => v / best.weight);
  const light = color.reduce((sum, v, k) => sum + (v / 255) ** 2.2 * [0.2126, 0.7152, 0.0722][k]!, 0);
  // White on this is at least 5 to 1.
  const dim = Math.min(1, (0.14 / light) ** (1 / 2.2));
  return color.map((v) => Math.round(v * dim)) as Color;
}

class Drawing {
  readonly #sharp: typeof import('sharp').default;
  readonly #rtl: boolean;
  readonly layers: OverlayOptions[] = [];

  constructor(sharp: typeof import('sharp').default, rtl: boolean) {
    this.#sharp = sharp;
    this.#rtl = rtl;
  }

  /** Puts something `x` from the side where reading starts. */
  put(input: Buffer, x: number, y: number, width: number): void {
    this.layers.push({ input, left: Math.round(this.#rtl ? WIDTH - x - width : x), top: Math.round(y) });
  }

  async line(text: string, { size, bold = false, color = '#ffffff' }: Words): Promise<Line> {
    // The picture of a text is only as high as its letters. The invisible | makes every line equally high.
    const { data, info } = await this.#sharp({
      text: { text: `<span foreground="${color}"><span alpha="1">|</span>${escape(text)}</span>`, font: `Rubik ${bold ? 'Bold ' : ''}${size}`, fontfile: font(bold ? '700Bold' : '400Regular'), rgba: true, dpi: 72 },
    }).png().toBuffer({ resolveWithObject: true });
    return { input: data, width: info.width, height: info.height, pad: Math.round(size * (bold ? 0.27 : 0.2)), rtl: RIGHT_TO_LEFT.test(text) };
  }

  /** `x` counts from the start of the line, or from the end of it when `atEnd`. */
  putLine(line: Line, x: number, y: number, atEnd = false): void {
    const onRight = this.#rtl !== atEnd;
    const left = onRight ? WIDTH - x - line.width + (line.rtl ? line.pad : 0) : x - (line.rtl ? 0 : line.pad);
    this.layers.push({ input: line.input, left: Math.max(Math.round(left), 0), top: Math.round(y) });
  }

  /** Breaks a text into lines that fit. Tries smaller letters before it leaves words out. */
  async fit(text: string, width: number, most: number, words: Words): Promise<{ lines: Line[]; step: number }> {
    let lines: Line[] = [];
    let size = words.size;
    for (const scale of [1, 0.85, 0.72]) {
      size = Math.round(words.size * scale);
      const left = text.split(/\s+/).filter(Boolean);
      lines = [];
      while (left.length && lines.length < most) {
        let row = left.shift()!;
        let made = await this.line(row, { ...words, size });
        while (left.length) {
          const longer = await this.line(`${row} ${left[0]}`, { ...words, size });
          if (longer.width - longer.pad > width) break;
          row += ` ${left.shift()}`;
          made = longer;
        }
        const last = lines.length === most - 1 && left.length > 0;
        if ((last || made.width - made.pad > width) && scale === 0.72) {
          let short = row;
          do {
            made = await this.line(`${short.trimEnd()}…`, { ...words, size });
            short = short.slice(0, -1);
          } while (short && made.width - made.pad > width);
        } else if (made.width - made.pad > width) break;
        lines.push(made);
      }
      if (!left.length && lines.length) break;
    }
    return { lines, step: size * 1.2 };
  }

  async finish(height: number, base?: Buffer): Promise<Buffer> {
    const canvas: Sharp = this.#sharp({ create: { width: WIDTH, height: Math.round(height), channels: 3, background: BACK } });
    return canvas.composite([...(base ? [{ input: base, left: 0, top: 0 }] : []), ...this.layers]).jpeg({ quality: 88 }).toBuffer();
  }
}

/** Draws one screen. null when there is nothing worth showing, or it has letters the font doesn't have. */
export async function draw(art: Art, load: Load = download): Promise<Buffer | null> {
  const { instead: _, ...shown } = art;
  if (OTHER_LETTERS.test(JSON.stringify(shown))) return null;
  // Loaded only when needed: a computer it doesn't support still gets the words.
  const { default: sharp } = await import('sharp');
  const open = async (url?: string): Promise<Poster | null> => {
    try {
      if (!url) return null;
      const image = await sharp(await load(url), { limitInputPixels: 40_000_000 }).resize(400, 600, { fit: 'cover' }).removeAlpha().toColourspace('srgb').toBuffer();
      return { image, color: mainColor(await sharp(image).resize(40, 60).raw().toBuffer()) };
    } catch {
      return null;
    }
  };
  const small = (poster: Poster | null, width: number, height: number) =>
    (poster ? sharp(poster.image).resize(width, height) : sharp({ create: { width, height, channels: 3, background: '#2a384a' } }))
      .ensureAlpha().composite([{ input: box(width, height, 16, '#fff'), blend: 'dest-in' }]).png().toBuffer();
  const d = new Drawing(sharp, art.rtl);

  if (art.kind === 'title') {
    const poster = await open(art.poster);
    if (!poster) return null;
    const top = 660;
    const behind = await sharp(poster.image).resize(WIDTH, top, { fit: 'cover' }).blur(28).modulate({ brightness: 0.6 }).toBuffer();
    d.put(await small(poster, 400, 600), 300, 30, 400);
    const { lines, step } = await d.fit(art.title, WIDTH - 2 * EDGE, 2, { size: 72, bold: true });
    let y = top + 34;
    for (const line of lines) { d.putLine(line, EDGE, y); y += step; }
    if (art.facts) {
      const facts = await d.fit(art.facts, WIDTH - 2 * EDGE, 1, { size: 40, color: '#e4ebf1' });
      d.putLine(facts.lines[0]!, EDGE, y + 10);
      y += 62;
    }
    let x = EDGE;
    y += 26;
    const chips = [...(art.rating ? [{ text: art.rating, star: true }] : []), ...(art.length ? [{ text: art.length, star: false }] : [])];
    for (const { text, star } of chips) {
      const line = await d.line(text, { size: 40, bold: true, color: star ? '#1d1503' : '#ffffff' });
      const width = line.width - line.pad + 48 + (star ? 52 : 0);
      d.put(box(width, 76, 18, star ? '#f2c94c' : 'rgba(255,255,255,0.2)'), x, y, width);
      if (star) d.put(svg(40, 40, '<path fill="#1d1503" d="M20 2l5.500 11.800 12.900 1.600-9.500 8.900 2.400 12.800L20 30.800 8.700 37.100l2.400-12.800L1.600 15.400l12.900-1.600z"/>'), x + 20, y + 18, 40);
      d.putLine(line, x + 24 + (star ? 46 : 0), y + 16);
      x += width + 18;
    }
    const height = y + (chips.length ? 76 : -26) + 38;
    const base = await sharp({ create: { width: WIDTH, height: Math.round(height), channels: 3, background: css(poster.color) } }).composite([{ input: behind, left: 0, top: 0 }]).png().toBuffer();
    return d.finish(height, base);
  }

  if (art.kind === 'ideas') {
    // Telegram shows a square picture larger than a tall one, so the banners go two by two.
    const gap = 16;
    const half = (WIDTH - 3 * gap) / 2;
    const banner = async (item: (typeof art.items)[number], width: number, height: number): Promise<Buffer | null> => {
      try {
        if (item.banner) return await sharp(await load(item.banner), { limitInputPixels: 40_000_000 }).resize(width, height, { fit: 'cover', position: 'attention' }).removeAlpha().toColourspace('srgb').png().toBuffer();
      } catch { /* The poster will do. */ }
      const poster = await open(item.poster);
      if (!poster) return null;
      const high = height - 40;
      const wide = Math.round((high * 2) / 3);
      return sharp(await sharp(poster.image).resize(width, height, { fit: 'cover' }).blur(20).modulate({ brightness: 0.6 }).toBuffer())
        .composite([{ input: await small(poster, wide, high), left: art.rtl ? 20 : width - wide - 20, top: 20 }]).png().toBuffer();
    };
    // With an odd number, the best one gets a whole row.
    const odd = art.items.length % 2;
    const places = art.items.map((item, i) => {
      const whole = i === 0 && odd === 1;
      return { item, width: whole ? WIDTH - 2 * gap : half, height: whole ? 340 : 268, x: whole || (i + odd) % 2 === 0 ? gap : 2 * gap + half };
    });
    const banners = await Promise.all(places.map((p) => banner(p.item, p.width, p.height)));
    if (!banners.some(Boolean)) return null;
    let y = gap;
    if (art.heading) {
      const { lines, step } = await d.fit(art.heading, WIDTH - 4 * gap, 1, { size: 60, bold: true });
      for (const line of lines) { d.putLine(line, 2 * gap, y + 4); y += step; }
      y += 24;
    }
    for (const [i, { item, width, height, x }] of places.entries()) {
      const shade = svg(width, height, '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0.2" stop-color="#05090d" stop-opacity="0"/><stop offset="0.62" stop-color="#05090d" stop-opacity="0.72"/><stop offset="1" stop-color="#05090d" stop-opacity="0.92"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>');
      const tile = await (banners[i] ? sharp(banners[i]) : sharp({ create: { width, height, channels: 3, background: '#2a384a' } })).ensureAlpha()
        .composite([{ input: shade }, { input: box(width, height, 20, '#fff'), blend: 'dest-in' }]).png().toBuffer();
      d.put(tile, x, y, width);
      d.put(svg(68, 68, `<circle cx="34" cy="34" r="32" fill="${ACCENT}" stroke="${BACK}" stroke-width="4"/>`), x + 12, y + 12, 68);
      const number = await d.line(String(i + 1), { size: 42, bold: true, color: BACK });
      d.putLine(number, x + 46 - (number.width - number.pad) / 2, y + 46 - number.height / 2);
      const { lines, step } = await d.fit(item.title, width - 40, 2, { size: width > half ? 60 : 46, bold: true });
      const note = item.note ? await d.fit(item.note, width - 40, 1, { size: 34, color: '#e4ebf1' }) : null;
      let at = y + height - 16 - lines.length * step - (note ? 44 : 0);
      for (const line of lines) { d.putLine(line, x + 20, at); at += step; }
      if (note) d.putLine(note.lines[0]!, x + 20, at);
      // The next one starts a new row, unless it goes beside this one.
      if (x > gap || width > half) y += height + gap;
    }
    return d.finish(y - gap + CLOCK);
  }

  const posters = await Promise.all(art.items.map((item) => open(item.poster)));
  let y = EDGE;
  if (art.heading) {
    const { lines, step } = await d.fit(art.heading, WIDTH - 2 * EDGE, 2, { size: 64, bold: true });
    for (const line of lines) { d.putLine(line, EDGE, y); y += step; }
    y += 28;
  }

  for (const [i, item] of art.items.entries()) {
    const start = EDGE + 200;
    const width = WIDTH - start - EDGE;
    d.put(await small(posters[i]!, 168, 252), EDGE, y, 168);
    const percent = await d.line(`${item.percent}%`, { size: 64, bold: true });
    const { lines, step } = await d.fit(item.title, width - percent.width - 20, 2, { size: 46, bold: true });
    const notes = await Promise.all(item.notes.map((note) => d.fit(note, width, 1, { size: 36, color: '#c6d2dd' })));
    let at = y + Math.max(0, (252 - Math.max(lines.length * step, 70) - 52 - notes.length * 48) / 2);
    const end = at + Math.max(lines.length * step, 70);
    for (const line of lines) { d.putLine(line, start, at + (lines.length === 1 ? 14 : 0)); at += step; }
    d.putLine(percent, EDGE, end - 72, true);
    d.put(box(width, 26, 13, '#2c3c4d'), start, end + 8, width);
    const done = Math.round((width * Math.min(Math.max(item.percent, 0), 100)) / 100);
    if (done > 0) d.put(box(Math.max(done, 26), 26, 13, item.paused ? '#9fb0c0' : ACCENT), start, end + 8, Math.max(done, 26));
    notes.forEach((note, n) => d.putLine(note.lines[0]!, start, end + 50 + n * 48));
    y += 252 + 40;
  }
  return d.finish(y - 40 + CLOCK);
}

const recent = new Map<string, Buffer>();

/** The same, but remembered for when someone comes back to it. Never fails. */
export async function paint(art: Art, log: (message: string) => void): Promise<Buffer | null> {
  const { instead: _, ...shown } = art;
  const key = JSON.stringify(shown);
  const known = recent.get(key);
  if (known) return known;
  const made = await draw(art).catch((error: Error) => { log(`Could not draw a picture: ${error.message}`); return null; });
  if (made) {
    recent.set(key, made);
    if (recent.size > KEEP) recent.delete(recent.keys().next().value!);
  }
  return made;
}
