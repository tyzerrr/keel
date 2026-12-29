import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

export const newRuleTester = (): RuleTester =>
  new RuleTester({
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2023,
      sourceType: 'module',
    },
  });

const TYPED_TEST_TIMEOUT_MS = 30_000;

export const newTypedRuleTester = (): Pick<RuleTester, 'run'> => {
  const ruleTester = new RuleTester({
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: {
        projectService: { allowDefaultProject: ['*.ts'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  });
  const run: RuleTester['run'] = (ruleName, rule, tests) => {
    describe('型情報付き', { timeout: TYPED_TEST_TIMEOUT_MS }, () => {
      ruleTester.run(ruleName, rule, tests);
    });
  };
  return { run };
};
