// ── LLM Engine Service — All providers ────────────────────────────────────────
// Verified API formats — 2025

export type ProviderType =
  | 'OpenAI'
  | 'Anthropic'
  | 'Google Gemini'
  | 'OpenRouter'
  | 'Microsoft Foundry'
  | 'Ollama'
  | 'OpenAI-compatible';

export interface LLMRequest {
  provider: ProviderType;
  apiKey: string;
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  delayMs?: number;
  // Base URL for the 'OpenAI-compatible' provider (e.g. an LLM gateway such as
  // a LiteLLM proxy), ending in /v1. Ignored by the fixed-URL providers.
  baseUrl?: string;
}

export interface Recommendation {
  artist: string;
  title: string;
  reasoning: string;
  genre_tags: string[];
}
export interface LLMResult {
  recommendations: Recommendation[];
}

async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

function parseJsonResponse(raw: string): any {
  // Strip markdown fences some models add
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

// Raw JSON round-trip: returns whatever object the model produced. Used by the
// pre-analysis passes (genre tagging, branch themes) which have their own
// schemas. The recommendation schema is validated in generateDiscoveryPlaylist.
export async function generateLLMJson(req: LLMRequest): Promise<any> {
  if (req.delayMs && req.delayMs > 0) await sleep(req.delayMs);

  switch (req.provider) {
    case 'OpenAI':            return callOpenAI(req);
    case 'Anthropic':         return callAnthropic(req);
    case 'Google Gemini':     return callGemini(req);
    case 'OpenRouter':        return callOpenRouter(req);
    case 'Microsoft Foundry': return callFoundry(req);
    case 'Ollama':            return callOllama(req);
    case 'OpenAI-compatible': return callOpenAICompatible(req);
    default:
      throw new Error(`Unknown provider: ${req.provider}`);
  }
}

export async function generateDiscoveryPlaylist(req: LLMRequest): Promise<LLMResult> {
  const parsed = await generateLLMJson(req);
  if (!Array.isArray(parsed?.recommendations)) {
    throw new Error('Invalid LLM response structure: missing recommendations array');
  }
  return parsed as LLMResult;
}

// ── OpenAI ─────────────────────────────────────────────────────────────────────
async function callOpenAI(req: LLMRequest): Promise<LLMResult> {
  const model = req.model || 'gpt-4.1-nano';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${req.apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.8,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`OpenAI ${res.status}: ${(err as { error?: { message?: string } }).error?.message ?? res.statusText}`);
  }
  const data = await res.json();
  return parseJsonResponse(data.choices[0].message.content);
}

// ── Anthropic ──────────────────────────────────────────────────────────────────
async function callAnthropic(req: LLMRequest): Promise<LLMResult> {
  const model = req.model || 'claude-haiku-4-5';
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': req.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      system: req.systemPrompt,
      messages: [{ role: 'user', content: req.userPrompt }],
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`Anthropic ${res.status}: ${(err as { error?: { message?: string } }).error?.message ?? res.statusText}`);
  }
  const data = await res.json();
  const text: string = data.content?.[0]?.text ?? '';
  return parseJsonResponse(text);
}

// ── Google Gemini ──────────────────────────────────────────────────────────────
// Uses system_instruction field (required for Gemini 1.5+)
// Endpoint: generativelanguage.googleapis.com/v1beta
async function callGemini(req: LLMRequest): Promise<LLMResult> {
  const model = req.model || 'gemini-3.6-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${req.apiKey}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: req.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: req.userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.8,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as { error?: { message?: string; status?: string } };
    const msg = err?.error?.message ?? res.statusText;
    throw new Error(`Gemini ${res.status} (${err?.error?.status ?? 'ERROR'}): ${msg}`);
  }

  const data = await res.json();
  const text: string = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  if (!text) {
    const reason = data.candidates?.[0]?.finishReason;
    throw new Error(`Gemini returned empty response (finishReason: ${reason ?? 'unknown'})`);
  }
  return parseJsonResponse(text);
}

