import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  QaEvidence,
  QaEvidenceHistory,
  QaEvidenceInconsistency,
  QaEvidenceIssue,
  QaEvidenceKind,
  QaEvidencePath,
  QaMarkItem,
} from './index.ts';
import * as publicApi from './index.ts';

describe('@keel/cli の公開 API', () => {
  it('CLI 実行・各コマンド・レポートスキーマのみを公開し内部ヘルパーを公開しない', () => {
    expect(Object.keys(publicApi).sort()).toEqual(
      [
        'CheckResultSchema',
        'CliArgSchema',
        'CliErrorReportSchema',
        'DirectoryPathSchema',
        'ExitCodeSchema',
        'FeatureApiEndpointSchema',
        'FeatureEntrySchema',
        'FeatureMapCheckReasonSchema',
        'FeatureMapCheckReportSchema',
        'FeatureMapDiagnosticsSchema',
        'FeatureMapSchema',
        'FeatureUiElementSchema',
        'KeelProjectConfigSchema',
        'LintOptionsSchema',
        'LintReportSchema',
        'QaCaseStatusSchema',
        'QaCategorySchema',
        'QaCommentBodySchema',
        'QaErrorCodeSchema',
        'QaEvidenceManifestSchema',
        'QaExitCodeSchema',
        'QaMarkIssueSchema',
        'QaMarkSchema',
        'QaPhaseNameSchema',
        'QaReportErrorCodeSchema',
        'QaReportResultSchema',
        'QaReportVerdictSchema',
        'QaRunIdSchema',
        'QaRunReportSchema',
        'QaSeedManifestSchema',
        'QaSeedObservationSchema',
        'QaSeedOptionsSchema',
        'QaSeedReportSchema',
        'QaTestCaseSchema',
        'QaTestFailureSchema',
        'QaTestsReportSchema',
        'StreamTextSchema',
        'VerifyOptionsSchema',
        'VerifyReportSchema',
        'categoryForQaExitCode',
        'checkFeatureMap',
        'checkQaEvidence',
        'classifyQaDelta',
        'compareQaExitCodePriority',
        'exitCodeForQaCategory',
        'extractFeatureMap',
        'isPassingQaMark',
        'isQaSuitePath',
        'newQaEvidenceAssetName',
        'parseExecParams',
        'parseQaEvidenceAssetName',
        'parseQaMark',
        'parseQaMarkValue',
        'parseQaTestTitle',
        'readQaDelta',
        'readQaEvidence',
        'redactDatabaseUrl',
        'renderQaMark',
        'resolveQaEvidenceReleaseTag',
        'runCli',
        'runExec',
        'runLint',
        'runQa',
        'runQaReport',
        'runQaSeed',
        'runVerify',
      ].sort(),
    );
  });

  it('証跡の検証が返す値の型を、名前で使える', () => {
    type IssueOf<Code extends QaEvidenceIssue['code']> = Extract<
      QaEvidenceIssue,
      { readonly code: Code }
    >;

    expectTypeOf<
      IssueOf<'contents_inconsistent'>['reason']
    >().toEqualTypeOf<QaEvidenceInconsistency>();
    expectTypeOf<IssueOf<'files_mismatched'>['paths']>().toEqualTypeOf<readonly QaEvidencePath[]>();
    expectTypeOf<IssueOf<'mark_mismatched'>['items']>().toEqualTypeOf<readonly QaMarkItem[]>();
    expectTypeOf<QaEvidence['manifest']['kind']>().toEqualTypeOf<QaEvidenceKind>();
    expectTypeOf<QaEvidence['history']>().toEqualTypeOf<QaEvidenceHistory>();
  });
});
