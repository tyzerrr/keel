import { describe, expect, expectTypeOf, it } from 'vitest';
import type { QaApiObservation, QaResponseId } from './index.ts';

describe('@keel/e2e 公開 API', () => {
  it('内部スキーマや旧 allowServerErrors を公開せず利用者向けの関数と定数のみを named export する', async () => {
    const publicApi = await import('./index.ts');

    expect(Object.keys(publicApi).sort()).toEqual([
      'DEFAULT_QA_API_URL',
      'DEFAULT_QA_BASE_URL',
      'DEFAULT_QA_SCENARIO',
      'DEFAULT_QA_SESSION',
      'DEFAULT_QA_WEB_URL',
      'GENERIC_INTERNAL_ERROR_MESSAGE',
      'createErrorCollector',
      'createKeelTest',
      'extractLeakDetectorTenantContext',
      'inspectApiResponseLeaks',
      'newConsoleErrorMessage',
      'newKeelQaPlaywrightConfig',
      'newQaSessionCookies',
      'newQaSessionHeaders',
      'newRuleViolationMessage',
      'parseExpectedResponseRule',
      'parseObservedResponse',
      'parseOpenApiPathTemplate',
      'parseQaApiPath',
      'parseQaBaseUrl',
      'parseQaIsoDateTime',
      'parseQaRole',
      'parseQaScenario',
      'parseQaSession',
      'parseRequestUrl',
    ]);
  });

  it('QaApiObservation の responseIds の要素の型を QaResponseId として公開する', () => {
    expectTypeOf<
      NonNullable<QaApiObservation['responseIds']>[number]
    >().toEqualTypeOf<QaResponseId>();
  });
});
