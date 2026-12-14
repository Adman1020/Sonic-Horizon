import { prisma } from '@/lib/prisma';
import { encrypt, decrypt } from '@/lib/encrypt';
import { normalizeBaseUrl } from '@/lib/llm';

// AI configuration is now container/operator-level, set once by an admin in
// the Admin panel and shared by every user. The old per-user providerKey table
// is gone — there is no "bring your own key" flow anymore.

export const AI_PROVIDERS = [
  'OpenAI',
  'Anthropic',
  'Google Gemini',
  'OpenRouter',
  'Microsoft Foundry',
  'Ollama',
  'OpenAI-compatible',
] as const;

export type AIProvider = (typeof AI_PROVIDERS)[number];

export interface AIConfig {
  configured: boolean;
  provider: AIProvider | null;
  model: string | null;
  // Encrypted key, decrypted on read. Ollama stores its base URL here and has
  // no real secret, so apiKey may be null for it.
  apiKey: string | null;
  // Base URL for the OpenAI-compatible provider. The Admin panel value wins;
  // the LLM_BASE_URL env var is the fallback.
  baseUrl: string | null;
  // The value saved in the Admin panel only (no env fallback).
  storedBaseUrl: string | null;
  rpm: number;
}

function envBaseUrl(): string | null {
  return normalizeBaseUrl(process.env.LLM_BASE_URL);
}

export const APP_CONFIG_ID = 'global';

export async function getAIConfig(): Promise<AIConfig> {
  const cfg = await prisma.appConfig.findUnique({ where: { id: APP_CONFIG_ID } });
  if (!cfg?.aiProvider) {
    return { configured: false, provider: null, model: null, apiKey: null, baseUrl: envBaseUrl(), storedBaseUrl: null, rpm: 5 };
  }

  let apiKey: string | null = null;
  if (cfg.aiKeyData) {
    try {
      apiKey = decrypt(cfg.aiKeyData);
    } catch {
      apiKey = null;
    }
  }

  return {
    configured: true,
    provider: cfg.aiProvider as AIProvider,
    model: cfg.aiModel ?? null,
    apiKey,
    baseUrl: normalizeBaseUrl(cfg.aiBaseUrl) ?? envBaseUrl(),
    storedBaseUrl: normalizeBaseUrl(cfg.aiBaseUrl),
    rpm: cfg.rpm ?? 5,
  };
}

// Admin-only save. A blank apiKey keeps the currently stored key (so the admin
// can tweak provider/model without retyping the secret); a value replaces it.
export async function saveAIConfig(opts: {
  provider: AIProvider;
  model?: string | null;
  apiKey?: string | null;
  baseUrl?: string | null;
  rpm?: number;
}): Promise<void> {
  const existing = await prisma.appConfig.findUnique({ where: { id: APP_CONFIG_ID } });

  const keyProvided = typeof opts.apiKey === 'string' && opts.apiKey.trim().length > 0;
  const nextKeyData = keyProvided
    ? encrypt(opts.apiKey!.trim())
    : (existing?.aiKeyData ?? null);

  // undefined keeps the stored base URL; '' / null clears it.
  const nextBaseUrl = opts.baseUrl === undefined
    ? (existing?.aiBaseUrl ?? null)
    : normalizeBaseUrl(opts.baseUrl);

  const now = new Date();
  await prisma.appConfig.upsert({
    where: { id: APP_CONFIG_ID },
    update: {
      aiProvider: opts.provider,
      aiModel: opts.model && opts.model.trim() ? opts.model.trim() : null,
      aiKeyData: nextKeyData,
      aiBaseUrl: nextBaseUrl,
      rpm: opts.rpm ?? existing?.rpm ?? 5,
      updatedAt: now,
    },
    create: {
      id: APP_CONFIG_ID,
      aiProvider: opts.provider,
      aiModel: opts.model && opts.model.trim() ? opts.model.trim() : null,
      aiKeyData: nextKeyData,
      aiBaseUrl: nextBaseUrl,
      rpm: opts.rpm ?? 5,
      createdAt: now,
      updatedAt: now,
    },
  });
}
