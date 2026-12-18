import { describe, expect, it } from 'vitest';
import * as publicApi from './index.js';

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
        'FeatureMapSchema',
        'FeatureUiElementSchema',
        'KeelProjectConfigSchema',
        'LintOptionsSchema',
        'LintReportSchema',
        'StreamTextSchema',
        'VerifyOptionsSchema',
        'VerifyReportSchema',
        'extractFeatureMap',
        'newCheckResult',
        'newExecParams',
        'runCli',
        'runExec',
        'runLint',
        'runVerify',
      ].sort(),
    );
  });
});
