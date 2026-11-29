import { AiProvider } from '@contexual/database';

export type ModelCatalogEntry = {
  id: string;
  provider: AiProvider;
  label: string;
  inputCentsPerMillion: number;
  outputCentsPerMillion: number;
  contextWindow: number;
  recommended?: boolean;
};

/**
 * Curated chat models. IDs/pricing last verified against provider docs (Aug 2026).
 * Keep this list short and GA-only — preview/invite-only models stay out.
 */
export const MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  // OpenAI — https://developers.openai.com/api/docs/models
  {
    id: 'gpt-5.6-luna',
    provider: AiProvider.OPENAI,
    label: 'GPT-5.6 Luna',
    inputCentsPerMillion: 20,
    outputCentsPerMillion: 120,
    contextWindow: 1_050_000,
    recommended: true,
  },
  {
    id: 'gpt-5.6-terra',
    provider: AiProvider.OPENAI,
    label: 'GPT-5.6 Terra',
    inputCentsPerMillion: 200,
    outputCentsPerMillion: 1200,
    contextWindow: 1_050_000,
  },
  {
    id: 'gpt-5.6-sol',
    provider: AiProvider.OPENAI,
    label: 'GPT-5.6 Sol',
    inputCentsPerMillion: 500,
    outputCentsPerMillion: 3000,
    contextWindow: 1_050_000,
  },

  // Anthropic — https://docs.anthropic.com/en/docs/about-claude/models/overview
  {
    id: 'claude-sonnet-5',
    provider: AiProvider.ANTHROPIC,
    label: 'Claude Sonnet 5',
    inputCentsPerMillion: 300,
    outputCentsPerMillion: 1500,
    contextWindow: 1_000_000,
    recommended: true,
  },
  {
    id: 'claude-haiku-4-5',
    provider: AiProvider.ANTHROPIC,
    label: 'Claude Haiku 4.5',
    inputCentsPerMillion: 100,
    outputCentsPerMillion: 500,
    contextWindow: 200_000,
  },
  {
    id: 'claude-opus-5',
    provider: AiProvider.ANTHROPIC,
    label: 'Claude Opus 5',
    inputCentsPerMillion: 500,
    outputCentsPerMillion: 2500,
    contextWindow: 1_000_000,
  },
  {
    id: 'claude-fable-5',
    provider: AiProvider.ANTHROPIC,
    label: 'Claude Fable 5',
    inputCentsPerMillion: 1000,
    outputCentsPerMillion: 5000,
    contextWindow: 1_000_000,
  },

  // Google — https://ai.google.dev/gemini-api/docs/pricing
  {
    id: 'gemini-3.5-flash-lite',
    provider: AiProvider.GOOGLE,
    label: 'Gemini 3.5 Flash-Lite',
    inputCentsPerMillion: 30,
    outputCentsPerMillion: 250,
    contextWindow: 1_000_000,
    recommended: true,
  },
  {
    id: 'gemini-3.6-flash',
    provider: AiProvider.GOOGLE,
    label: 'Gemini 3.6 Flash',
    inputCentsPerMillion: 150,
    outputCentsPerMillion: 750,
    contextWindow: 1_000_000,
  },
  {
    id: 'gemini-2.5-pro',
    provider: AiProvider.GOOGLE,
    label: 'Gemini 2.5 Pro',
    inputCentsPerMillion: 125,
    outputCentsPerMillion: 1000,
    contextWindow: 1_000_000,
  },

  // xAI — https://docs.x.ai/developers/models
  {
    id: 'grok-4.3',
    provider: AiProvider.XAI,
    label: 'Grok 4.3',
    inputCentsPerMillion: 125,
    outputCentsPerMillion: 250,
    contextWindow: 1_000_000,
    recommended: true,
  },
  {
    id: 'grok-4.5',
    provider: AiProvider.XAI,
    label: 'Grok 4.5',
    inputCentsPerMillion: 200,
    outputCentsPerMillion: 600,
    contextWindow: 500_000,
  },
  {
    id: 'grok-build-0.1',
    provider: AiProvider.XAI,
    label: 'Grok Build 0.1',
    inputCentsPerMillion: 100,
    outputCentsPerMillion: 200,
    contextWindow: 256_000,
  },

  // Groq — https://console.groq.com/docs/models
  {
    id: 'llama-3.3-70b-versatile',
    provider: AiProvider.GROQ,
    label: 'Llama 3.3 70B',
    inputCentsPerMillion: 59,
    outputCentsPerMillion: 79,
    contextWindow: 131_072,
    recommended: true,
  },
  {
    id: 'llama-3.1-8b-instant',
    provider: AiProvider.GROQ,
    label: 'Llama 3.1 8B Instant',
    inputCentsPerMillion: 5,
    outputCentsPerMillion: 8,
    contextWindow: 131_072,
  },
  {
    id: 'openai/gpt-oss-20b',
    provider: AiProvider.GROQ,
    label: 'GPT OSS 20B',
    inputCentsPerMillion: 8,
    outputCentsPerMillion: 30,
    contextWindow: 131_072,
  },

  // OpenRouter — curated subset; https://openrouter.ai/docs
  {
    id: 'openai/gpt-4o-mini',
    provider: AiProvider.OPENROUTER,
    label: 'GPT-4o mini (via OpenRouter)',
    inputCentsPerMillion: 15,
    outputCentsPerMillion: 60,
    contextWindow: 128_000,
    recommended: true,
  },
  {
    id: 'anthropic/claude-sonnet-4',
    provider: AiProvider.OPENROUTER,
    label: 'Claude Sonnet 4 (via OpenRouter)',
    inputCentsPerMillion: 300,
    outputCentsPerMillion: 1500,
    contextWindow: 200_000,
  },
  {
    id: 'google/gemini-2.5-flash',
    provider: AiProvider.OPENROUTER,
    label: 'Gemini 2.5 Flash (via OpenRouter)',
    inputCentsPerMillion: 30,
    outputCentsPerMillion: 250,
    contextWindow: 1_000_000,
  },

  // Ollama — local; usage cost tracked as zero
  {
    id: 'llama3.2',
    provider: AiProvider.OLLAMA,
    label: 'Llama 3.2 (local)',
    inputCentsPerMillion: 0,
    outputCentsPerMillion: 0,
    contextWindow: 128_000,
    recommended: true,
  },
  {
    id: 'mistral',
    provider: AiProvider.OLLAMA,
    label: 'Mistral (local)',
    inputCentsPerMillion: 0,
    outputCentsPerMillion: 0,
    contextWindow: 32_768,
  },
  {
    id: 'qwen2.5',
    provider: AiProvider.OLLAMA,
    label: 'Qwen 2.5 (local)',
    inputCentsPerMillion: 0,
    outputCentsPerMillion: 0,
    contextWindow: 32_768,
  },

  // DeepSeek — https://api-docs.deepseek.com/quick_start/pricing
  {
    id: 'deepseek-chat',
    provider: AiProvider.DEEPSEEK,
    label: 'DeepSeek Chat',
    inputCentsPerMillion: 28,
    outputCentsPerMillion: 42,
    contextWindow: 128_000,
    recommended: true,
  },
  {
    id: 'deepseek-reasoner',
    provider: AiProvider.DEEPSEEK,
    label: 'DeepSeek Reasoner',
    inputCentsPerMillion: 28,
    outputCentsPerMillion: 42,
    contextWindow: 128_000,
  },

  // Mistral — https://docs.mistral.ai/getting-started/models/
  {
    id: 'mistral-small-latest',
    provider: AiProvider.MISTRAL,
    label: 'Mistral Small',
    inputCentsPerMillion: 10,
    outputCentsPerMillion: 30,
    contextWindow: 128_000,
    recommended: true,
  },
  {
    id: 'mistral-large-latest',
    provider: AiProvider.MISTRAL,
    label: 'Mistral Large',
    inputCentsPerMillion: 200,
    outputCentsPerMillion: 600,
    contextWindow: 128_000,
  },
  {
    id: 'codestral-latest',
    provider: AiProvider.MISTRAL,
    label: 'Codestral',
    inputCentsPerMillion: 30,
    outputCentsPerMillion: 90,
    contextWindow: 256_000,
  },
] as const;

export const SUPPORTED_MODEL_IDS = MODEL_CATALOG.map((model) => model.id);

export function getModelsForProvider(provider: AiProvider) {
  return MODEL_CATALOG.filter((model) => model.provider === provider);
}

export function getDefaultModel(provider: AiProvider): string {
  const models = getModelsForProvider(provider);
  const recommended = models.find((model) => model.recommended);
  const model = recommended ?? models[0];
  if (!model) throw new Error(`No models configured for ${provider}`);
  return model.id;
}

export function getModel(modelId: string): ModelCatalogEntry | undefined {
  return MODEL_CATALOG.find((model) => model.id === modelId);
}

export function isModelForProvider(
  modelId: string,
  provider: AiProvider,
): boolean {
  return getModel(modelId)?.provider === provider;
}

export function getProviderForModel(modelId: string): AiProvider | undefined {
  return getModel(modelId)?.provider;
}
