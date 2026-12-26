import Anthropic from '@anthropic-ai/sdk';

export interface AiConfig {
  vendor: VendorId;
  apiKey: string;
  model: string;
  /** Only for Ollama, other services, and tests. */
  baseURL?: string;
}

export interface Vendor {
  title: string;
  /** Where the common API that OpenAI started lives. Claude has its own. */
  url?: string;
  /** Names of its settings. Every vendor has its own, so a key never goes to another one. */
  key: string;
  model: string;
  address?: string;
  /** Used when none is chosen. */
  standard?: string;
  /** A few good ones. The setup page can load all of them. */
  models: [id: string, label: string][];
}

export const VENDORS = {
  claude: {
    title: 'Claude', key: 'ANTHROPIC_API_KEY', model: 'AI_MODEL', standard: 'claude-opus-5-6',
    models: [['claude-opus-5-6', 'Claude Opus 5.6'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (costs less)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (costs least)'], ['claude-fable-5-2', 'Claude Fable 5.2 (costs most)']],
  },
  openai: {
    title: 'OpenAI', url: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY', model: 'OPENAI_MODEL', standard: 'gpt-6.2-sol',
    models: [['gpt-6.2-sol', 'GPT-6.2 Sol'], ['gpt-6.1-terra', 'GPT-6.1 Terra (costs less)'], ['gpt-6-luna', 'GPT-6 Luna (costs least)'], ['gpt-6.3-astra', 'GPT-6.3 Astra (costs most)']],
  },
  gemini: {
    title: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'GEMINI_API_KEY', model: 'GEMINI_MODEL', standard: 'gemini-helium',
    models: [['gemini-helium', 'Gemini Helium'], ['gemini-4-neon', 'Gemini Neon'], ['gemini-4-carbon', 'Gemini Carbon']],
  },
  openrouter: {
    title: 'OpenRouter', url: 'https://openrouter.ai/api/v1', key: 'OPENROUTER_API_KEY', model: 'OPENROUTER_MODEL',
    models: [['anthropic/claude-sonnet-5.6', 'Claude Sonnet 5.6'], ['google/gemini-helium', 'Gemini Helium'], ['mistralai/mistral-5-flash', 'Mistral 5 Flash'], ['deepseek/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash']],
  },
  ollama: { title: 'Ollama', key: 'OLLAMA_API_KEY', model: 'OLLAMA_MODEL', address: 'OLLAMA_URL', models: [] },
  other: { title: 'the AI service', key: 'OTHER_AI_API_KEY', model: 'OTHER_AI_MODEL', address: 'OTHER_AI_URL', models: [] },
} satisfies Record<string, Vendor>;

export type VendorId = keyof typeof VENDORS;
export const vendor = (id: VendorId): Vendor => VENDORS[id];

/** What is still missing, or the settings to use. `needModel` is off when the page asks which models there are. */
export function readAi(get: (name: string) => string | undefined, needModel = true): AiConfig | { missing: string } {
  const id = get('AI_VENDOR')?.toLowerCase() || 'claude';
  if (!(id in VENDORS)) return { missing: `AI_VENDOR must be one of: ${Object.keys(VENDORS).join(', ')}` };
  const v = vendor(id as VendorId);
  const apiKey = get(v.key) ?? '';
  const address = v.address && get(v.address)?.replace(/\/+$/, '');
  if (v.address ? !address : !apiKey) return { missing: v.address ? 'Fill in the address first.' : 'Fill in the key first.' };
  if (address && (!/^https?:\/\//.test(address) || !URL.canParse(address))) return { missing: 'The address must start with http:// or https://' };
  const model = get(v.model) || v.standard;
  if (!model && needModel) return { missing: 'Choose a model first.' };
  // People paste Ollama's address without the part for programs.
  const baseURL = address && (id === 'ollama' && !address.endsWith('/v1') ? `${address}/v1` : address);
  return { vendor: id as VendorId, apiKey, model: model ?? '', ...(baseURL ? { baseURL } : {}) };
}

/** An answer with an error status. */
export class VendorError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call(config: AiConfig, path: string, body?: object): Promise<any> {
  const response = await fetch(`${config.baseURL ?? vendor(config.vendor).url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    // A model at home may first have to be loaded from disk.
    signal: AbortSignal.timeout(!body ? 10_000 : vendor(config.vendor).address ? 90_000 : 30_000),
  });
  const answer: any = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (Array.isArray(answer) ? answer[0] : answer)?.error;
    // Gemini says 400 to a wrong key. Messages about keys can repeat a part of them.
    const aboutKey = response.status === 401 || /api.?key/i.test(String(error?.message ?? ''));
    throw new VendorError(aboutKey ? 401 : response.status, `answered ${response.status}${aboutKey ? '' : `: ${String(error?.message ?? error ?? '').slice(0, 200)}`}`);
  }
  if (!answer) throw new Error('sent something that is not JSON');
  return answer;
}

const claude = (config: AiConfig, timeout: number, maxRetries: number) =>
  new Anthropic({ apiKey: config.apiKey, timeout, maxRetries, ...(config.baseURL ? { baseURL: config.baseURL } : {}) });

/** Asks one question and returns the JSON that fits `schema`, more or less: the caller has to check it. */
export type Asker = (system: string, words: string, schema: object) => Promise<unknown>;

export function asker(config: AiConfig): Asker {
  if (config.vendor === 'claude') {
    const client = claude(config, 20_000, 1);
    // Models of the 4.5 generation don't know effort.
    const effort = /-4-5\b/.test(config.model) ? {} : { effort: 'low' as const };
    return async (system, words, schema) => {
      const response = await client.beta.messages.create({
        model: config.model,
        max_tokens: 3000,
        betas: ['server-side-fallback-2026-07-01'],
        // If the model declines, Anthropic lets another one answer in the same call, where it can.
        fallbacks: 'default',
        output_config: { ...effort, format: { type: 'json_schema', schema: schema as Record<string, unknown> } },
        system,
        messages: [{ role: 'user', content: words }],
      });
      if (response.stop_reason !== 'end_turn') throw new Error(`stopped with ${response.stop_reason}`);
      return JSON.parse(response.content.findLast((block) => block.type === 'text')?.text ?? '');
    };
  }

  /** Set once a model turns out not to know the newer options. */
  let simple = false;
  return async (system, words, schema) => {
    const ask = () => call(config, '/chat/completions', {
      model: config.model,
      messages: [{ role: 'system', content: `${system}\n\nAnswer only with JSON that fits this schema:\n${JSON.stringify(schema)}` }, { role: 'user', content: words }],
      ...(simple ? {} : {
        [vendor(config.vendor).address ? 'max_tokens' : 'max_completion_tokens']: 4000,
        reasoning_effort: 'low',
        response_format: { type: 'json_schema', json_schema: { name: 'request', strict: true, schema } },
      }),
    });
    let answer: any;
    try {
      answer = await ask();
    } catch (error) {
      if (simple || !(error instanceof VendorError) || (error.status !== 400 && error.status !== 422)) throw error;
      simple = true;
      try { answer = await ask(); } catch (second) { simple = false; throw second; }
    }
    const choice = answer.choices?.[0];
    if (choice?.message?.refusal) throw new Error('declined to answer');
    if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new Error(`stopped with ${choice.finish_reason}`);
    const text = String(choice?.message?.content ?? '');
    // Some put it in a code block or say something first.
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  };
}

const NOT_FOR_CHAT = /embed|image|imagen|tts|whisper|transcribe|audio|realtime|live|moderation|sora|veo|lyria|dall-e|cyber|robotics|computer-use|:batch$/i;

/** Every model this key can use for chatting. */
export async function listModels(config: AiConfig): Promise<{ id: string; label: string }[]> {
  if (config.vendor === 'claude') {
    const found: { id: string; label: string }[] = [];
    for await (const m of claude(config, 10_000, 0).models.list({ limit: 100 })) found.push({ id: m.id, label: m.display_name });
    return found;
  }
  // OpenRouter shows its models to anyone, so ask about the key separately.
  if (config.vendor === 'openrouter') await call(config, '/key');
  const { data } = await call(config, '/models');
  return (Array.isArray(data) ? data : [])
    .filter((m: any) => typeof m?.id === 'string' && !NOT_FOR_CHAT.test(m.id) && (config.vendor !== 'openrouter' || m.supported_parameters?.includes('structured_outputs')))
    .map((m: any) => ({ id: m.id.replace(/^models\//, ''), label: String(m.name || m.id.replace(/^models\//, '')) }))
    .sort((a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label));
}
