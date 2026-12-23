export class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxInflight: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxInflight) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export interface LlmGenerateOptions {
  maxTokens?: number;
  temperature?: number;
}

export interface LlmClient {
  generateJson(system: string, user: string, opts?: LlmGenerateOptions): Promise<string>;
  narrate(system: string, user: string, opts?: LlmGenerateOptions): Promise<string>;
}

export interface GatewayConfig {
  geminiApiKey?: string;
  geminiModel?: string;
  groqApiKey?: string;
  groqModel?: string;
  openrouterApiKey?: string;
  openrouterModel?: string;
  maxInflight?: number;
  timeoutMs?: number;
}

interface ProviderCall {
  name: string;
  model: string;
  run: (system: string, user: string, maxTokens: number, temperature: number, json: boolean) => Promise<string>;
}

export class GatewayLlmClient implements LlmClient {
  private readonly semaphore: Semaphore;
  private readonly timeoutMs: number;
  private readonly providers: ProviderCall[] = [];

  constructor(cfg: GatewayConfig = {}) {
    this.semaphore = new Semaphore(cfg.maxInflight ?? (Number(process.env.LLM_MAX_INFLIGHT) || 6));
    this.timeoutMs = cfg.timeoutMs ?? (Number(process.env.LLM_TIMEOUT_MS) || 8000);

    const geminiKey = cfg.geminiApiKey ?? process.env.GEMINI_API_KEY;
    const geminiModel = cfg.geminiModel ?? (process.env.GEMINI_MODEL || 'gemini-3.8-flash');
    const groqKey = cfg.groqApiKey ?? process.env.GROQ_API_KEY;
    const groqModel = cfg.groqModel ?? (process.env.GROQ_MODEL || 'qwen/qwen3.8-27b');
    const openrouterKey = cfg.openrouterApiKey ?? process.env.OPENROUTER_API_KEY;
    const openrouterModel =
      cfg.openrouterModel ?? (process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.2-3b-instruct:free');

    if (geminiKey) {
      this.providers.push({
        name: 'gemini',
        model: geminiModel,
        run: (sys, usr, maxTokens, temperature, json) =>
          this.callGemini(geminiKey, geminiModel, sys, usr, maxTokens, temperature, json),
      });
    }
    if (groqKey) {
      this.providers.push({
        name: 'groq',
        model: groqModel,
        run: (sys, usr, maxTokens, temperature, json) =>
          this.callOpenAiCompat(
            'https://api.groq.com/openai/v1/chat/completions',
            groqKey,
            groqModel,
            sys,
            usr,
            maxTokens,
            temperature,
            json,
          ),
      });
    }
    if (openrouterKey) {
      this.providers.push({
        name: 'openrouter',
        model: openrouterModel,
        run: (sys, usr, maxTokens, temperature, json) =>
          this.callOpenAiCompat(
            'https://openrouter.ai/api/v1/chat/completions',
            openrouterKey,
            openrouterModel,
            sys,
            usr,
            maxTokens,
            temperature,
            json,
          ),
      });
    }
  }

  get hasProviders(): boolean {
    return this.providers.length > 0;
  }

  async generateJson(system: string, user: string, opts: LlmGenerateOptions = {}): Promise<string> {
    return this.execute(system, user, opts.maxTokens ?? 150, opts.temperature ?? 0, true);
  }

  async narrate(system: string, user: string, opts: LlmGenerateOptions = {}): Promise<string> {
    return this.execute(system, user, opts.maxTokens ?? 60, opts.temperature ?? 0.3, false);
  }

  private async execute(
    system: string,
    user: string,
    maxTokens: number,
    temperature: number,
    json: boolean,
  ): Promise<string> {
    if (this.providers.length === 0) {
      throw new Error('No LLM providers configured');
    }

    return this.semaphore.run(async () => {
      let lastErr: unknown;
      for (const provider of this.providers) {
        const t0 = Date.now();
        try {
          const text = await provider.run(system, user, maxTokens, temperature, json);
          console.log(
            `[llm] ok provider=${provider.name} model=${provider.model} ms=${Date.now() - t0}`,
          );
          return text;
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(
            `[llm] fallback provider=${provider.name} model=${provider.model} ms=${Date.now() - t0} err="${msg}"`,
          );
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('All LLM providers failed');
    });
  }

  private async callGemini(
    apiKey: string,
    model: string,
    system: string,
    user: string,
    maxTokens: number,
    temperature: number,
    json: boolean,
  ): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        ...(json ? { responseMimeType: 'application/json' } : {}),
      },
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' ');
      throw new Error(`Gemini HTTP ${res.status}: ${detail}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Gemini returned empty text');
    return text.trim();
  }

  private async callOpenAiCompat(
    url: string,
    apiKey: string,
    model: string,
    system: string,
    user: string,
    maxTokens: number,
    temperature: number,
    json: boolean,
  ): Promise<string> {
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      max_tokens: maxTokens,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' ');
      throw new Error(`LLM HTTP ${res.status}: ${detail}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error('LLM returned empty text');
    return text.trim();
  }
}