// ── OpenRouter ─────────────────────────────────────────────────────────────────
async function callOpenRouter(req: LLMRequest): Promise<LLMResult> {
  const model = req.model || 'openrouter/free';
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${req.apiKey}`,
      'HTTP-Referer': 'http://localhost:8080',
      'X-Title': 'Sonic Horizon',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.8,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`OpenRouter ${res.status}: ${(err as { error?: { message?: string } }).error?.message ?? res.statusText}`);
  }
  const data = await res.json();
  return parseJsonResponse(data.choices[0].message.content);
}

// ── Microsoft Azure AI Foundry ─────────────────────────────────────────────────
// apiKey format: "https://your-resource.openai.azure.com::your-api-key"
async function callFoundry(req: LLMRequest): Promise<LLMResult> {
  const model = req.model || 'gpt-4o-mini';
  const [endpoint, key] = req.apiKey.includes('::')
    ? req.apiKey.split('::')
    : ['https://api.foundry.azure.com', req.apiKey];

  const url = `${endpoint}/openai/deployments/${model}/chat/completions?api-version=2024-08-01-preview`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': key,
    },
    body: JSON.stringify({
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.8,
    }),
  });

  if (!res.ok) {
    throw new Error(`Azure Foundry ${res.status}: ${res.statusText}`);
  }
  const data = await res.json();
  return parseJsonResponse(data.choices[0].message.content);
}

// ── Ollama (local) ─────────────────────────────────────────────────────────────
// apiKey field holds the base URL
async function callOllama(req: LLMRequest): Promise<LLMResult> {
  const baseUrl = req.apiKey?.startsWith('http')
    ? req.apiKey.replace(/\/$/, '')
    : 'http://host.docker.internal:11434';
  const model = req.model || 'llama3.2';

  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    }),
  });

  if (!res.ok) throw new Error(`Ollama ${res.status}: ${res.statusText}`);
  const data = await res.json();
  return parseJsonResponse(data.message?.content ?? '');
}

// ── OpenAI-compatible endpoint (LLM gateway, LiteLLM proxy, vLLM, …) ───────────
// POST {baseUrl}/chat/completions with a Bearer key. The model name is whatever
// the endpoint calls it (gateways use their own aliases), so it is required.

// Thrown when the endpoint reports the key's budget is spent. Not retryable:
// every further call would fail the same way until the budget resets.
export class LLMBudgetError extends Error {
  readonly status = 503;
  constructor(detail?: string) {
    super('AI unavailable (budget used up)');
    this.name = 'LLMBudgetError';
    if (detail) this.cause = detail;
  }
}

export function isLLMBudgetError(e: unknown): e is LLMBudgetError {
  return e instanceof LLMBudgetError;
}

// Enough for a full recommendation list (~45 items with reasoning) or a
// 40-artist genre map, with headroom. Cut-off replies are reported explicitly.
const COMPAT_MAX_TOKENS = 8192;
const COMPAT_RETRIES = 2; // for ordinary 429 / 5xx only

// Per-request timeout. Some gateway models (Gemini behind a gateway) can take
// 100–150 s+ for a full list, so allow 4.5 minutes. Kept under Node fetch's
// own 300 s headers timeout so our clearer message wins. Override with
// LLM_TIMEOUT_SECONDS (60–290). A timed-out call is never retried.
function compatTimeoutMs(): number {
  const s = Number(process.env.LLM_TIMEOUT_SECONDS);
  return Number.isFinite(s) && s >= 60 ? Math.min(s, 290) * 1000 : 270_000;
}

export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return v.replace(/\/+$/, '');
}

async function callOpenAICompatible(req: LLMRequest): Promise<LLMResult> {
  const baseUrl = normalizeBaseUrl(req.baseUrl);
  if (!baseUrl) throw new Error('OpenAI-compatible provider needs a base URL (Admin panel or LLM_BASE_URL)');
  if (!req.model) throw new Error('OpenAI-compatible provider needs a model name (set it in the Admin panel)');

  let useJsonMode = true;
  const timeoutMs = compatTimeoutMs();
  for (let attempt = 0; ; attempt++) {
    const startedAt = Date.now();
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        signal: AbortSignal.timeout(timeoutMs),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${req.apiKey}`,
        },
        body: JSON.stringify({
          model: req.model,
          messages: [
            { role: 'system', content: req.systemPrompt },
            { role: 'user', content: req.userPrompt },
          ],
          ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
          temperature: 0.8,
          max_tokens: COMPAT_MAX_TOKENS,
        }),
      });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new Error(`OpenAI-compatible (${req.model}): no reply after ${Math.round(timeoutMs / 1000)}s — the model is too slow right now; try again or use a faster model`);
      }
      throw e;
    }
    console.log(`[llm] OpenAI-compatible ${req.model} answered ${res.status} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      let message = res.statusText;
      try {
        const j = JSON.parse(bodyText) as { error?: { message?: string } | string; detail?: string };
        message = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.detail ?? (bodyText || message);
      } catch {
        if (bodyText) message = bodyText.slice(0, 500);
      }

      // Budget used up: LiteLLM answers 400/422/429 with "budget" in the message.
      if ([400, 422, 429].includes(res.status) && /budget/i.test(message)) {
        throw new LLMBudgetError(message);
      }
      // A model that rejects JSON mode: retry once with prompt-only JSON (the
      // prompts already demand JSON and parseJsonResponse strips fences).
      if (useJsonMode && res.status === 400 && /response_format|json_object|json mode/i.test(message)) {
        console.warn(`[llm] ${req.model} rejected response_format=json_object; retrying with prompt-only JSON`);
        useJsonMode = false;
        continue;
      }
      // Ordinary rate limits and server errors: a couple of backed-off retries.
      // Not for timeouts (408/504): retrying a slow model just multiplies the wait.
      const isTimeout = res.status === 408 || res.status === 504;
      if ((res.status === 429 || res.status >= 500) && !isTimeout && attempt < COMPAT_RETRIES) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 30000)
          : 2000 * (attempt + 1);
        console.warn(`[llm] OpenAI-compatible ${res.status}; retrying in ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }
      throw new Error(`OpenAI-compatible ${res.status}: ${message}`);
    }

    const data = await res.json();
    const choice = data?.choices?.[0];
    const content: string = choice?.message?.content ?? '';
    if (choice?.finish_reason === 'length') {
      throw new Error(`OpenAI-compatible (${req.model}): reply cut off at max_tokens (${COMPAT_MAX_TOKENS})`);
    }
    if (!content.trim()) {
      throw new Error(`OpenAI-compatible (${req.model}): empty reply (finish_reason: ${choice?.finish_reason ?? 'unknown'})`);
    }
    try {
      return parseJsonResponse(content);
    } catch {
      // Some models wrap the JSON in prose; take the outermost object.
      const start = content.indexOf('{');
      const end = content.lastIndexOf('}');
      if (start >= 0 && end > start) return JSON.parse(content.slice(start, end + 1));
      throw new Error(`OpenAI-compatible (${req.model}): reply was not valid JSON`);
    }
  }
}
