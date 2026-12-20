import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noNeverthrowInstanceofRule } from './no-neverthrow-instanceof.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

ruleTester.run('no-neverthrow-instanceof', noNeverthrowInstanceofRule, {
  valid: [
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { ResultAsync } from 'neverthrow';",
        "export const check = (value: unknown) => typeof value === 'object' && value !== null && 'then' in value;",
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: 'export const check = (value: unknown) => value instanceof Error;',
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        'declare const ResultAsync: new () => object;',
        'export const check = (value: unknown) => value instanceof ResultAsync;',
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import type { ResultAsync } from 'neverthrow';",
        'declare const ResultAsync: new () => object;',
        'export const check = (value: unknown) => value instanceof ResultAsync;',
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { type ResultAsync } from 'neverthrow';",
        'declare const ResultAsync: new () => object;',
        'export const check = (value: unknown) => value instanceof ResultAsync;',
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { ResultAsync } from './custom-result.js';",
        'export const check = (value: unknown) => value instanceof ResultAsync;',
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { ResultAsync } from 'neverthrow';",
        'export const check = (value: unknown, ResultAsync: new () => object) => value instanceof ResultAsync;',
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.test.ts',
      code: [
        "import { ResultAsync } from 'neverthrow';",
        'export const check = (value: unknown) => value instanceof ResultAsync;',
      ].join('\n'),
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.spec.ts',
      code: [
        "import { Ok } from 'neverthrow';",
        'export const check = (value: unknown) => value instanceof Ok;',
      ].join('\n'),
    },
  ],
  invalid: [
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { ResultAsync } from 'neverthrow';",
        'export const check = (value: unknown) => value instanceof ResultAsync;',
      ].join('\n'),
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } }],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { Ok as NtOk, Err } from 'neverthrow';",
        'export const check = (value: unknown) => value instanceof NtOk || value instanceof Err;',
      ].join('\n'),
      errors: [
        { messageId: 'noNeverthrowInstanceof', data: { name: 'Ok' } },
        { messageId: 'noNeverthrowInstanceof', data: { name: 'Err' } },
      ],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import * as nt from 'neverthrow';",
        "export const check = (value: unknown) => value instanceof nt.ResultAsync || value instanceof nt['Ok'];",
      ].join('\n'),
      errors: [
        { messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } },
        { messageId: 'noNeverthrowInstanceof', data: { name: 'Ok' } },
      ],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import nt from 'neverthrow';",
        'export const check = (value: unknown) => value instanceof nt.ResultAsync;',
      ].join('\n'),
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } }],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import { ResultAsync } from 'neverthrow';",
        'const RA = ResultAsync;',
        'export const check = (value: unknown) => value instanceof RA;',
      ].join('\n'),
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } }],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import * as nt from 'neverthrow';",
        'const mod = nt;',
        'const { ResultAsync: RA } = mod;',
        'const ErrCtor = nt.Err;',
        'export const check = (value: unknown) => value instanceof RA || value instanceof ErrCtor;',
      ].join('\n'),
      errors: [
        { messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } },
        { messageId: 'noNeverthrowInstanceof', data: { name: 'Err' } },
      ],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.cjs',
      code: [
        "const { ResultAsync: RA } = require('neverthrow');",
        "const nt = require('neverthrow');",
        'module.exports = (value) => value instanceof RA || value instanceof nt.Ok;',
      ].join('\n'),
      errors: [
        { messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } },
        { messageId: 'noNeverthrowInstanceof', data: { name: 'Ok' } },
      ],
    },
    {
      filename: '/repo/packages/runtime/src/qa-seed.ts',
      code: [
        "import * as nt from 'neverthrow';",
        'export const check = (value: unknown) => value instanceof (nt?.ResultAsync);',
      ].join('\n'),
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } }],
    },
  ],
});
