import { AiProvider } from '@contexual/database';

export type ProviderApiStyle = 'openai-compat' | 'anthropic' | 'gemini';

export type ProviderDefinition = {
  id: AiProvider;
  label: string;
  apiStyle: ProviderApiStyle;
  /** OpenAI-compatible API root (…/v1). Unused for anthropic/gemini. */
  defaultBaseUrl?: string;
  /**
   * When true, orgs must supply a reachable base URL (e.g. local Ollama).
   * Stored on OrganizationProvider.baseUrl.
   */
  requiresBaseUrl?: boolean;
  /** Optional Bearer key; Ollama often needs none. */
  apiKeyOptional?: boolean;
  /** Extra request headers for chat/completions (OpenRouter attribution, etc.). */
  extraHeaders?: Record<string, string>;
  modelsListPath?: string;
};

/**
 * Single source of truth for how each AiProvider talks to upstream APIs.
 * Chat routing and key validation should read this instead of growing switches.
 */
export const PROVIDER_REGISTRY: Record<AiProvider, ProviderDefinition> = {
  [AiProvider.OPENAI]: {
    id: AiProvider.OPENAI,
    label: 'OpenAI',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'https://api.openai.com/v1',
  },
  [AiProvider.ANTHROPIC]: {
    id: AiProvider.ANTHROPIC,
    label: 'Anthropic',
    apiStyle: 'anthropic',
  },
  [AiProvider.GOOGLE]: {
    id: AiProvider.GOOGLE,
    label: 'Google',
    apiStyle: 'gemini',
  },
  [AiProvider.XAI]: {
    id: AiProvider.XAI,
    label: 'xAI',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'https://api.x.ai/v1',
  },
  [AiProvider.GROQ]: {
    id: AiProvider.GROQ,
    label: 'Groq',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
  },
  [AiProvider.OPENROUTER]: {
    id: AiProvider.OPENROUTER,
    label: 'OpenRouter',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    extraHeaders: {
      'HTTP-Referer': 'https://promplex.ai',
      'X-Title': 'PromplexAI',
    },
  },
  [AiProvider.OLLAMA]: {
    id: AiProvider.OLLAMA,
    label: 'Ollama',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    requiresBaseUrl: true,
    apiKeyOptional: true,
  },
  [AiProvider.DEEPSEEK]: {
    id: AiProvider.DEEPSEEK,
    label: 'DeepSeek',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
  },
  [AiProvider.MISTRAL]: {
    id: AiProvider.MISTRAL,
    label: 'Mistral',
    apiStyle: 'openai-compat',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
  },
};

export function getProviderDefinition(provider: AiProvider): ProviderDefinition {
  return PROVIDER_REGISTRY[provider];
}

export function isOpenAiCompatible(provider: AiProvider): boolean {
  return getProviderDefinition(provider).apiStyle === 'openai-compat';
}

/** Resolved chat/completions base URL for OpenAI-compatible providers. */
export function resolveOpenAiCompatibleBaseUrl(
  provider: AiProvider,
  storedBaseUrl?: string | null,
): string {
  const definition = getProviderDefinition(provider);
  if (definition.apiStyle !== 'openai-compat' || !definition.defaultBaseUrl) {
    throw new Error(`${provider} is not OpenAI-compatible`);
  }
  const override = storedBaseUrl?.trim();
  if (override) return stripTrailingSlash(override);
  return stripTrailingSlash(definition.defaultBaseUrl);
}

export function normalizeProviderBaseUrl(
  provider: AiProvider,
  baseUrl?: string | null,
): string | null {
  const definition = getProviderDefinition(provider);
  const trimmed = baseUrl?.trim();
  if (trimmed) return stripTrailingSlash(trimmed);
  if (definition.requiresBaseUrl) {
    return stripTrailingSlash(definition.defaultBaseUrl ?? '');
  }
  return null;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}
