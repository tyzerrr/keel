import { describe, expect, it } from 'vitest';

describe('@keel/e2e 公開 API', () => {
  it('内部スキーマを公開せず利用者向けの関数と定数のみを named export する', async () => {
    const publicApi = await import('./index.js');

    expect(Object.keys(publicApi).sort()).toEqual([
      'DEFAULT_QA_API_URL',
      'DEFAULT_QA_BASE_URL',
      'DEFAULT_QA_SCENARIO',
      'DEFAULT_QA_SESSION',
      'DEFAULT_SERVER_ERROR_ALLOWANCE',
      'createErrorCollector',
      'createKeelTest',
      'newConsoleErrorMessage',
      'newQaFixture',
      'newQaSessionCookies',
      'newQaSessionHeaders',
      'parseObservedResponse',
      'parseQaApiPath',
      'parseQaBaseUrl',
      'parseQaRole',
      'parseQaScenario',
      'parseQaSession',
      'parseServerErrorAllowance',
    ]);
  });
});
