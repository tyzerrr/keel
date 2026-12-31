import { z } from 'zod';

export const QaZipFixtureSchema = z
  .object({
    name: z.string(),
    content: z.union([z.string(), z.instanceof(Uint8Array)]),
    stored: z.boolean().optional(),
    declaredBytes: z.number().optional(),
    flags: z.number().optional(),
    method: z.number().optional(),
    checksum: z.number().optional(),
    trailing: z.string().optional(),
  })
  .strict()
  .readonly();

export type QaZipFixture = z.infer<typeof QaZipFixtureSchema>;
