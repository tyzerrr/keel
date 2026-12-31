import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noHttpStatusBranchingRule } from './no-http-status-branching.ts';

const ruleTester = newRuleTester();

const WEB_FILE = '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx';
const WEB_TS_FILE = '/repo/apps/web/src/shared/session.ts';
const error = [{ messageId: 'noHttpStatusBranching' }] as const;

ruleTester.run('no-http-status-branching', noHttpStatusBranchingRule, {
  valid: [
    ...newBypassSnippets({
      target: 'query.status',
      use: (x) => `export const f = (query: { status: string }) => ${x} === 'pending';`,
      filename: WEB_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    ...newBypassSnippets({
      target: 'row.count',
      use: (x) => `export const f = (row: { count: number }) => ${x} === 409;`,
      filename: WEB_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    ...newBypassSnippets({
      target: "['pending', 'error'].includes",
      args: 'query.status',
      use: (call) => `export const f = (query: { status: string }) => ${call};`,
      filename: WEB_TS_FILE,
      covers: [
        'wrapper',
        'branch',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
    }),
    {
      name: 'let で宣言された status 変数は追跡しない',
      filename: WEB_TS_FILE,
      code: 'export const f = (error: ApiError) => { let s = 0; s = error.status; return s === 409; };',
    },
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
    {
      name: '引数で分割代入した文字列 status の比較は許可される',
      filename: WEB_FILE,
      code: "export const f = ({ status }: { status: string }) => status === 'pending';",
    },
    {
      name: 'status の内側から分割代入した別プロパティは追跡しない',
      filename: WEB_FILE,
      code: 'const { status: { code } } = x; export const f = code === 409;',
    },
    {
      name: '分割代入した引数を再代入した場合は追跡しない',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: ApiError) => { status = 0; return status === 409; };',
    },
    {
      name: '既定値付きの分割代入引数を再代入した場合も追跡しない',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: P = {}) => { status = 0; return status === 409; };',
    },
    {
      name: '再代入した分割代入引数を const の別名で受けても追跡しない',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: P) => { status = 0; const s = status; return s === 409; };',
    },
    {
      name: '再代入した既定値付きの分割代入引数を const の別名で受けても追跡しない',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: P = {}) => { status = 0; const s = status; return s === 409; };',
    },
    {
      name: '再代入した分割代入引数を ?? で受けても追跡しない',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: P) => { status = 0; return (status ?? 0) === 409; };',
    },
    {
      name: '再代入した分割代入引数を ?? と Number で受けても追跡しない',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: P) => { status = 0; return Number(status ?? 0) === 409; };',
    },
    {
      name: 'ユーザー定義の Number 関数は変換として扱わない',
      filename: WEB_FILE,
      code: 'const Number = (value: unknown) => 0; export const f = (error: ApiError) => Number(error.status) === 409;',
    },
    {
      name: 'import した同名の Set はグローバルの Set として扱わない',
      filename: WEB_TS_FILE,
      code: "import { Set } from './set.ts'; export const f = (error: ApiError) => new Set([401, 409]).has(error.status);",
    },
    {
      name: 'HTTP ステータス範囲外の値を持つ定数オブジェクトとの比較は許可される',
      filename: WEB_FILE,
      code: 'const LIMITS = { MAX: 1000 } as const; export const f = (error: ApiError) => error.status === LIMITS.MAX;',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'error.status',
      use: (x) => `export const f = (error: ApiError) => ${x} === 409;`,
      filename: WEB_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      except: ['reassignedAlias'],
      errors: error,
    }),
    ...newBypassCases({
      target: '409',
      use: (x) => `export const f = (error: ApiError) => error.status === ${x};`,
      filename: WEB_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      except: ['reassignedAlias'],
      errors: error,
    }),
    ...newBypassCases({
      target: '[401, 403].includes',
      args: 'error.status',
      use: (call) => `export const f = (error: ApiError) => ${call};`,
      filename: WEB_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      except: ['reassignedAlias'],
      errors: error,
    }),
    ...newBypassCases({
      target: 'new Set([401, 409]).has',
      args: 'error.status',
      use: (call) => `export const f = (error: ApiError) => ${call};`,
      filename: WEB_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      except: ['reassignedAlias'],
      errors: error,
    }),
    {
      name: '循環する const 束縛を含んでも停止し、HTTP ステータス分岐を検出する',
      filename: WEB_TS_FILE,
      code: 'const first = second(input); const second = first(input); export const f = (error: ApiError) => (first ?? error.status) === (first ?? 409);',
      errors: error,
    },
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
      name: 'shared/ 配下のファイルでも検出する',
      filename: '/repo/apps/web/src/shared/session.ts',
      code: 'export const f = (error: ApiError) => error.status === 401;',
      errors: error,
    },
    {
      name: 'shared/api-client.ts も例外にしない',
      filename: '/repo/apps/web/src/shared/api-client.ts',
      code: 'export const isNoContent = (response: Response) => response.status === 204;',
      errors: error,
    },
    {
      name: '関数引数で分割代入した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: StructuredApiError) => status === 409;',
      errors: error,
    },
    {
      name: 'コールバック引数で分割代入した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (result: R) => result.match(() => false, ({ status }) => status === 409);',
      errors: error,
    },
    {
      name: 'デフォルト値付きで分割代入した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const { status = 0 } = error; return status === 409; };',
      errors: error,
    },
    {
      name: 'ネストした分割代入の status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (state: State) => { const { error: { status } } = state; return status === 409; };',
      errors: error,
    },
    {
      name: 'テンプレートリテラルの計算キーで分割代入した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const { [`status`]: s } = error; return s === 409; };',
      errors: error,
    },
    {
      name: '(error?.status ?? 0) >= 500 を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError | undefined) => (error?.status ?? 0) >= 500;',
      errors: error,
    },
    {
      name: '三項演算子で退避した status を検出する',
      filename: WEB_FILE,
      code: "export const f = (error: ApiError) => { const s = error.kind === 'ApiError' ? error.status : 0; return s === 409; };",
      errors: error,
    },
    {
      name: '2 段の const 別名を経由した status を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => { const a = error.status; const b = a; return b === 409; };',
      errors: error,
    },
    {
      name: 'Number(error.status) === 409 を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => Number(error.status) === 409;',
      errors: error,
    },
    {
      name: '+error.status === 409 を検出する',
      filename: WEB_FILE,
      code: 'export const f = (error: ApiError) => +error.status === 409;',
      errors: error,
    },
    {
      name: 'as const の定数オブジェクト HTTP_STATUS.CONFLICT との比較を検出する',
      filename: WEB_FILE,
      code: 'const HTTP_STATUS = { CONFLICT: 409 } as const; export const f = (error: ApiError) => error.status === HTTP_STATUS.CONFLICT;',
      errors: error,
    },
    {
      name: 'Object.freeze の定数オブジェクトとの比較を検出する',
      filename: WEB_FILE,
      code: "const HTTP_STATUS = Object.freeze({ CONFLICT: 409 }); export const f = (error: ApiError) => error.status === HTTP_STATUS['CONFLICT'];",
      errors: error,
    },
    {
      name: '定数オブジェクトから分割代入した定数との比較を検出する',
      filename: WEB_FILE,
      code: 'const HTTP_STATUS = { CONFLICT: 409 } as const; const { CONFLICT } = HTTP_STATUS; export const f = (error: ApiError) => error.status === CONFLICT;',
      errors: error,
    },
    {
      name: 'new Set(AUTH_STATUSES).has(error.status) を検出する',
      filename: WEB_FILE,
      code: 'const AUTH_STATUSES = [401, 403]; export const f = (error: ApiError) => new Set(AUTH_STATUSES).has(error.status);',
      errors: error,
    },
    {
      name: '[...AUTH_STATUSES].includes(error.status) を検出する',
      filename: WEB_FILE,
      code: 'const AUTH_STATUSES = [401, 403]; export const f = (error: ApiError) => [...AUTH_STATUSES].includes(error.status);',
      errors: error,
    },
    {
      name: '内側でシャドーイングされても宣言側スコープの定数で CODES.includes を検出する',
      filename: WEB_FILE,
      code: 'const CONFLICT = 409; const CODES = [CONFLICT]; export const f = (CONFLICT: string, error: ApiError) => CODES.includes(error.status);',
      errors: error,
    },
    {
      name: 'globalThis.Number で変換した status を検出する',
      filename: WEB_TS_FILE,
      code: 'export const f = (error: ApiError) => globalThis.Number(error.status) === 409;',
      errors: error,
    },
    {
      name: 'globalThis.Set の has を検出する',
      filename: WEB_TS_FILE,
      code: 'export const f = (error: ApiError) => new globalThis.Set([401, 409]).has(error.status);',
      errors: error,
    },
    {
      name: 'globalThis.Object.freeze の定数オブジェクトとの比較を検出する',
      filename: WEB_TS_FILE,
      code: 'const HTTP = globalThis.Object.freeze({ CONFLICT: 409 }); export const f = (error: ApiError) => error.status === HTTP.CONFLICT;',
      errors: error,
    },
    {
      name: '再代入した引数と error.status の分岐では error.status を検出する',
      filename: WEB_FILE,
      code: 'export const f = ({ status }: P, error: ApiError) => { status = 0; return (status ?? error.status) === 409; };',
      errors: error,
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/InvoicePage.tsx',
      code: "import React from 'react'; const list = React.useContext(ListContext); export const f = (error: ApiError) => list.includes.call([401, 403], error.status); export const View = () => <i />;",
      errors: [{ messageId: 'noHttpStatusBranching' }],
    },
  ],
});

describe('no-http-status-branching のメッセージ', () => {
  it('error.code の案内例に STATE_CONFLICT を含める', () => {
    const message = noHttpStatusBranchingRule.meta.messages.noHttpStatusBranching;

    expect(message).toContain("'STATE_CONFLICT'");
  });
});
