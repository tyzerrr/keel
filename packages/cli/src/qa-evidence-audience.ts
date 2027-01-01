import { err, ok, type Result, type ResultAsync } from 'neverthrow';
import {
  type GhRepository,
  GhRepositorySchema,
  type QaEvidenceAudience,
  type QaEvidenceAudienceIssue,
  type QaEvidenceAudienceRequest,
} from './qa-evidence-audience.type.ts';
import { describeQaGhIssue, readQaGhJson } from './qa-gh.ts';
import type { QaGhDeps } from './qa-gh.type.ts';

const READ_ONLY_PERMISSIONS: ReadonlySet<string | null> = new Set(['READ', 'TRIAGE']);

const requireSameRepository =
  ({ repository }: QaEvidenceAudienceRequest) =>
  (found: GhRepository): Result<GhRepository, QaEvidenceAudienceIssue> =>
    found.nameWithOwner.toLowerCase() === repository.toLowerCase()
      ? ok(found)
      : err({ code: 'repository_mismatched' });

const decideAudience =
  ({ publicEvidence }: QaEvidenceAudienceRequest) =>
  ({ nameWithOwner: repository, visibility }: GhRepository): QaEvidenceAudience => {
    if (visibility === 'PRIVATE') {
      return { decision: 'allowed', repository, visibility, kind: 'full' };
    }
    return publicEvidence === null
      ? { decision: 'withheld', repository, visibility }
      : { decision: 'allowed', repository, visibility, kind: publicEvidence };
  };

const requireWritable = (
  audience: QaEvidenceAudience,
  { viewerPermission }: GhRepository,
): Result<QaEvidenceAudience, QaEvidenceAudienceIssue> =>
  audience.decision === 'allowed' && READ_ONLY_PERMISSIONS.has(viewerPermission)
    ? err({ code: 'release_write_denied' })
    : ok(audience);

export const readQaEvidenceAudience = (
  request: QaEvidenceAudienceRequest,
  deps: QaGhDeps,
): ResultAsync<QaEvidenceAudience, QaEvidenceAudienceIssue> =>
  readQaGhJson(
    {
      cwd: request.cwd,
      command: 'repo view',
      args: [request.repository, '--json', 'nameWithOwner,visibility,viewerPermission'],
      schema: GhRepositorySchema,
    },
    deps,
  )
    .andThen(requireSameRepository(request))
    .andThen((found) => requireWritable(decideAudience(request)(found), found));

export const describeQaEvidenceAudienceIssue = (issue: QaEvidenceAudienceIssue): string => {
  switch (issue.code) {
    case 'repository_mismatched':
      return '証跡の公開範囲を調べたリポジトリが、PR のリポジトリと違います。リポジトリの名前を確認してください';
    case 'release_write_denied':
      return '証跡を上げる権限がありません。リポジトリへの書き込みの権限が要ります';
    default:
      return describeQaGhIssue(issue);
  }
};
