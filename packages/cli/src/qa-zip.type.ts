import { z } from 'zod';

export const QaZipEntryNameSchema = z.string().brand<'QaZipEntryName'>();

export type QaZipEntryName = z.infer<typeof QaZipEntryNameSchema>;

export type QaZipEntry = {
  readonly name: QaZipEntryName;
  readonly content: Uint8Array;
};
