import { z } from 'zod';

export const QaLocalPathSchema = z
  .string()
  .regex(/^\/[^/]/)
  .refine((path) => !/\/\.{1,2}(?:\/|$)/.test(path), {
    message: '. や .. を含まない、正規化済みの絶対パスを指定してください',
  })
  .brand<'QaLocalPath'>();

export type QaLocalPath = z.infer<typeof QaLocalPathSchema>;

export const QaLocalPathsSchema = z
  .object({
    projects: z.array(QaLocalPathSchema).readonly(),
    homes: z.array(QaLocalPathSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaLocalPaths = z.infer<typeof QaLocalPathsSchema>;
