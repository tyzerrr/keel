import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noNeverthrowInstanceofRule } from './no-neverthrow-instanceof.ts';

const ruleTester = newRuleTester();

const RUNTIME_FILE = '/repo/packages/runtime/src/qa-seed.ts';

ruleTester.run('no-neverthrow-instanceof', noNeverthrowInstanceofRule, {
  valid: [
    ...newBypassSnippets({
      target: 'custom.ResultAsync',
      prelude: "import * as custom from './custom-result.ts';",
      use: (x) => `export const check = (value: unknown) => value instanceof ${x};`,
      filename: RUNTIME_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    {
      name: 'neverthrow のクラス以外の export に対する instanceof は対象外',
      filename: RUNTIME_FILE,
      code: "import * as nt from 'neverthrow'; export const check = (value: unknown) => value instanceof nt.Result;",
    },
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
    ...newBypassCases({
      target: 'nt.ResultAsync',
      prelude: "import * as nt from 'neverthrow';",
      use: (x) => `export const check = (value: unknown) => value instanceof ${x};`,
      filename: RUNTIME_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } }],
    }),
    ...newBypassCases({
      target: 'NtOk',
      prelude: "import { Ok as NtOk } from 'neverthrow';",
      use: (x) => `export const check = (value: unknown) => value instanceof ${x};`,
      filename: RUNTIME_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'Ok' } }],
    }),
    ...newBypassCases({
      target: "require('neverthrow')",
      use: (x) => `export const check = (value: unknown) => value instanceof ${x}.Err;`,
      filename: RUNTIME_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'Err' } }],
    }),
    {
      name: '.test.jsx はテストファイルの除外対象に含めず、これまでどおり検査する',
      filename: '/repo/apps/web/src/features/invoice/View.test.jsx',
      code: "import { Ok } from 'neverthrow'; export const check = (value) => value instanceof Ok;",
      errors: [{ messageId: 'noNeverthrowInstanceof', data: { name: 'Ok' } }],
    },
    {
      name: '動的 import と default を経由したクラスもエラーになる',
      filename: RUNTIME_FILE,
      code: "import * as nt from 'neverthrow'; const { ResultAsync } = await import('neverthrow'); export const check = (value: unknown) => value instanceof ResultAsync || value instanceof nt.default.Err;",
      errors: [
        { messageId: 'noNeverthrowInstanceof', data: { name: 'ResultAsync' } },
        { messageId: 'noNeverthrowInstanceof', data: { name: 'Err' } },
      ],
    },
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
