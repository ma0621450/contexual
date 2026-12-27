import { z } from 'zod';

export const connectGooglePluginsSchema = z.object({
  plugins: z
    .array(z.enum(['GOOGLE_DRIVE', 'GOOGLE_GMAIL', 'GOOGLE_CALENDAR']))
    .min(1)
    .max(3),
});
