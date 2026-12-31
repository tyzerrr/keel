import { describe, expect, it } from 'vitest';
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
        'QaChangedFileSchema',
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
        'QaShaSchema',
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
        'parseQaEvidenceReleaseTag',
        'parseQaMark',
        'parseQaMarkValue',
        'parseQaTestTitle',
        'readQaDelta',
        'readQaEvidence',
        'redactDatabaseUrl',
        'renderQaMark',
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

  it('差分の分類は、公開している部品だけで引数を組み立てて呼べる', async () => {
    const sha = publicApi.QaShaSchema.parse('a'.repeat(40));
    const delta = await publicApi.readQaDelta(
      { cwd: publicApi.DirectoryPathSchema.parse('/repo'), prHeadSha: sha, testedSha: sha },
      { exec: publicApi.runExec },
    );
    const change = publicApi.QaChangedFileSchema.parse({
      path: 'apps/api/src/index.ts',
      oldMode: '100644',
      newMode: '100644',
    });

    expect(delta._unsafeUnwrap()).toEqual({ kind: 'none' });
    expect(publicApi.classifyQaDelta({ relation: 'ahead', changes: [change] })).toEqual({
      kind: 'other',
      reason: 'not_suite_file',
      paths: ['apps/api/src/index.ts'],
    });
  });
});
