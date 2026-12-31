import { z } from 'zod';
import type { QaEvidenceDropReason } from './qa-evidence.type.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';

export const QA_SECRET_MIN_LENGTH = 8;

export const QaSecretValueSchema = z.string().min(QA_SECRET_MIN_LENGTH).brand<'QaSecretValue'>();

export type QaSecretValue = z.infer<typeof QaSecretValueSchema>;

export type QaEvidenceRedaction = {
  readonly secrets: readonly QaSecretValue[];
  readonly localPaths: QaLocalPaths;
};

export type QaTraceIssue = Extract<QaEvidenceDropReason, 'secret_found' | 'trace_unreadable'>;

export type QaTraceInspection = {
  readonly trace: Uint8Array;
  readonly secrets: readonly QaSecretValue[];
};
