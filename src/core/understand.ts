import type { Kind } from '../library/types.ts';

/** What someone meant with a sentence such as "get me season 2 of Severance in 4K". */
export interface Meaning {
  title: string;
  kind: Kind | null;
  seasons: number[];
  quality: string | null;
}

export type Talk = 'help' | 'queue' | 'requests' | 'quality' | 'language' | 'link';

/** Whole messages that are not a title, in every language at once: families mix them. */
const PHRASES: Record<Talk, string[]> = {
  help: ['hi', 'hello', 'hey', 'thanks', 'thank you', 'good morning', 'what can you do',
    'עזרה', 'היי', 'הי', 'שלום', 'תודה', 'תודה רבה', 'בוקר טוב', 'מה אתה יודע לעשות',
    'مساعدة', 'مرحبا', 'السلام عليكم', 'شكرا', 'помощь', 'привет', 'спасибо', 'здравствуйте', 'ayuda', 'hola', 'gracias', 'buenos días'],
  queue: ['whats downloading', 'what is downloading', 'downloads', 'מה יורד', 'הורדות', 'מה בהורדה', 'التنزيلات', 'загрузки', 'что скачивается', 'descargas', 'qué se está descargando'],
  requests: ['my requests', 'בקשות', 'הבקשות שלי', 'طلباتي', 'мои запросы', 'запросы', 'mis peticiones', 'peticiones'],
  quality: ['my quality', 'איכות', 'الجودة', 'качество', 'calidad'],
  language: ['שפה', 'اللغة', 'язык', 'idioma'],
  link: ['קישור', 'ربط', 'связать', 'vincular'],
};

const plain = (s: string) => s.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();

const TALK = new Map(Object.entries(PHRASES).flatMap(([talk, list]) => list.map((p) => [plain(p), talk as Talk] as const)));
export const smallTalk = (text: string): Talk | null => TALK.get(plain(text)) ?? null;

export const sameTitle = (a: string, b: string): boolean => plain(a) !== '' && plain(a) === plain(b);

// \b only knows Latin letters, so mark word borders ourselves.
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
const re = (source: string, flags = 'iu') => new RegExp(source, flags);

const VERBS = '(?:get|find|add|download|grab|request|search for|look for|watch|see)';
const ASK = [
  `(?:can|could|would|will) (?:you|we|i) (?:please )?${VERBS}(?: me| us)?`,
  `(?:i|we)(?:'d| would) (?:like|love)(?: to)?(?: ${VERBS})?`,
  `(?:i|we) (?:want|need)(?: to)?(?: ${VERBS})?`,
  `(?:do you|do we) have`,
  `${VERBS}(?: me| us)?`,
  '(?:אני |אנחנו )?(?:רוצה|רוצים|רוצות)(?: לראות| להוריד| להוסיף| את)*',
  '(?:אפשר|תוכל|תוכלי)(?: בבקשה)?(?: לראות| להוריד| להוסיף| לקבל| את)*',
  '(?:תוריד|תורידי|תביא|תביאי|תמצא|תמצאי|תוסיף|תוסיפי|תחפש|תחפשי|חפש|יש)(?: לי| לנו)?(?: את)?',
  '(?:أريد|اريد|نريد)(?: أن)?(?: أشاهد| مشاهدة| نشاهد| تنزيل)?', '(?:ابحث عن|حمل|حمّل|نزل|نزّل|أضف|اضف|هل يوجد)(?: لي)?',
  '(?:я )?(?:хочу|хотим)(?: посмотреть| скачать)?', '(?:найди|найдите|скачай|скачайте|добавь|добавьте|есть)(?: мне| нам)?',
  '(?:quiero|queremos|quisiera)(?: ver| descargar)?', '(?:puedes )?(?:busca|buscar|descarga|descargar|añade|añadir|agrega|pon|tienes)(?:me|nos)?',
].join('|');
const POLITE = 'please|hey|hi|hello|thanks|thank you|בבקשה|היי|תודה|من فضلك|لو سمحت|пожалуйста|привет|спасибо|por favor|hola|gracias';
const MOVIE = 'movies?|films?|הסרט|סרט|الفيلم|فيلم|фильм|кино|película|pelicula|peli';
const SERIES = 'tv shows?|tv series|shows?|series|הסדרה|סדרה|סדרת|المسلسل|مسلسل|сериал|serie';
const SEASON = 'seasons?|עונות|עונה|المواسم|الموسم|موسم|сезоны|сезона|сезон|temporadas?';
const OF = '(?:\\s*(?:of|from|של|من|из|сериала|de))?';
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, ראשונה: 1, שנייה: 2, שניה: 2, שלישית: 3, רביעית: 4, חמישית: 5,
  الأول: 1, الثاني: 2, الثالث: 3, الرابع: 4, الخامس: 5, первый: 1, второй: 2, третий: 3, четвертый: 4, четвёртый: 4, пятый: 5,
  primera: 1, segunda: 2, tercera: 3, cuarta: 4, quinta: 5,
};
const ORDINAL = Object.keys(ORDINALS).join('|');

