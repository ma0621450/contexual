-- OpenAI-compatible providers: Groq, OpenRouter, Ollama, DeepSeek, Mistral.
ALTER TYPE "AiProvider" ADD VALUE 'GROQ';
ALTER TYPE "AiProvider" ADD VALUE 'OPENROUTER';
ALTER TYPE "AiProvider" ADD VALUE 'OLLAMA';
ALTER TYPE "AiProvider" ADD VALUE 'DEEPSEEK';
ALTER TYPE "AiProvider" ADD VALUE 'MISTRAL';

-- Optional API root for local/custom OpenAI-compatible hosts (Ollama, etc.).
ALTER TABLE "OrganizationProvider" ADD COLUMN "baseUrl" TEXT;
