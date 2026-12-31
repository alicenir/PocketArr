import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { toMessage, slashCommands } from '../src/adapters/discord.ts';
import sharp from 'sharp';
import { collage, draw } from '../src/adapters/collage.ts';
import { Ai } from '../src/core/ai.ts';
import { smallTalk, understand } from '../src/core/understand.ts';
import { languages, pickLanguage } from '../src/lang/index.ts';
import { Person, serve, world } from './fakes.ts';

type World = Awaited<ReturnType<typeof world>>;

describe('languages', () => {
  const flat = (o: object, at = ''): [string, string][] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v] as [string, string]] : flat(v, `${at}${k}.`)));
  const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  const english = new Map(flat(languages.en!));

  for (const [code, strings] of Object.entries(languages)) {
    it(`${code} is complete and fits the apps`, () => {
      const all = flat(strings);
      assert.equal(all.length, english.size);
      for (const [key, value] of all) {
        assert.ok(value.trim(), `${code}.${key} is empty`);
        assert.deepEqual(holes(value), holes(english.get(key)!), `${code}.${key}`);
        if (code !== 'en' && !['languageName'].includes(key)) assert.notEqual(value, english.get(key), `${code}.${key} is not translated`);
        if (key.startsWith('commands.') || key.startsWith('moreCommands.')) assert.ok(value.length <= 100, `${code}.${key} is too long`);
      }
    });
  }

  it('finds the closest language', () => {
    assert.deepEqual([pickLanguage(null, 'es-ES'), pickLanguage('he', 'ru'), pickLanguage('pt-BR'), pickLanguage(undefined, 'pt', 'ar')], ['es', 'he', 'en', 'ar']);
    assert.ok(slashCommands().length > 10);
  });

  it('speaks the language of the app, and changes it on request', async () => {
    const w = await world();
    const code = /Code: (\w+)/.exec(await w.admin.send('/invite Dana'))![1]!;
    const dana = new Person(w.engine, 'd', 'telegram', { lang: 'he' });
    assert.match(await dana.send(code), /היי Dana/);
    await dana.send('/language');
    assert.match(await dana.press('Русский'), /по-русски/);
    assert.match(await dana.send('/help'), /Найти|найти/);
    // Alerts use the person's own language too.
    await w.admin.act('cfg:approval');
    w.store.setQuality(2, 'movie', { id: 1, name: 'HD-1080p' });
    await dana.send('/movie Dune');
    await dana.press('Запросить');
    const sent: string[] = [];
    w.engine.outbox.apps.set('telegram', async (_to, view) => { sent.push(view.text); });
    w.radarr.state.movies[0].hasFile = true;
    await w.engine.requests.check();
    await w.engine.outbox.flush();
    assert.deepEqual(sent, ['🍿 Dune (2021): можно смотреть!']);
    toMessage(dana.view!);
    await w.close();
  });
});

