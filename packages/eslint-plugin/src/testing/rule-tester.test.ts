import type { RunnerTask, RunnerTestCase } from 'vitest';
import { describe, expect, it } from 'vitest';
import { createRule } from '../create-rule.ts';
import { newRuleTester, newTypedRuleTester } from './rule-tester.ts';

const requireTypeInformationRule = createRule({
  name: 'require-type-information',
  meta: {
    type: 'problem',
    docs: { description: 'Report files linted without type information' },
    schema: [],
    messages: { missing: '型情報がありません。' },
  },
  create: (context) => ({
    Program(node) {
      if (!context.sourceCode.parserServices?.program) {
        context.report({ node, messageId: 'missing' });
      }
    },
  }),
});

const code = 'export const a = 1;';

newRuleTester().run('untyped', requireTypeInformationRule, {
  valid: [],
  invalid: [{ name: '型情報なし', filename: 'file.ts', code, errors: [{ messageId: 'missing' }] }],
});

newTypedRuleTester().run('typed', requireTypeInformationRule, {
  valid: [{ name: '型情報あり', filename: 'file.ts', code }],
  invalid: [],
});

const listTestCases = (tasks: readonly RunnerTask[]): readonly RunnerTestCase[] =>
  tasks.flatMap((task) => (task.type === 'suite' ? listTestCases(task.tasks) : [task]));

const readTimeouts = (tasks: readonly RunnerTask[], name: string): readonly number[] =>
  listTestCases(tasks)
    .filter((testCase) => testCase.name === name)
    .map((testCase) => testCase.timeout);

describe('RuleTester の共通セットアップ', () => {
  it('型情報付きのテストだけタイムアウトを延ばす', ({ task }) => {
    expect(readTimeouts(task.file.tasks, '型情報あり')).toEqual([30_000]);
    expect(readTimeouts(task.file.tasks, '型情報なし')).toEqual([5_000]);
  });
});
