import { z } from 'zod';
import { type QaEvidenceKind, QaEvidenceKindSchema } from './qa-evidence.type.ts';
import type { QaGhIssue } from './qa-gh.type.ts';
import { type QaRepositoryName, QaRepositoryNameSchema } from './qa-report-command.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const QaPublicEvidenceSchema = QaEvidenceKindSchema.extract(['text']);

export type QaPublicEvidence = z.infer<typeof QaPublicEvidenceSchema>;

export const QaRepositoryVisibilitySchema = z.enum(['PUBLIC', 'PRIVATE', 'INTERNAL']);

export type QaRepositoryVisibility = z.infer<typeof QaRepositoryVisibilitySchema>;

export const GhRepositorySchema = z
  .object({
    nameWithOwner: QaRepositoryNameSchema,
    visibility: QaRepositoryVisibilitySchema,
    viewerPermission: z.string().nullable(),
  })
  .strict()
  .readonly();

export type GhRepository = z.infer<typeof GhRepositorySchema>;

export type QaEvidenceAudienceRequest = {
  readonly cwd: DirectoryPath;
  readonly repository: QaRepositoryName;
  readonly publicEvidence: QaPublicEvidence | null;
};

export type QaEvidenceAllowedAudience =
  | {
      readonly decision: 'allowed';
      readonly repository: QaRepositoryName;
      readonly visibility: Extract<QaRepositoryVisibility, 'PRIVATE'>;
      readonly kind: QaEvidenceKind;
    }
  | {
      readonly decision: 'allowed';
      readonly repository: QaRepositoryName;
      readonly visibility: Exclude<QaRepositoryVisibility, 'PRIVATE'>;
      readonly kind: QaPublicEvidence;
    };

export type QaEvidenceWithheldAudience = {
  readonly decision: 'withheld';
  readonly repository: QaRepositoryName;
  readonly visibility: Exclude<QaRepositoryVisibility, 'PRIVATE'>;
};

export type QaEvidenceAudience = QaEvidenceAllowedAudience | QaEvidenceWithheldAudience;

export type QaEvidenceAudienceIssue =
  | QaGhIssue
  | { readonly code: 'repository_mismatched' }
  | { readonly code: 'release_write_denied' };