describe('plain words', () => {
  const cases: [string, Partial<ReturnType<typeof understand>>][] = [
    ['can you get me season 2 of Severance in 4K please?', { title: 'Severance', kind: 'series', seasons: [2], quality: '4K' }],
    ['I want to watch the movie Dune', { title: 'Dune', kind: 'movie' }],
    ['please get me Get Out', { title: 'Get Out', kind: null }],
    ['Severance seasons 1-3', { title: 'Severance', seasons: [1, 2, 3] }],
    ['Severance s02', { title: 'Severance', seasons: [2] }],
    ['the second season of Severance', { title: 'Severance', seasons: [2] }],
    ['all seasons of Severance', { title: 'Severance', kind: 'series', seasons: [] }],
    ['Dune movie 1080p', { title: 'Dune', kind: 'movie', quality: '1080p' }],
    ['add seasons 1, 2 and 4 of The Wire', { title: 'The Wire', seasons: [1, 2, 4] }],
    ["Ocean's Eleven", { title: "Ocean's Eleven", kind: null, seasons: [], quality: null }],
    ['Season of the Witch', { title: 'Season of the Witch', seasons: [] }],
    ['1917', { title: '1917' }],
    ['4K', { title: '4K' }],
    ['אני רוצה לראות את הסרט חולית', { title: 'חולית', kind: 'movie' }],
    ['תוריד לי עונה 2 של Severance ב-4K בבקשה', { title: 'Severance', kind: 'series', seasons: [2], quality: '4K' }],
    ['תביא את העונה השנייה של Severance', { title: 'Severance', seasons: [2] }],
    ['סדרה פאודה', { title: 'פאודה', kind: 'series' }],
    ['עונות 1 עד 3 של פאודה באיכות 1080p', { title: 'פאודה', seasons: [1, 2, 3], quality: '1080p' }],
    ['أريد مشاهدة فيلم Dune بجودة 4K', { title: 'Dune', kind: 'movie', quality: '4K' }],
    ['الموسم 2 من Severance', { title: 'Severance', seasons: [2] }],
    ['хочу посмотреть 2 сезон Severance в 4K', { title: 'Severance', seasons: [2], quality: '4K' }],
    ['найди фильм Дюна, пожалуйста', { title: 'Дюна', kind: 'movie' }],
    ['quiero ver la película Dune en 1080p por favor', { title: 'Dune', kind: 'movie', quality: '1080p' }],
    ['temporada 2 de Severance', { title: 'Severance', seasons: [2] }],
  ];
  for (const [text, expected] of cases) {
    it(text, () => {
      const got = understand(text);
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map((k) => [k, got[k as keyof typeof got]])), expected);
    });
  }
  it('knows greetings and questions', () => {
    assert.deepEqual([smallTalk('Thanks!'), smallTalk("what's downloading?"), smallTalk('הבקשות שלי'), smallTalk('Dune')], ['help', 'queue', 'requests', null]);
  });
});

describe('plain words in a conversation', () => {
  let w: World;
  beforeEach(async () => { w = await world(); });
  afterEach(() => w.close());

  it('fills in season and quality', async () => {
    await w.admin.send('get me season 2 of Severance in 2160p please');
    assert.equal(w.admin.view!.title, '📺 Severance (2022)');
    assert.ok(w.admin.labels().includes('📋 Seasons: 2'));
    await w.admin.press('Request');
    assert.deepEqual(w.sonarr.state.series[0].seasons.map((s: any) => s.monitored), [false, false, true]);
    assert.equal(w.sonarr.state.series[0].qualityProfileId, 6);
  });

  it('prefers a title written exactly', async () => {
    await w.admin.send('dune 1984');
    assert.match(await w.admin.send('Long Show'), /Long Show overview/);
    assert.equal(w.admin.view!.title, '📺 Long Show (2022)');
  });

  it('works in a group with /ask only', async () => {
    const group = { isPrivate: false, chatId: 'g' };
    await w.admin.send('get me Dune', group);
    assert.equal(w.admin.reply, null);
    await w.admin.send('/ask get me Dune', group);
    assert.equal(w.admin.view!.title, '🎬 Dune (2021)');
  });

  it('answers questions and unknown sentences', async () => {
    assert.match(await w.admin.send('מה יורד?'), /75%/);
    assert.match(await w.admin.send('blah blah nothing here'), /found nothing/);
  });
});

describe('the picture of posters', () => {
  const red = () => sharp({ create: { width: 500, height: 750, channels: 3, background: '#f00' } }).jpeg().toBuffer();

  it('fits every number of ideas, and survives missing posters', async () => {
    for (const [n, width, height] of [[1, 264, 384], [4, 1020, 384], [5, 768, 756], [10, 1272, 756]] as const) {
      const made = await draw(Array.from({ length: n }, (_, i) => (i === 1 ? undefined : `p${i}`)), red);
      const { format, ...size } = await sharp(made!).metadata();
      assert.deepEqual([format, size.width, size.height], ['jpeg', width, height]);
    }
    assert.ok(await draw(['good', 'bad'], async (url) => (url === 'bad' ? Buffer.from('<html>') : red())));
  });

  it('is left out when no poster can be loaded', async () => {
    assert.equal(await draw(['a', undefined], async () => { throw new Error('404'); }), null);
    assert.equal(await collage(['http://127.0.0.1:1/x.jpg', 'file:///etc/passwd']), null);
  });
});

