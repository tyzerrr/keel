import { z } from 'zod';

export const QaDatabasePortSchema = z.string().regex(/^\d+$/).brand<'QaDatabasePort'>();

export type QaDatabasePort = z.infer<typeof QaDatabasePortSchema>;

export type QaDatabasePorts = {
  readonly written: QaDatabasePort;
  readonly effective: QaDatabasePort;
};

export const QaPublishedAddressesSchema = z.string().brand<'QaPublishedAddresses'>();

export type QaPublishedAddresses = z.infer<typeof QaPublishedAddressesSchema>;

export const QaDatabaseServiceSchema = z.string().min(1).brand<'QaDatabaseService'>();

export type QaDatabaseService = z.infer<typeof QaDatabaseServiceSchema>;
