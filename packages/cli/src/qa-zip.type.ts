import { z } from 'zod';

export const QaZipEntryNameSchema = z.string().brand<'QaZipEntryName'>();

export type QaZipEntryName = z.infer<typeof QaZipEntryNameSchema>;

export const QaInflatedSchema = z
  .object({
    buffer: z.instanceof(Uint8Array),
    engine: z.object({ bytesWritten: z.number() }),
  })
  .readonly();

export type QaZipEntry = {
  readonly name: QaZipEntryName;
  readonly content: Uint8Array;
};
