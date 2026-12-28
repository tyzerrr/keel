import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireIdempotencyStoreInAppRule } from './require-idempotency-store-in-app.ts';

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

ruleTester.run('require-idempotency-store-in-app', requireIdempotencyStoreInAppRule, {
  valid: [
    {
      name: 'idempotencyStore を明示した createKeelApp 呼び出しは許可される',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp } from '@keel/runtime/http'; export const createApp = (options) => createKeelApp({ ...(options.authMiddleware === undefined ? {} : { authMiddleware: options.authMiddleware }), idempotencyStore: container.idempotencyStore });",
    },
    {
      name: 'ショートハンドでの idempotencyStore 指定は許可される',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp } from '@keel/runtime'; export const createApp = (idempotencyStore) => createKeelApp({ idempotencyStore });",
    },
    {
      name: '__qa 配下およびテストファイルは対象外',
      filename: '/repo/apps/api/src/__qa/qa-app.ts',
      code: "import { createKeelApp } from '@keel/runtime/http'; export const app = createKeelApp({});",
    },
    {
      name: '無関係なモジュールの createKeelApp は対象外',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp } from './local'; export const app = createKeelApp({});",
    },
  ],
  invalid: [
    {
      name: 'idempotencyStore を省略するとエラーになる',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp } from '@keel/runtime/http'; export const createApp = (options) => createKeelApp({ authMiddleware: options.authMiddleware });",
      errors: [{ messageId: 'missingIdempotencyStore' }],
    },
    {
      name: '引数なし・非オブジェクトリテラル・idempotencyStore の後ろのスプレッドはエラーになる',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp } from '@keel/runtime/http'; export const a = () => createKeelApp(); export const b = (opts) => createKeelApp(opts); export const c = (store, extra) => createKeelApp({ idempotencyStore: store, ...extra });",
      errors: [
        { messageId: 'missingIdempotencyStore' },
        { messageId: 'missingIdempotencyStore' },
        { messageId: 'missingIdempotencyStore' },
      ],
    },
    {
      name: 'idempotencyStore に undefined / void 0 / null を渡すとエラーになる',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp } from '@keel/runtime/http'; export const a = () => createKeelApp({ idempotencyStore: undefined }); export const b = () => createKeelApp({ idempotencyStore: void 0 }); export const c = () => createKeelApp({ idempotencyStore: null });",
      errors: [
        { messageId: 'missingIdempotencyStore' },
        { messageId: 'missingIdempotencyStore' },
        { messageId: 'missingIdempotencyStore' },
      ],
    },
    {
      name: '別名 import・名前空間 import・分割代入・const 別名・間接 .call はエラーになる',
      filename: '/repo/apps/api/src/app.ts',
      code: "import { createKeelApp as makeApp } from '@keel/runtime/http'; import * as http from '@keel/runtime/http'; const { createKeelApp: destructured } = http; const alias = makeApp; export const a = () => alias({}); export const b = () => destructured({}); export const c = () => http.createKeelApp.call(null, { idempotencyStore: store });",
      errors: [
        { messageId: 'missingIdempotencyStore' },
        { messageId: 'missingIdempotencyStore' },
        { messageId: 'missingIdempotencyStore' },
      ],
    },
  ],
});
