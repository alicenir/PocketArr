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
interface Film { title: string; poster?: string | undefined; banner?: string | undefined; logo?: string | undefined }
interface Line { input: Buffer; width: number; height: number; pad: number; rtl: boolean }
interface Words { size: number; bold?: boolean; color?: string }

// The Docker image has no fonts, so this one comes along. It has Latin, Cyrillic, Hebrew and Arabic letters.
const font = (name: string) => fileURLToPath(import.meta.resolve(`@expo-google-fonts/rubik/${name}/Rubik_${name}.ttf`));
const OTHER_LETTERS = /[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Common}\p{Script=Inherited}]/u;
const TRANSLATED = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Cyrillic}]/u;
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

/** From very light to very dark skin. Some wood and sand looks the same, which does no harm. */
const isSkin = (r: number, g: number, b: number) => r > 48 && g >= b * 0.95 && r > g * 1.06 && r < g * 2.1 && r < b * 3.2 && r - b > 12 && r - b < 130;

/** Where to cut a strip out of a picture so that the faces stay in it. */
function bestStrip(pixels: Uint8Array, width: number, whole: number, high: number): number {
  const rows = Array.from({ length: whole }, (_, y) => {
    let much = 0;
    for (let x = 0; x < width - 8; x += 4) {
      const i = (y * width + x) * 3;
      if (isSkin(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!)) much += 1;
      much += Math.min(Math.abs(pixels[i + 1]! - pixels[i + 25]!) / 60, 1);
    }
    // Lower down it is more often a hand or a table.
    return (much / (width / 4)) * Math.max(1 - (y / whole) * 1.5, 0);
  });
  let best = { top: 0, score: -1 };
  for (let top = 0; top <= (whole - high) * 0.5; top += 4) {
    // What is in the middle of the strip counts most.
    const score = rows.slice(top, top + high).reduce((sum, v, y) => sum + v * (1 - Math.abs(y / high - 0.5) * 0.9), 0);
    // Without people, a bit below the top is the safest.
    const calm = 1 - Math.abs(top / whole - 0.12);
    if (score + calm > best.score) best = { top, score: score + calm };
  }
  return best.top;
}

interface Place { width: number; height: number; free: number; badge: number; rtl: boolean }

/** Puts a title where the picture is calm and has no faces, and makes sure it can be read there. */
async function putTitle(sharp: typeof import('sharp').default, image: Buffer, title: Buffer, { width, height, free, badge, rtl }: Place): Promise<Buffer> {
  const full = await sharp(title).metadata();
  const { data: pixels } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const light = (from: Uint8Array, i: number) => 0.299 * from[i]! + 0.587 * from[i + 1]! + 0.114 * from[i + 2]!;

  const margin = 26;
  const first = rtl ? width - free : 0;
  // Looks at it piece by piece, so that a face under one end of the title counts too.
  const dislike = (wide: number, high: number, left: number, top: number) => {
    const pieces = Array.from({ length: 12 }, () => ({ sum: 0, squares: 0, skin: 0, count: 0 }));
    for (let y = top; y < top + high; y += 4) {
      for (let x = Math.max(left, 0); x < Math.min(left + wide, width); x += 4) {
        const i = (y * width + x) * 3;
        const here = light(pixels, i);
        const one = pieces[Math.min(Math.floor(((x - left) / wide) * 6), 5) + (y - top < high / 2 ? 0 : 6)]!;
        one.sum += here;
        one.squares += here * here;
        if (isSkin(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!)) one.skin++;
        one.count++;
      }
    }
    const used = pieces.filter((p) => p.count);
    const costs = used.map((p) => Math.sqrt(Math.max(p.squares / p.count - (p.sum / p.count) ** 2, 0)) + (p.skin / p.count) * 25);
    const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
    return { behind: used.reduce((a, p) => a + p.sum / p.count, 0) / used.length, cost: mean + Math.max(...costs) * 0.6 };
  };
  let spot = { left: 0, top: 0, scale: 1, behind: 0, cost: Infinity };
  for (const scale of [1, 0.85, 0.7, 0.58]) {
    const [wide, high] = [Math.round(full.width! * scale), Math.round(full.height! * scale)];
    const room = free - 2 * margin - wide;
    for (const top of [height - high - margin, Math.round((height - high) / 2), margin]) {
      for (let step = 0; step <= 16; step++) {
        const left = Math.round(first + margin + (room * step) / 16);
        if (top < 78 && (rtl ? left + wide > width - badge - 14 : left < badge + 14)) continue;
        const one = dislike(wide, high, left, top);
        const cost = one.cost + (1 - scale) * 45 + (top === margin ? 1 : 0);
        if (cost < spot.cost) spot = { left, top, scale, behind: one.behind, cost };
      }
    }
  }
  const { data: letters, info } = await sharp(title).resize(Math.round(full.width! * spot.scale), Math.round(full.height! * spot.scale)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  let total = 0; let squares = 0; let solid = 0;
  for (let i = 0; i < letters.length; i += 4) {
    if (letters[i + 3]! < 128) continue;
    const here = light(letters, i);
    total += here;
    squares += here * here;
    solid++;
  }
  const own = total / Math.max(solid, 1);
  const spread = Math.sqrt(Math.max(squares / Math.max(solid, 1) - own * own, 0));
  let bright = own > 110;
  // Letters of one colour that are hard to see become white. A logo of several colours stays as it is.
  if (spot.behind < 170 && spread < 45 && Math.abs(own - spot.behind) < (own < 150 ? 90 : 40)) {
    for (let i = 0; i < letters.length; i += 4) letters[i] = letters[i + 1] = letters[i + 2] = 255;
    bright = true;
  }
  const raw = { width: info.width, height: info.height, channels: 4 as const };
  // A soft shadow behind bright letters, a soft glow behind dark ones.
  const reach = 30;
  const glow = Buffer.from(letters);
  for (let i = 0; i < glow.length; i += 4) glow[i] = glow[i + 1] = glow[i + 2] = bright ? 0 : 255;
  const soft = await sharp(glow, { raw }).extend({ top: reach, bottom: reach, left: reach, right: reach, background: bright ? '#0000' : '#fff0' }).blur(9).png().toBuffer();
  const { data: haze, info: size } = await sharp(soft).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < haze.length; i += 4) haze[i] = Math.min(haze[i]! * 2, 225);
  const area = { left: Math.max(reach - spot.left, 0), top: Math.max(reach - spot.top, 0) };
  const at = { left: Math.max(spot.left - reach, 0), top: Math.max(spot.top - reach, 0) };
  const shade = await sharp(haze, { raw: { width: size.width, height: size.height, channels: 4 } })
    .extract({ ...area, width: Math.min(size.width - area.left, width - at.left), height: Math.min(size.height - area.top, height - at.top) }).png().toBuffer();
  return sharp(image).composite([{ input: shade, ...at }, { input: await sharp(letters, { raw }).png().toBuffer(), left: Math.max(spot.left, 0), top: spot.top }]).png().toBuffer();
}

