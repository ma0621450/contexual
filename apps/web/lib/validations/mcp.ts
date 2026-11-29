import { z } from 'zod';

const headerRecordSchema = z
  .record(z.string().trim().min(1).max(64), z.string().trim().max(2048))
  .superRefine((value, ctx) => {
    if (Object.keys(value).length > 20) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At most 20 headers allowed',
      });
    }
  });

export const createMcpServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(80, 'Name must be at most 80 characters'),
  url: z
    .string()
    .trim()
    .url('URL must be a valid http(s) address')
    .refine(
      (value) => value.startsWith('http://') || value.startsWith('https://'),
      'URL must use http or https',
    ),
  headers: headerRecordSchema.optional(),
  enabledTools: z.array(z.string().trim().min(1)).optional(),
  enabled: z.boolean().optional(),
});

export const updateMcpServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(80, 'Name must be at most 80 characters')
    .optional(),
  url: z
    .string()
    .trim()
    .url('URL must be a valid http(s) address')
    .refine(
      (value) => value.startsWith('http://') || value.startsWith('https://'),
      'URL must use http or https',
    )
    .optional(),
  headers: headerRecordSchema.nullable().optional(),
  enabledTools: z.array(z.string().trim().min(1)).optional(),
  enabled: z.boolean().optional(),
});

export type CreateMcpServerInput = z.infer<typeof createMcpServerSchema>;
export type UpdateMcpServerInput = z.infer<typeof updateMcpServerSchema>;
