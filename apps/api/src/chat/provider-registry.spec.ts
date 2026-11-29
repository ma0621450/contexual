import { AiProvider } from '@contexual/database';
import {
  isOpenAiCompatible,
  PROVIDER_REGISTRY,
  resolveOpenAiCompatibleBaseUrl,
} from './provider-registry';

describe('provider registry', () => {
  it('covers every AiProvider enum value', () => {
    for (const provider of Object.values(AiProvider)) {
      expect(PROVIDER_REGISTRY[provider]).toBeDefined();
      expect(PROVIDER_REGISTRY[provider].id).toBe(provider);
    }
  });

  it('marks the new gateways as OpenAI-compatible', () => {
    expect(isOpenAiCompatible(AiProvider.GROQ)).toBe(true);
    expect(isOpenAiCompatible(AiProvider.OPENROUTER)).toBe(true);
    expect(isOpenAiCompatible(AiProvider.OLLAMA)).toBe(true);
    expect(isOpenAiCompatible(AiProvider.DEEPSEEK)).toBe(true);
    expect(isOpenAiCompatible(AiProvider.MISTRAL)).toBe(true);
    expect(isOpenAiCompatible(AiProvider.ANTHROPIC)).toBe(false);
  });

  it('prefers a stored base URL for Ollama', () => {
    expect(
      resolveOpenAiCompatibleBaseUrl(
        AiProvider.OLLAMA,
        'http://host.docker.internal:11434/v1/',
      ),
    ).toBe('http://host.docker.internal:11434/v1');
  });
});
