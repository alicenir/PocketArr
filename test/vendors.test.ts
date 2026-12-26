import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readConfig } from '../src/config.ts';
import { Ai } from '../src/core/ai.ts';
import { listModels, readAi, type AiConfig } from '../src/core/vendors.ts';
import { models, probe } from '../src/page/probe.ts';
import { serve, type Call } from './fakes.ts';

const found = { intent: 'find', title: 'The Martian', kind: 'movie', seasons: [], quality: '', ideas: [] };
const said = (content: string, finish_reason = 'stop', more = {}) => ({ choices: [{ finish_reason, message: { role: 'assistant', content, ...more } }] });
const from = (env: Record<string, string>) => readAi((name) => env[name]);

describe('AI companies', () => {
  let api: Awaited<ReturnType<typeof serve>>;
  let answer: (call: Call) => unknown;
  const logs: string[] = [];
  const config = (vendor: AiConfig['vendor'], more: Partial<AiConfig> = {}): AiConfig => ({ vendor, apiKey: 'secret-key', model: 'some-model', baseURL: api.url, ...more });
  const ask = (c: AiConfig, text = 'stuck on Mars') => new Ai(c, (m) => logs.push(m)).understand(1, text);

  beforeEach(async () => { logs.length = 0; api = await serve((call) => answer(call)); });
  afterEach(() => api.close());

  it('keeps old settings working, and never mixes up keys', () => {
    assert.deepEqual(from({ ANTHROPIC_API_KEY: 'a' }), { vendor: 'claude', apiKey: 'a', model: 'claude-opus-5-6' });
    assert.deepEqual(from({ ANTHROPIC_API_KEY: 'a', AI_MODEL: 'claude-x' }), { vendor: 'claude', apiKey: 'a', model: 'claude-x' });
    const both = { ANTHROPIC_API_KEY: 'a', AI_MODEL: 'claude-x', OPENAI_API_KEY: 'o' };
    assert.deepEqual(from({ ...both, AI_VENDOR: 'openai' }), { vendor: 'openai', apiKey: 'o', model: 'gpt-6.2-sol' });
    assert.ok('missing' in from({ ...both, AI_VENDOR: 'gemini' }));
    assert.deepEqual(from({ AI_VENDOR: 'ollama', OLLAMA_URL: 'http://pc:11434/', OLLAMA_MODEL: 'm' }), { vendor: 'ollama', apiKey: '', model: 'm', baseURL: 'http://pc:11434/v1' });
    assert.ok('missing' in from({ AI_VENDOR: 'ollama', OLLAMA_URL: 'http://pc:11434' }));
    assert.ok('missing' in from({ AI_VENDOR: 'other', OTHER_AI_URL: 'pc:1234', OTHER_AI_MODEL: 'm' }));
    const env = { TELEGRAM_BOT_TOKEN: 'x', RADARR_URL: 'http://r', RADARR_API_KEY: 'k' };
    assert.equal(readConfig(env).ai, undefined);
    assert.throws(() => readConfig({ ...env, AI_VENDOR: 'nope' }), /AI_VENDOR must be one of/);
  });

  it('asks each company the way it understands', async () => {
    answer = () => said(JSON.stringify(found));
    for (const vendor of ['openai', 'gemini', 'openrouter', 'ollama', 'other'] as const) {
      api.calls.length = 0;
      assert.equal((await ask(config(vendor)) as { title: string }).title, 'The Martian', vendor);
      const { path, headers, body } = api.calls[0]!;
      assert.equal(path, '/chat/completions');
      assert.equal(headers.authorization, 'Bearer secret-key');
      assert.equal(body.model, 'some-model');
      assert.equal(body.response_format.type, 'json_schema');
      assert.equal(body.reasoning_effort, 'low');
      assert.ok(body[vendor === 'ollama' || vendor === 'other' ? 'max_tokens' : 'max_completion_tokens']);
      assert.deepEqual(body.messages[1], { role: 'user', content: 'stuck on Mars' });
    }
    await ask(config('ollama', { apiKey: '' }));
    assert.equal(api.calls.at(-1)!.headers.authorization, undefined);
  });

  it('asks more simply when a model does not know the newer options, and remembers it', async () => {
    answer = ({ body }) => { if (body.reasoning_effort) throw new Error('400'); return said(`Here you go:\n\`\`\`json\n${JSON.stringify(found)}\n\`\`\``); };
    const ai = new Ai(config('other'), (m) => logs.push(m));
    assert.ok(await ai.understand(1, 'a'));
    assert.ok(await ai.understand(1, 'b'));
    assert.equal(api.calls.length, 3);
  });

  it('leaves it to the fixed rules when something is wrong, without the key in the log', async () => {
    const wrong = [() => { throw new Error('401'); }, () => { throw new Error('500'); }, () => said('no idea'), () => said('{"intent":', 'length'), () => said('', 'stop', { refusal: 'no' }), () => ({})];
    for (const bad of wrong) { answer = bad; assert.equal(await ask(config('openai')), null); }
    assert.equal(logs.length, wrong.length);
    assert.ok(logs.every((l) => l.includes('OpenAI (some-model)') && !l.includes('secret-key')));
  });

  it('lists the models that can chat', async () => {
    answer = ({ path }) => (path === '/key' ? {} : { data: [{ id: 'models/gemini-b' }, { id: 'gemini-a' }, { id: 'gemini-embedding-2' }, { id: 'gpt-image-3' }] });
    assert.deepEqual((await listModels(config('gemini'))).map((m) => m.id), ['gemini-a', 'gemini-b']);
    answer = ({ path }) => (path === '/key' ? {} : { data: [{ id: 'x/one', name: 'One', supported_parameters: ['structured_outputs'] }, { id: 'x/two', name: 'Two', supported_parameters: [] }] });
    assert.deepEqual(await listModels(config('openrouter')), [{ id: 'x/one', label: 'One' }]);
    answer = ({ path }) => { if (path === '/key') throw new Error('401'); return { data: [] }; };
    await assert.rejects(listModels(config('openrouter')), { status: 401 });
  });

  it('tests a choice on the setup page, and says what is wrong', async () => {
    const env = { AI_VENDOR: 'other', OTHER_AI_URL: api.url, OTHER_AI_API_KEY: 'secret-key', OTHER_AI_MODEL: 'm' };
    answer = ({ path }) => (path === '/models' ? { data: [{ id: 'm' }] } : said(JSON.stringify(found)));
    assert.match((await probe('ai', env, undefined, true)).text, /The AI service works\.[\s\S]*“The Martian”/);
    api.calls.length = 0;
    assert.deepEqual(await probe('ai', env), { ok: true, text: 'Connected to the AI service. Uses m.' });
    assert.deepEqual(api.calls.map((c) => c.path), ['/models']);
    assert.deepEqual(await models({ ...env, OTHER_AI_MODEL: '' }), { models: [{ id: 'm', label: 'm' }] });
    for (const [status, text] of [[401, /doesn't accept this key/], [402, /no credit/], [404, /address or the name of the model/], [500, /error 500/]] as const) {
      answer = () => { throw new Error(String(status)); };
      const result = await probe('ai', env, undefined, true);
      assert.equal(result.ok, false);
      assert.match(result.text, text);
    }
    answer = () => said('hello');
    assert.match((await probe('ai', env, undefined, true)).text, /no usable answer/);
    assert.match((await probe('ai', { AI_VENDOR: 'openai' })).text, /key first/);
  });
});