describe('the optional AI', () => {
  let api: Awaited<ReturnType<typeof serve>>;
  let w: World;
  let answer: () => unknown;
  const said = (value: object, stop_reason = 'end_turn') => ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason, content: [{ type: 'text', text: JSON.stringify(value) }], usage: { input_tokens: 1, output_tokens: 1 } });
  const nothing = { intent: 'find', title: '', kind: 'unknown', seasons: [], quality: '' };

  beforeEach(async () => {
    api = await serve(() => answer());
    const logs: string[] = [];
    w = await world({ engine: { ai: new Ai({ vendor: 'claude', apiKey: 'ai-key', model: 'claude-opus-5-6', baseURL: api.url }, (m) => logs.push(m)) } });
  });
  afterEach(async () => { await w.close(); await api.close(); });

  it('is asked only when the words are not a title, and gets only the words', async () => {
    answer = () => said({ ...nothing, title: 'Dune', kind: 'movie', quality: '4K' });
    await w.admin.send("Ocean's Eleven");
    assert.equal(api.calls.length, 0);
    await w.admin.send('that desert one with the big worms');
    assert.equal(w.admin.view!.title, '🎬 Dune (2021)');
    assert.ok(w.admin.labels().includes('🎞 Ultra-HD 2160p'));
    const { body } = api.calls[0]!;
    assert.deepEqual(body.messages, [{ role: 'user', content: 'that desert one with the big worms' }]);
    assert.ok(!JSON.stringify(body).includes('App name'));
    assert.deepEqual([body.model, body.output_config.effort, body.fallbacks], ['claude-opus-5-6', 'low', 'default']);
  });

  it('falls back to the fixed rules when it fails, refuses or talks nonsense', async () => {
    for (const bad of [() => { throw new Error('400'); }, () => said(nothing, 'refusal'), () => said({ x: 1 }), () => said({ ...nothing, title: 'Zzzz' })]) {
      answer = bad;
      await w.admin.send('get me the movie Dune');
      assert.equal(w.admin.view!.title, '🎬 Dune (2021)');
    }
  });

  it('suggests titles it can really add, and keeps the list open', async () => {
    const idea = (title: string, year: number, kind = 'movie') => ({ title, year, kind });
    answer = () => said({ ...nothing, intent: 'suggest', quality: '4K', ideas: [idea('Dune', 1984), idea('Made Up', 1999), idea("Ocean's Eleven", 2001), idea('Dune', 1984), idea('Severance', 2022, 'series')] });
    await w.admin.send('give me five best heist movies list');
    assert.deepEqual(w.admin.labels(), ['🎬 Dune (1984)', "🎬 Ocean's Eleven (2001)", '📺 Severance (2022)', '🎲 Other ideas', '✖ Cancel']);
    assert.equal(w.admin.view!.posters!.length, 3);
    assert.deepEqual(w.admin.view!.buttons!.flat().map((b) => b.number), [1, 2, 3, undefined, undefined]);
    await w.admin.press("Ocean's Eleven");
    assert.match(w.admin.view!.text, /A heist/);
    assert.ok(w.admin.labels().includes('🎞 Ultra-HD 2160p'));
    const add = w.admin.actionOf('Request');
    await w.admin.act(add);
    assert.match(w.admin.view!.text, /was added/);
    assert.ok(w.admin.view!.photo);
    assert.deepEqual(w.radarr.state.movies.map((m: any) => [m.title, m.qualityProfileId]), [["Ocean's Eleven", 2]]);
    const back = w.admin.actionOf('Back to the list');
    await w.admin.act(add);
    assert.equal(w.radarr.state.movies.length, 1);
    await w.admin.act(back);
    assert.ok(w.admin.labels().includes("⏳ Ocean's Eleven (2001)"));
    await w.admin.press('Dune (1984)');
    await w.admin.press('Back to the list');
    await w.admin.press('Severance');
    await w.admin.press('Request');
    assert.equal(w.sonarr.state.series.length, 1);
  });

  it('gives ideas in a channel when it is asked there, and stays out of other talk', async () => {
    answer = () => said({ ...nothing, intent: 'suggest', heading: 'Sand', ideas: [{ title: 'Dune', year: 2021, kind: 'movie' }] });
    const dana = await w.join('Dana', '', 'discord');
    const words = 'recommend me a good movie';
    assert.equal(await dana.send(words, { isPrivate: false }), '');
    assert.equal(dana.reply, null);
    await dana.send(words, { isPrivate: false, toBot: true });
    assert.deepEqual(dana.labels(), ['🎬 Dune (2021)', '🎲 Other ideas', '✖ Cancel']);
  });

  it('lists ideas by name with their trailers, and goes from one idea to the next', async () => {
    const idea = (title: string, year: number) => ({ title, year, kind: 'movie' });
    answer = () => said({ ...nothing, intent: 'suggest', heading: 'Sand', quality: '4K', ideas: [idea('Dune', 2021), idea('Dune', 1984), idea("Ocean's Eleven", 2001)] });
    await w.admin.send('something with sand');
    const art = w.admin.view!.art!;
    assert.ok(art.kind === 'ideas');
    // Two of the same name get their year. Only one of the three has a trailer.
    assert.deepEqual(art.instead.buttons!.map((row) => row.map((b) => b.url ?? b.label)), [['Dune (2021)', 'https://www.youtube.com/watch?v=abc'], ['Dune (1984)'], ["Ocean's Eleven"], ['Other ideas', 'Cancel']]);
    assert.deepEqual(art.items.map((i) => i.story), ['Spice & <sand>.', 'The older one.', 'A heist.']);
    // Discord keeps a row for each of them.
    const rows = (view: any) => JSON.parse(JSON.stringify(toMessage(view))).components[0].components.filter((c: any) => c.type === 1).map((row: any) => row.components.map((b: any) => b.label));
    assert.deepEqual(rows({ ...w.admin.view!, ...art.instead }), [['Dune (2021)', 'Watch Trailer'], ['Dune (1984)'], ["Ocean's Eleven"], ['Other ideas', 'Cancel']]);

    const turns = () => w.admin.labels().filter((label) => /Previous|Next/.test(label));
    await w.admin.act(art.instead.buttons![0]![0]!.action!);
    assert.deepEqual(turns(), ['Next ▶']);
    await w.admin.press('Next');
    assert.equal(w.admin.view!.title, '🎬 Dune (1984)');
    assert.deepEqual(turns(), ['◀ Previous', 'Next ▶']);
    assert.deepEqual(rows({ ...w.admin.view!, title: '', text: '' }), [['Request Movie', 'More Info'], ['Previous', 'Next'], ['Quality: Ultra-HD 2160p', 'Back to the list', 'Cancel']]);
    await w.admin.press('Next');
    assert.equal(w.admin.view!.title, "🎬 Ocean's Eleven (2001)");
    assert.deepEqual(turns(), ['◀ Previous']);
    await w.admin.press('Previous');
    assert.equal(w.admin.view!.title, '🎬 Dune (1984)');
    // Something that is asked for shows that in the list.
    await w.admin.press('Request');
    await w.admin.press('Back to the list');
    const after = w.admin.view!.art!;
    assert.ok(after.kind === 'ideas');
    assert.deepEqual(after.items.map((i) => i.state), [undefined, { text: 'On its way', tone: 'waiting' }, undefined]);
    // A search has no ideas to go through.
    await w.admin.send('/movie dune');
    assert.equal(w.admin.view!.title, '🎬 Dune (2021)');
    assert.deepEqual(turns(), []);
  });

  it('looks up what a search leaves out of the ideas, and does without it when that fails', async () => {
    const item = (key: number, title: string) => ({ kind: 'movie' as const, key, title, year: 2000, overview: '', inLibrary: false, available: false, seasons: [], complete: false });
    const asked: number[] = [];
    const library = {
      kinds: () => ['movie'], qualities: async () => [], queue: async () => [],
      search: async (_: string, term: string) => (term === 'One' ? [item(1, term)] : term === 'Two' ? [item(2, term)] : []),
      get: async (_: string, key: number) => { asked.push(key); if (key === 2) throw new Error('down'); return { ...item(1, 'One'), runtime: 90, overview: 'A story.', trailer: 'https://trailers.example/1', complete: true }; },
    };
    const own = await world({ library: library as any, engine: { ai: new Ai({ vendor: 'claude', apiKey: 'ai-key', model: 'claude-opus-5-6', baseURL: api.url }, () => {}) } });
    try {
      answer = () => said({ ...nothing, intent: 'suggest', ideas: [{ title: 'One', year: 2000, kind: 'movie' }, { title: 'Two', year: 2000, kind: 'movie' }] });
      await own.admin.send('two good films please');
      const art = own.admin.view!.art!;
      assert.ok(art.kind === 'ideas');
      assert.deepEqual(art.items.map((i) => [i.facts, i.story]), [['2000 · 1h 30m', 'A story.'], ['2000', '']]);
      assert.deepEqual(art.instead.buttons!.slice(0, 2).map((row) => row.map((b) => b.url ?? b.label)), [['One', 'https://trailers.example/1'], ['Two']]);
      // Opening the first one doesn't ask for it again.
      asked.length = 0;
      await own.admin.act(art.instead.buttons![0]![0]!.action!);
      assert.deepEqual(asked, []);
    } finally { await own.close(); }
  });

  it('finds other ideas for the same wish, without the ones they have seen', async () => {
    const idea = (title: string, year: number) => ({ title, year, kind: 'movie' });
    answer = () => said({ ...nothing, intent: 'suggest', heading: 'Sand', ideas: [idea('Dune', 2021)] });
    await w.admin.send('something with sand');
    const art = w.admin.view!.art!;
    assert.ok(art.kind === 'ideas');
    assert.deepEqual([art.heading, art.items.map((i) => [i.title, i.facts, i.rating, i.story, i.state])], ['Sand', [['Dune', '2021 · Science Fiction, Adventure · 2h 35m', '8.0', 'Spice & <sand>.', undefined]]]);
    assert.deepEqual(art.instead.buttons!.flat().map((b) => b.label), ['Dune', 'Watch Trailer', 'Other ideas', 'Cancel']);
    const more = w.admin.actionOf('Other ideas');
    // A model may repeat itself anyway.
    answer = () => said({ ...nothing, intent: 'suggest', heading: 'Sand', ideas: [idea('Dune', 2021), idea('Dune', 1984)] });
    await w.admin.act(more);
    assert.deepEqual(w.admin.labels(), ['🎬 Dune (1984)', '🎲 Other ideas', '✖ Cancel']);
    assert.match(api.calls.at(-1)!.body.messages[0].content, /^something with sand\n\n\(Already seen: Dune \(2021\)\)$/);
    assert.match(await w.admin.press('Other ideas'), /no other ideas/);
    const dana = await w.join('Dana');
    assert.match(await dana.act(more), /too old/);
  });

  it('keeps approval for suggestions, and says so when no idea exists', async () => {
    const dana = await w.join('Dana');
    answer = () => said({ ...nothing, intent: 'suggest', ideas: [{ title: 'Dune', year: 2021, kind: 'movie' }] });
    await dana.send('something with sand');
    await dana.press('Dune');
    await dana.press('Request');
    if (dana.labels().some((l) => l.includes('HD-1080p'))) { await dana.press('HD-1080p'); await dana.press('Only this time'); }
    assert.match(dana.view!.text, /asked the admin/);
    assert.equal(w.radarr.state.movies.length, 0);
    answer = () => said({ ...nothing, intent: 'suggest', ideas: [{ title: 'Made Up', year: 1999, kind: 'movie' }] });
    assert.match(await dana.send('something else'), /couldn't find titles/);
    assert.match(await dana.send('/help'), /Want ideas/);
  });

  it('can never do more than search', async () => {
    answer = () => said({ ...nothing, intent: 'people' });
    assert.match(await w.admin.send('get me the movie Dune'), /Spice/);
  });
});
