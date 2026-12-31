import { validateZodSchema } from '@keel/runtime';
import { errAsync, okAsync, Result, type ResultAsync } from 'neverthrow';
import type { QaPublicEvidence } from './qa-evidence-audience.type.ts';
import {
  type QaEvidenceSettingIssue,
  type QaEvidenceSettingRequest,
  QaEvidenceSettingSchema,
} from './qa-evidence-setting.type.ts';
import { describeQaGhIssue, runQaGh } from './qa-gh.ts';
import type { QaGhDeps } from './qa-gh.type.ts';

const RAW_CONTENT_HEADER = 'Accept: application/vnd.github.raw+json';

const newInvalidSetting = (): QaEvidenceSettingIssue => ({ code: 'evidence_setting_invalid' });

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  newInvalidSetting,
);

const parsePublicEvidence = (
  text: string,
): Result<QaPublicEvidence | null, QaEvidenceSettingIssue> =>
  parseJsonText(text)
    .andThen((raw) => validateZodSchema(QaEvidenceSettingSchema, raw).mapErr(newInvalidSetting))
    .map(({ qa }) => qa?.publicEvidence ?? null);

export const readQaPublicEvidence = (
  { cwd, repository }: QaEvidenceSettingRequest,
  deps: QaGhDeps,
): ResultAsync<QaPublicEvidence | null, QaEvidenceSettingIssue> =>
  runQaGh(
    {
      cwd,
      command: 'api',
      args: [`repos/${repository}/contents/keel.config.json`, '-H', RAW_CONTENT_HEADER],
    },
    deps,
  )
    .mapErr((issue): QaEvidenceSettingIssue => issue)
    .andThen(parsePublicEvidence)
    .orElse((issue) => (issue.code === 'gh_not_found' ? okAsync(null) : errAsync(issue)));

export const describeQaEvidenceSettingIssue = (issue: QaEvidenceSettingIssue): string =>
  issue.code === 'evidence_setting_invalid'
    ? '既定のブランチの keel.config.json から、証跡の公開の設定を読めません。qa.publicEvidence に書ける値は "text" だけです'
    : describeQaGhIssue(issue);
