import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  QaEvidence,
  QaEvidenceAssetName,
  QaEvidenceCheckRequest,
  QaEvidenceDrop,
  QaEvidenceDropReason,
  QaEvidenceFacts,
  QaEvidenceFile,
  QaEvidenceHistory,
  QaEvidenceInconsistency,
  QaEvidenceIssue,
  QaEvidenceKind,
  QaEvidenceManifest,
  QaEvidencePath,
  QaEvidenceReleaseTag,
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
    expectTypeOf<QaEvidence['manifest']>().toEqualTypeOf<QaEvidenceManifest>();
    expectTypeOf<QaEvidence['facts']>().toEqualTypeOf<QaEvidenceFacts>();
    expectTypeOf<QaEvidenceManifest['files'][number]>().toEqualTypeOf<QaEvidenceFile>();
    expectTypeOf<QaEvidenceManifest['dropped'][number]>().toEqualTypeOf<QaEvidenceDrop>();
    expectTypeOf<QaEvidenceDrop['reason']>().toEqualTypeOf<QaEvidenceDropReason>();
  });

  it('証跡の検証と名前の関数の、引数と戻り値の型を、名前で使える', () => {
    expectTypeOf(publicApi.checkQaEvidence).parameter(0).toEqualTypeOf<QaEvidenceCheckRequest>();
    expectTypeOf(publicApi.newQaEvidenceAssetName).returns.toEqualTypeOf<QaEvidenceAssetName>();
    expectTypeOf(publicApi.resolveQaEvidenceReleaseTag)
      .returns.extract<{ readonly value: unknown }>()
      .toHaveProperty('value')
      .toEqualTypeOf<QaEvidenceReleaseTag>();
  });
});
