import { z } from 'zod';
import { type QaFilePath, QaUrlSchema } from './qa.type.ts';
import {
  type QaEvidenceAssetName,
  type QaEvidenceIssue,
  type QaEvidenceKind,
  type QaEvidenceReleaseTag,
} from './qa-evidence.type.ts';
import type {
  QaEvidenceAllowedAudience,
  QaEvidenceAudienceIssue,
  QaEvidenceAudienceRequest,
  QaEvidenceWithheldAudience,
} from './qa-evidence-audience.type.ts';
import type { QaGhDeps } from './qa-gh.type.ts';
import { type QaEvidenceSha256, type QaMarkCount, QaMarkCountSchema } from './qa-mark.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const QaEvidenceUrlSchema = QaUrlSchema.refine((url) =>
  url.startsWith('https://'),
).brand<'QaEvidenceUrl'>();

export type QaEvidenceUrl = z.infer<typeof QaEvidenceUrlSchema>;

export const GhReleaseAssetSchema = z
  .object({
    name: z.string(),
    size: QaMarkCountSchema,
    digest: z.string().nullish(),
    state: z.string(),
    url: QaEvidenceUrlSchema,
  })
  .readonly();

export type GhReleaseAsset = z.infer<typeof GhReleaseAssetSchema>;

export const GhReleaseSchema = z
  .object({
    isDraft: z.boolean(),
    isImmutable: z.boolean(),
    assets: z.array(GhReleaseAssetSchema).readonly(),
  })
  .readonly();

export type GhRelease = z.infer<typeof GhReleaseSchema>;

export const GhImmutableReleasesSchema = z.object({ enabled: z.boolean() }).readonly();

export type GhImmutableReleases = z.infer<typeof GhImmutableReleasesSchema>;

export type QaEvidenceAssetMismatch =
  'missing' | 'incomplete' | 'digest_missing' | 'size' | 'digest';

export type QaEvidencePublishRequest = QaEvidenceAudienceRequest & {
  readonly file: QaFilePath;
};

export type QaEvidenceUpload = {
  readonly directory: DirectoryPath;
  readonly audience: QaEvidenceAllowedAudience;
  readonly tag: QaEvidenceReleaseTag;
  readonly kind: QaEvidenceKind;
  readonly assetName: QaEvidenceAssetName;
  readonly bytes: QaMarkCount;
  readonly sha256: QaEvidenceSha256;
};

export type QaEvidenceUploadStep = {
  readonly upload: QaEvidenceUpload;
  readonly deps: QaGhDeps;
};

export type QaEvidenceReceipt = Omit<QaEvidenceUpload, 'directory'> & {
  readonly decision: 'published';
  readonly method: 'uploaded' | 'reused';
  readonly url: QaEvidenceUrl;
};

export type QaEvidencePublication = QaEvidenceReceipt | QaEvidenceWithheldAudience;

export type QaEvidencePublishIssue =
  | QaEvidenceAudienceIssue
  | { readonly code: 'evidence_unreadable' }
  | { readonly code: 'evidence_invalid'; readonly reason: QaEvidenceIssue['code'] }
  | { readonly code: 'evidence_name_mismatched' }
  | { readonly code: 'evidence_kind_not_allowed' }
  | { readonly code: 'release_is_draft' }
  | { readonly code: 'release_immutable' }
  | { readonly code: 'release_full' }
  | { readonly code: 'asset_conflict'; readonly reason: QaEvidenceAssetMismatch }
  | { readonly code: 'asset_unverified'; readonly reason: QaEvidenceAssetMismatch };
