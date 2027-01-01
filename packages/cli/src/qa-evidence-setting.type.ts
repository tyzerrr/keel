import { z } from 'zod';
import {
  type QaEvidenceAudienceRequest,
  QaPublicEvidenceSchema,
} from './qa-evidence-audience.type.ts';
import type { QaGhIssue } from './qa-gh.type.ts';

export const GhFileContentSchema = z
  .object({ encoding: z.literal('base64'), content: z.string() })
  .readonly();

export type GhFileContent = z.infer<typeof GhFileContentSchema>;

export const QaEvidenceSettingSchema = z
  .object({
    qa: z.object({ publicEvidence: QaPublicEvidenceSchema.optional() }).readonly().optional(),
  })
  .readonly();

export type QaEvidenceSetting = z.infer<typeof QaEvidenceSettingSchema>;

export type QaEvidenceSettingRequest = Pick<QaEvidenceAudienceRequest, 'cwd' | 'repository'>;

export type QaEvidenceSettingIssue = QaGhIssue | { readonly code: 'evidence_setting_invalid' };
