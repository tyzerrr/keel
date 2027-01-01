import { validateZodSchema } from '@keel/runtime';
import { errAsync, okAsync, Result, type ResultAsync } from 'neverthrow';
import type { QaPublicEvidence } from './qa-evidence-audience.type.ts';
import {
  type GhFileContent,
  GhFileContentSchema,
  type QaEvidenceSettingIssue,
  type QaEvidenceSettingRequest,
  QaEvidenceSettingSchema,
} from './qa-evidence-setting.type.ts';
import { describeQaGhIssue, readQaGhJson } from './qa-gh.ts';
import { type QaGhDeps, type QaGhEndpoint, QaGhEndpointSchema } from './qa-gh.type.ts';
import type { QaRepositoryName } from './qa-report-command.type.ts';

const newConfigEndpoint = (repository: QaRepositoryName): QaGhEndpoint =>
  QaGhEndpointSchema.parse(`repos/${repository}/contents/keel.config.json`);

const newInvalidSetting = (): QaEvidenceSettingIssue => ({ code: 'evidence_setting_invalid' });

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  newInvalidSetting,
);

const parsePublicEvidence = ({
  encoding,
  content,
}: GhFileContent): Result<QaPublicEvidence | null, QaEvidenceSettingIssue> =>
  parseJsonText(Buffer.from(content, encoding).toString('utf8'))
    .andThen((raw) => validateZodSchema(QaEvidenceSettingSchema, raw).mapErr(newInvalidSetting))
    .map(({ qa }) => qa?.publicEvidence ?? null);

export const readQaPublicEvidence = (
  { cwd, repository }: QaEvidenceSettingRequest,
  deps: QaGhDeps,
): ResultAsync<QaPublicEvidence | null, QaEvidenceSettingIssue> =>
  readQaGhJson(
    {
      cwd,
      command: 'api',
      endpoint: newConfigEndpoint(repository),
      schema: GhFileContentSchema,
    },
    deps,
  )
    .mapErr((issue): QaEvidenceSettingIssue => issue)
    .andThen(parsePublicEvidence)
    .orElse((issue) => (issue.code === 'gh_not_found' ? okAsync(null) : errAsync(issue)));

export const describeQaEvidenceSettingIssue = (issue: QaEvidenceSettingIssue): string =>
  issue.code === 'evidence_setting_invalid'
    ? '既定のブランチの keel.config.json から、証跡の公開の設定を読めません。qa.publicEvidence に書ける値は "text" だけです'
    : `既定のブランチの keel.config.json を読めません（${describeQaGhIssue(issue)}）`;
