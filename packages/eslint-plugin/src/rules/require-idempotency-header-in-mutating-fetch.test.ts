import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireIdempotencyHeaderInMutatingFetchRule } from './require-idempotency-header-in-mutating-fetch.ts';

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

ruleTester.run(
  'require-idempotency-header-in-mutating-fetch',
  requireIdempotencyHeaderInMutatingFetchRule,
  {
    valid: [
      {
        name: 'init 省略の GET apiFetch は許可される',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { apiFetch } from '../../shared/api-client.ts'; export const fetchClient = (id) => apiFetch(`/api/clients/${id}`, ClientSchema);",
      },
      {
        name: 'method が GET / HEAD または signal のみの apiFetch は許可される',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { apiFetch } from '../../shared/api-client.ts'; export const a = (signal) => apiFetch('/api/clients', Schema, { signal }); export const b = () => apiFetch('/api/clients', Schema, { method: 'GET' }); export const c = () => apiFetch('/api/clients', Schema, { method: 'HEAD' });",
      },
      {
        name: 'POST で [IDEMPOTENCY_KEY_HEADER]: idempotencyKey または動的 const 変数を渡す呼び出しは許可される',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { IDEMPOTENCY_KEY_HEADER } from '@keel/runtime/idempotency'; import { apiFetch } from '../../shared/api-client.ts'; export const createClient = (input, idempotencyKey) => { const key = input.idempotencyKey; return apiFetch('/api/clients', ClientSchema, { method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, body: JSON.stringify(input) }) && apiFetch('/api/clients', ClientSchema, { method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: key } }); };",
      },
      {
        name: 'ヘッダキーの小文字リテラルや IDEMPOTENCY_KEY_HEADER の直前スプレッドは許可される',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { apiFetch } from '../../shared/api-client.ts'; export const patch = (key, extra) => apiFetch('/api/clients', Schema, { method: 'patch', headers: { ...extra, 'idempotency-key': key } });",
      },
      {
        name: 'shared/api-client.ts は対象外',
        filename: '/repo/apps/web/src/shared/api-client.ts',
        code: "import { apiFetch } from './api-client.ts'; export const run = () => apiFetch('/api/x', Schema, { method: 'POST' });",
      },
      {
        name: 'テストファイル (*.test.ts) は対象外',
        filename: '/repo/apps/web/src/features/clients/api.test.ts',
        code: "import { apiFetch } from '../../shared/api-client.ts'; export const run = () => apiFetch('/api/x', Schema, { method: 'POST' });",
      },
      {
        name: '無関係なモジュールの apiFetch は対象外',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { apiFetch } from './other'; export const run = () => apiFetch('/api/x', Schema, { method: 'POST' });",
      },
    ],
    invalid: [
      {
        name: 'POST 呼び出しで headers が欠落するとエラーになる',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { apiFetch } from '../../shared/api-client.ts'; export const createClient = (input) => apiFetch('/api/clients', ClientSchema, { method: 'POST', body: JSON.stringify(input) });",
        errors: [{ messageId: 'missingIdempotencyHeader' }],
      },
      {
        name: '固定文字列キー・テンプレートリテラル・null・undefined のヘッダ値はエラーになる',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { IDEMPOTENCY_KEY_HEADER } from '@keel/runtime/idempotency'; import { apiFetch } from '../../shared/api-client.ts'; export const a = () => apiFetch('/api/a', Schema, { method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: 'fixed' } }); export const b = () => apiFetch('/api/b', Schema, { method: 'PUT', headers: { 'Idempotency-Key': `fixed` } }); export const c = () => apiFetch('/api/c', Schema, { method: 'DELETE', headers: { [IDEMPOTENCY_KEY_HEADER]: undefined } }); export const d = () => apiFetch('/api/d', Schema, { method: 'PATCH', headers: { [IDEMPOTENCY_KEY_HEADER]: null } });",
        errors: [
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
        ],
      },
      {
        name: 'const 変数経由の固定文字列・undefined・null ヘッダ値と引数スプレッドはエラーになる',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { IDEMPOTENCY_KEY_HEADER } from '@keel/runtime/idempotency'; import { apiFetch } from '../../shared/api-client.ts'; const FIXED = 'fixed'; const UNDEF = undefined; const NULL_KEY = null; export const a = () => apiFetch('/api/a', Schema, { method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: FIXED } }); export const b = () => apiFetch('/api/b', Schema, { method: 'PUT', headers: { [IDEMPOTENCY_KEY_HEADER]: UNDEF } }); export const c = () => apiFetch('/api/c', Schema, { method: 'DELETE', headers: { [IDEMPOTENCY_KEY_HEADER]: NULL_KEY } }); export const d = (args) => apiFetch(...args); export const e = (rest) => apiFetch('/api/a', ...rest);",
        errors: [
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
        ],
      },
      {
        name: '非リテラル init・スプレッド付き init・動的 method・new Headers・末尾スプレッド付き headers はエラーになる',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { IDEMPOTENCY_KEY_HEADER } from '@keel/runtime/idempotency'; import { apiFetch } from '../../shared/api-client.ts'; export const a = (init) => apiFetch('/api/a', Schema, init); export const b = (extra) => apiFetch('/api/b', Schema, { ...extra }); export const c = (m) => apiFetch('/api/c', Schema, { method: m }); export const d = () => apiFetch('/api/d', Schema, { method: 'POST', headers: new Headers() }); export const e = (k, extra) => apiFetch('/api/e', Schema, { method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: k, ...extra } });",
        errors: [
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
        ],
      },
      {
        name: '別名 import・名前空間 import・const 別名・間接 .call はエラーになる',
        filename: '/repo/apps/web/src/features/clients/api.ts',
        code: "import { apiFetch as request } from '../../shared/api-client.ts'; import * as client from '../../shared/api-client.ts'; const alias = request; export const a = () => alias('/api/a', Schema, { method: 'POST' }); export const b = () => client.apiFetch.call(null, '/api/b', Schema);",
        errors: [
          { messageId: 'missingIdempotencyHeader' },
          { messageId: 'missingIdempotencyHeader' },
        ],
      },
    ],
  },
);
