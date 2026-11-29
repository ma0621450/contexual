import { z } from 'zod';

export const connectGoogleDriveSchema = z.object({
  scope: z.enum(['ORGANIZATION', 'USER']),
});

export const updateConnectorFoldersSchema = z.object({
  folders: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(128),
        name: z.string().trim().min(1).max(255),
      }),
    )
    .max(50),
});
