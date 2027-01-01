import { describe, expect, it } from 'vitest';
import { isQaSuitePath, QA_E2E_ROOT, QA_SUITE_ROOT } from './qa-suite-path.ts';

describe('QA スイートの置き場所', () => {
  it('スイートは、--qa-sha のガードが守る e2e の中の e2e/qa に置く', () => {
    expect(QA_E2E_ROOT).toBe('e2e');
    expect(QA_SUITE_ROOT).toBe('e2e/qa');
  });
});

describe('isQaSuitePath', () => {
  it.each([
    'e2e/qa/clients.list.qa.spec.ts',
    'e2e/qa/clients/list.qa.spec.ts',
    'e2e/qa/.eslintrc',
    'e2e/qa/..clients.qa.spec.ts',
    'e2e/qa/請求書 一覧.qa.spec.ts',
  ])('e2e/qa の下のファイル %j はスイートに入る', (path) => {
    expect(isQaSuitePath(path)).toBe(true);
  });

  it.each([
    'apps/api/src/index.ts',
    'e2e/fixtures.ts',
    'e2e/smoke.spec.ts',
    'e2e/qa.ts',
    'e2e/qa-extra/clients.qa.spec.ts',
    'apps/web/e2e/qa/clients.qa.spec.ts',
    'package.json',
  ])('e2e/qa の外のファイル %j はスイートに入らない', (path) => {
    expect(isQaSuitePath(path)).toBe(false);
  });

  it.each(['E2E/qa/clients.qa.spec.ts', 'e2e/QA/clients.qa.spec.ts', 'e2e/Qa/clients.qa.spec.ts'])(
    '大文字と小文字が違う %j は、同じ場所を指しうる環境でもスイートに入れない',
    (path) => {
      expect(isQaSuitePath(path)).toBe(false);
    },
  );

  it.each([
    'e2e/qa/../fixtures.ts',
    'e2e/qa/clients/../../fixtures.ts',
    'e2e/qa/..',
    'e2e/qa/./clients.qa.spec.ts',
    'e2e/qa//clients.qa.spec.ts',
    'e2e/qa/clients/',
    './e2e/qa/clients.qa.spec.ts',
    '/e2e/qa/clients.qa.spec.ts',
    'e2e/qa/..\\fixtures.ts',
    'e2e\\qa\\clients.qa.spec.ts',
    ' e2e/qa/clients.qa.spec.ts',
    '"e2e/qa/clients.qa.spec.ts"',
    'ｅ2e/qa/clients.qa.spec.ts',
    'e2e/qa\u200b/clients.qa.spec.ts',
    'e2e\u2215qa\u2215clients.qa.spec.ts',
  ])('正規の形でない %j はスイートに入れない', (path) => {
    expect(isQaSuitePath(path)).toBe(false);
  });

  it.each([
    'e2e/qa/.. /fixtures.ts',
    'e2e/qa/.../fixtures.ts',
    'e2e/qa/. ./fixtures.ts',
    'e2e/qa/clients /list.qa.spec.ts',
    'e2e/qa/clients./list.qa.spec.ts',
    'e2e/qa/clients.qa.spec.ts ',
    'e2e/qa/clients.qa.spec.ts.',
    'e2e/qa/..\t/fixtures.ts',
    'e2e/qa/clients\u00a0/list.qa.spec.ts',
    'e2e/qa/clients.qa.spec.ts\u3000',
  ])(
    '段の終わりの空白やドットを落とす環境で、別の場所を指しうる %j はスイートに入れない',
    (path) => {
      expect(isQaSuitePath(path)).toBe(false);
    },
  );

  it.each(['', 'e2e', 'e2e/qa', 'e2e/qa/'])(
    'ディレクトリそのもの %j はスイートに入れない',
    (path) => {
      expect(isQaSuitePath(path)).toBe(false);
    },
  );
});
