import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noHttpStatusBranchingRule } from './no-http-status-branching.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

const WEB_FILE = '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx';
const error = [{ messageId: 'noHttpStatusBranching' }] as const;

ruleTester.run('no-http-status-branching', noHttpStatusBranchingRule, {
  valid: [
    {
      name: 'error.kind と error.code による分岐は許可される',
      filename: WEB_FILE,
      code: "export const isConflict = (error: ApiError) => error.kind === 'ApiError' && error.code === 'ABORTED';",
    },
    {
      name: 'HTTP ステータスを文字列として表示するだけなら許可される',
      filename: WEB_FILE,
      code: 'export const label = (error: ApiError) => `HTTP ${error.status}`;',
    },
    {
      name: 'TanStack Query の status 文字列との比較は許可される',
      filename: WEB_FILE,
      code: "export const loading = (query: { status: string }) => query.status === 'pending';",
    },
    {
      name: '分割代入した query status の文字列比較は許可される',
      filename: WEB_FILE,
      code: "const { status } = useQuery(options); export const loading = status === 'error';",
    },
    {
      name: 'HTTP ステータス範囲外の数値との比較は許可される',
      filename: WEB_FILE,
      code: 'export const f = (job: { status: number }) => job.status === 0 || job.status > 1000;',
    },
    {
      name: 'status 以外のプロパティと 409 の比較は許可される',
      filename: WEB_FILE,
      code: 'export const f = (row: { count: number }) => row.count === 409;',
    },
    {
      name: 'shared/api-client.ts では HTTP ステータスの判定が許可される',
      filename: '/repo/apps/web/src/shared/api-client.ts',
      code: 'export const isNoContent = (response: Response) => response.status === 204;',
    },
    {
      name: 'テストファイルでは HTTP ステータスの判定が許可される',
      filename: '/repo/apps/web/src/features/clients/api.test.ts',
      code: 'expect(error.status === 409).toBe(true);',
    },
    {
      name: 'apps/web/src 以外 (API サーバー) では HTTP ステータスの判定が許可される',
      filename: '/repo/apps/api/src/app.ts',
      code: 'export const isBadRequest = (error: { status: number }) => error.status === 400;',
    },
    {
      name: 'let で宣言された数値は定数として追跡しない',
      filename: WEB_FILE,
      code: 'let limit = 409; export const f = (error: ApiError) => error.status === limit;',
    },
    {
      name: '文字列の case を持つ switch は許可される',
      filename: WEB_FILE,
      code: "export const f = (query: { status: string }) => { switch (query.status) { case 'pending': return 1; default: return 0; } };",
    },
    {
      name: '数値以外の配列の includes は許可される',
      filename: WEB_FILE,
      code: "export const f = (query: { status: string }) => ['pending', 'error'].includes(query.status);",
    },
  ],
  invalid: [
    {
      name: 'Grok #28: error.status === 409 と error.code の OR 分岐を検出する',
      filename: WEB_FILE,
      code: "export const isConflict = (error: ApiError) => (error.status === 409 || error.code === 'ABORTED');",
      errors: error,
    },
    {
      name: "Grok #28: error.kind === 'ApiError' && error.status === 401 を検出する",
      filename: WEB_FILE,
      code: "export const isUnauthorized = (error: ApiError) => error.kind === 'ApiError' && error.status === 401;",
      errors: error,
    },
    {
      name: 'オプショナルチェーンの error?.status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError | undefined) => error?.status === 409;',
      errors: error,
    },
    {
      name: "ブラケット記法の error['status'] を検出する",
      filename: WEB_FILE,
      code: "export const f = (error: ApiError) => error['status'] !== 404;",
      errors: error,
    },
    {
      name: '左右を入れ替えた比較を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => 403 == error.status;',
      errors: error,
    },
    {
      name: '大小比較による範囲判定を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => error.status >= 500;',
      errors: error,
    },
    {
      name: '分割代入した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const { status } = error; return status === 409; };',
      errors: error,
    },
    {
      name: '別名で分割代入した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const { status: code } = error; return code === 409; };',
      errors: error,
    },
    {
      name: 'ローカル変数に退避した error.status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const s = error.status; return s === 401; };',
      errors: error,
    },
    {
      name: 'switch (error.status) の case 409 を検出する',
      filename: WEB_FILE,
      code: "export const f = (error: ApiError) => { switch (error.status) { case 409: return 'conflict'; default: return 'other'; } };",
      errors: error,
    },
    {
      name: '[401, 403].includes(error.status) を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => [401, 403].includes(error.status);',
      errors: error,
    },
    {
      name: 'new Set([401, 409]).has(status) を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const { status } = error; return new Set([401, 409]).has(status); };',
      errors: error,
    },
    {
      name: '定数に退避した数値配列の includes を検出する',
      filename: WEB_FILE,
      code: 'const AUTH_STATUSES = [401, 403]; export const f = (error: ApiError) => AUTH_STATUSES.includes(error.status);',
      errors: error,
    },
    {
      name: 'const CONFLICT = 409 と error.status の比較を検出する',
      filename: WEB_FILE,
      code: 'const CONFLICT = 409; export const f = (error: ApiError) => error.status === CONFLICT;',
      errors: error,
    },
    {
      name: 'as const や satisfies を挟んだ比較も検出する',
      filename: WEB_FILE,
      code: 'const CONFLICT = 409 as const; export const f = (error: ApiError) => (error.status satisfies number) === CONFLICT;',
      errors: error,
    },
    {
      name: 'shared/ 配下の api-client 以外のファイルでも検出する',
      filename: '/repo/apps/web/src/shared/session.ts',
      code: 'export const f = (error: ApiError) => error.status === 401;',
      errors: error,
    },
  ],
});
