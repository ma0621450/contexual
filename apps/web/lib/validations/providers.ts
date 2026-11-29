import { z } from 'zod';

export const AI_PROVIDER_IDS = [
  'OPENAI',
  'ANTHROPIC',
  'GOOGLE',
  'XAI',
  'GROQ',
  'OPENROUTER',
  'OLLAMA',
  'DEEPSEEK',
  'MISTRAL',
] as const;

export const aiProviderSchema = z.enum(AI_PROVIDER_IDS);

export type AiProviderId = z.infer<typeof aiProviderSchema>;

export const connectProviderSchema = z
  .object({
    provider: aiProviderSchema,
    apiKey: z.string().trim(),
    defaultModel: z.string().trim().min(1).optional(),
    enabledModels: z.array(z.string().trim().min(1)).min(1).optional(),
    baseUrl: z
      .string()
      .trim()
      .url('Base URL must be a valid http(s) URL')
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.provider === 'OLLAMA') {
      return;
    }
    if (value.apiKey.length < 20) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'The API key looks too short',
        path: ['apiKey'],
      });
    }
  });

export const updateProviderModelsSchema = z
  .object({
    enabledModels: z
      .array(z.string().trim().min(1))
      .min(1, 'Enable at least one model'),
    defaultModel: z.string().trim().min(1),
  })
  .refine((value) => value.enabledModels.includes(value.defaultModel), {
    message: 'The default model must be one of the enabled models.',
    path: ['defaultModel'],
  });

export type ConnectProviderInput = z.infer<typeof connectProviderSchema>;
export type UpdateProviderModelsInput = z.infer<
  typeof updateProviderModelsSchema
>;