const QUALITY = re(`(?:${START}(?:in|at|באיכות|איכות|بجودة|в качестве|в|en calidad|en)\\s+|${START}ב-?\\s?|${START})(4k|uhd|ultra ?hd|2160p|1080p|full ?hd|720p)${END}(?:\\s*(?:quality|calidad))?`);
const ALL = re(`${START}(?:all (?:the |of the )?seasons|every season|כל העונות|كل المواسم|جميع المواسم|все сезоны|todas las temporadas)${END}${OF}${END}`);
const NUMBERS = `(\\d{1,2})(?:\\s*(-|–|to|עד|إلى|до|a)\\s*(\\d{1,2}))?((?:\\s*(?:,|&|and|ו-?|و|и|y)\\s*\\d{1,2})*)`;
const BY_NUMBER = re(`${START}(?:the )?(?:${SEASON})\\s*${NUMBERS}${END}${OF}${END}`);
const SHORT = re(`${START}s(\\d{1,2})${END}`);
const NUMBER_FIRST = re(`${START}(?:the )?(\\d{1,2})(?:st|nd|rd|th|-?й)?\\s+(?:${SEASON})${END}${OF}${END}`);
const ORDINAL_FIRST = re(`${START}(?:the |la )?(${ORDINAL})\\s+(?:${SEASON})${END}${OF}${END}`);
const ORDINAL_LAST = re(`${START}(?:ה)?(?:${SEASON})\\s+ה?(${ORDINAL})${END}${OF}${END}`);
const kindAt = (words: string) => [re(`^(?:the |a |an |some |la |el |una )?(?:${words})(?: called| named| בשם| llamada)?\\s+(?=\\S)`), re(`\\s+(?:the )?(?:${words})$`)];
const KINDS: [Kind, RegExp[]][] = [['series', kindAt(SERIES)], ['movie', kindAt(MOVIE)]];

/** Reads a request without any AI. The title may be wrong, so callers compare it with real results. */
export function understand(text: string): Meaning {
  let rest = text.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().replace(/[?!.\s]+$/, '');
  const meaning: Meaning = { title: '', kind: null, seasons: [], quality: null };
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const found = pattern.exec(rest);
    // Never let a hint eat the whole message: then it was the title.
    if (!found || !(rest.slice(0, found.index) + rest.slice(found.index + found[0].length)).trim()) return null;
    rest = `${rest.slice(0, found.index)} ${rest.slice(found.index + found[0].length)}`.replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
    return found;
  };
  const politeStart = re(`^(?:${POLITE})${END}[\\s,]*`);
  const politeEnd = re(`[\\s,]*${START}(?:${POLITE})$`);

  while (take(politeEnd));
  meaning.quality = take(QUALITY)?.[1] ?? null;

  if (take(ALL)) meaning.kind = 'series';
  let found = take(BY_NUMBER);
  if (found) {
    const first = Number(found[1]);
    const last = Math.min(Number(found[3] ?? first), first + 60);
    const more = (found[4]?.match(/\d+/g) ?? []).map(Number);
    meaning.seasons = [...Array.from({ length: Math.max(last - first, 0) + 1 }, (_, i) => first + i), ...more];
  } else if ((found = take(SHORT) ?? take(NUMBER_FIRST))) {
    meaning.seasons = [Number(found[1])];
  } else if ((found = take(ORDINAL_FIRST) ?? take(ORDINAL_LAST))) {
    meaning.seasons = [ORDINALS[found[1]!.toLowerCase()]!];
  }
  if (meaning.seasons.length) meaning.kind = 'series';

  while (take(politeStart));
  // Once only: "get me Get Out" asks for "Get Out".
  take(re(`^(?:${ASK})${END}\\s*`));
  while (take(politeStart));
  for (const [kind, patterns] of KINDS) {
    if (patterns.some((p) => take(p))) {
      meaning.kind ??= kind;
      break;
    }
  }
  meaning.title = rest.replace(/^["'“”„«\s]+(?=.*["'“”»]$)|["“”»\s]+$/g, '').trim() || text.trim();
  return meaning;
}