/** Draws one screen. null when there is nothing worth showing, or it has letters the font doesn't have. */
export async function draw(art: Art, load: Load = download): Promise<Buffer | null> {
  const { instead: _, ...shown } = art;
  // A name in other letters is left out, but the rest is still worth showing.
  if (OTHER_LETTERS.test(JSON.stringify({ ...shown, about: '' }))) return null;
  // Loaded only when needed: a computer it doesn't support still gets the words.
  const { default: sharp } = await import('sharp');
  const open = async (url?: string): Promise<Buffer | null> => {
    try {
      if (!url) return null;
      return await sharp(await load(url), { limitInputPixels: 40_000_000 }).resize(400, 600, { fit: 'cover' }).removeAlpha().toColourspace('srgb').toBuffer();
    } catch {
      return null;
    }
  };
  const small = (poster: Buffer | null, width: number, height: number) =>
    (poster ? sharp(poster).resize(width, height) : sharp({ create: { width, height, channels: 3, background: '#2a384a' } }))
      .ensureAlpha().composite([{ input: box(width, height, 16, '#fff'), blend: 'dest-in' }]).png().toBuffer();
  const d = new Drawing(sharp, art.rtl);

  const banner = async (item: Film, width: number, height: number): Promise<{ image: Buffer; free: number } | null> => {
    try {
      if (item.banner) {
        const whole = await sharp(await load(item.banner), { limitInputPixels: 40_000_000 }).resize(width, Math.round((width * 9) / 16), { fit: 'cover' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
        return { image: await sharp(whole.data, { raw: whole.info }).extract({ left: 0, top: bestStrip(whole.data, width, whole.info.height, height), width, height }).png().toBuffer(), free: width };
      }
    } catch { /* The poster will do. */ }
    const poster = await open(item.poster);
    if (!poster) return null;
    const high = height - 40;
    const wide = Math.round((high * 2) / 3);
    const image = await sharp(await sharp(poster).resize(width, height, { fit: 'cover' }).blur(20).modulate({ brightness: 0.6 }).toBuffer())
      .composite([{ input: await small(poster, wide, high), left: art.rtl ? 20 : width - wide - 20, top: 20 }]).png().toBuffer();
    return { image, free: width - wide - 20 };
  };
  /** The title in its own letters, or else in ours. */
  const name = async (item: Film, width: number, height: number): Promise<Buffer> => {
    try {
      // A translated title says more than a logo in another language.
      if (item.logo && !TRANSLATED.test(item.title)) {
        const whole = await sharp(await load(item.logo), { limitInputPixels: 40_000_000 }).ensureAlpha().toColourspace('srgb').png().toBuffer();
        return await sharp(await sharp(whole).trim({ background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer()).resize(width, height, { fit: 'inside' }).png().toBuffer();
      }
    } catch { /* Our letters will do. */ }
    const { lines, step } = await d.fit(item.title, width, 2, { size: 64, bold: true });
    const wide = Math.max(...lines.map((l) => l.width));
    return sharp({ create: { width: wide, height: Math.ceil(step * lines.length + 14), channels: 4, background: '#0000' } })
      .composite(lines.map((l, i) => ({ input: l.input, left: Math.round((wide - l.width) / 2), top: Math.round(i * step) }))).png().toBuffer();
  };

  if (art.kind === 'title') {
    // As wide as the banner itself, so nothing is cut off.
    const top = Math.round((WIDTH * 9) / 16);
    const [made, poster] = await Promise.all([
      // This one is larger than the strips, so it needs a sharper picture.
      banner({ ...art, banner: art.banner?.replace(/(image\.tmdb\.org\/t\/p\/)(?:original|w780)\//, '$1w1280/') }, WIDTH, top),
      open(art.poster),
    ]);
    if (!made) return null;
    const title = await name(art, Math.round(Math.min(WIDTH * 0.5, made.free - 60)), Math.round(top * 0.34));
    const color = mainColor(await sharp(poster ?? made.image).resize(40, 60, { fit: 'cover' }).removeAlpha().raw().toBuffer());
    const { lines, step } = await d.fit(art.title, WIDTH - 2 * EDGE, 2, { size: 72, bold: true });
    let y = top + 34;
    for (const line of lines) { d.putLine(line, EDGE, y); y += step; }
    if (art.facts) {
      const facts = await d.fit(art.facts, WIDTH - 2 * EDGE, 1, { size: 40, color: '#e4ebf1' });
      d.putLine(facts.lines[0]!, EDGE, y + 10);
      y += 62;
    }
    const about = await Promise.all(art.about.filter((line) => !OTHER_LETTERS.test(line)).map((line) => d.fit(line, WIDTH - 2 * EDGE, 1, { size: 36, color: '#e4ebf1' })));
    if (about.length) y += 12;
    for (const { lines: [line] } of about) { d.putLine(line!, EDGE, y + 10); y += 50; }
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
    const height = Math.round(y + (chips.length ? 76 : -26) + 38);
    // Without a logo the title is written out below, once is enough.
    const picture = art.logo && !TRANSLATED.test(art.title) ? await putTitle(sharp, made.image, title, { width: WIDTH, height: top, free: made.free, badge: 0, rtl: art.rtl }) : made.image;
    const base = await sharp({ create: { width: WIDTH, height, channels: 3, background: css(color) } }).composite([{ input: picture, left: 0, top: 0 }]).png().toBuffer();
    return d.finish(height, base);
  }

  if (art.kind === 'ideas') {
    const gap = 12;
    const width = WIDTH - 2 * gap;
    // Telegram makes tall pictures small, so many banners are lower.
    const height = art.items.length < 4 ? 320 : 244;
    const banners = await Promise.all(art.items.map((item) => banner(item, width, height)));
    if (!banners.some(Boolean)) return null;
    let y = gap;
    if (art.heading) {
      const { lines, step } = await d.fit(art.heading, WIDTH - 4 * gap, 1, { size: 54, bold: true });
      for (const line of lines) { d.putLine(line, 2 * gap, y); y += step; }
      y += 14;
    }
    for (const [i, item] of art.items.entries()) {
      const { image, free } = banners[i] ?? { image: await sharp({ create: { width, height, channels: 3, background: '#2a384a' } }).png().toBuffer(), free: width };
      const number = await d.line(String(i + 1), { size: 38, bold: true, color: BACK });
      const note = item.note ? (await d.fit(item.note, width - 120, 1, { size: 30, bold: true })).lines[0]! : null;
      const badge = 56 + (note ? note.width - note.pad + 26 : 0);
      const title = await name(item, Math.round(Math.min(width * 0.42, free - 60)), Math.round(height * 0.44));
      const tile = await sharp(await putTitle(sharp, image, title, { width, height, free, badge: badge + 14, rtl: art.rtl })).ensureAlpha()
        .composite([{ input: box(width, height, 32, '#fff'), blend: 'dest-in' }]).png().toBuffer();
      d.put(tile, gap, y, width);
      d.put(svg(badge, 56, `<rect width="${badge}" height="56" rx="28" fill="#05090d" fill-opacity="0.62"/><circle cx="${art.rtl ? badge - 28 : 28}" cy="28" r="24" fill="${ACCENT}"/>`), gap + 14, y + 14, badge);
      d.putLine(number, gap + 42 - (number.width - number.pad) / 2, y + 42 - number.height / 2);
      if (note) d.putLine(note, gap + 14 + 62, y + 42 - note.height / 2);
      y += height + gap;
    }
    return d.finish(y);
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
