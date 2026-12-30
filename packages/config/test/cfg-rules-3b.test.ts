import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(configPackageDir, '../..');

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const keelEslint = new ESLint({
  cwd: repositoryRoot,
  overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
});

const lintApp = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) => messages);
};

const lintKeel = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await keelEslint.lintText(code, {
    filePath: resolve(repositoryRoot, filePath),
  });
  return results.flatMap(({ messages }) => messages);
};

const matchingMessages = (
  messages: readonly Linter.LintMessage[],
  ruleId: string,
  substring: string,
): readonly Linter.LintMessage[] =>
  messages.filter((message) => message.ruleId === ruleId && message.message.includes(substring));

const PACKAGE_PROD_PATHS = [
  'packages/shared/src/index.ts',
  'packages/shared/src/index.type.ts',
  'packages/shared/src/util.mjs',
  'packages/other/src/helper.ts',
] as const;

describe('項目 b: packages/*/src の本番コードに項目 5・7（書き換えの禁止）を掛ける', () => {
  const IMMUTABLE_DATA_FRAGMENT = 'オブジェクトや配列を書き換えないでください';
  const IMMUTABLE_ENTRY_FRAGMENT =
    'オブジェクトや配列を書き換える関数（Object.assign・defineProperty・setPrototypeOf・Reflect・Proxy・アクセサなど）を使わないでください';

  it.each([
    ['プロパティ代入 a.x = 1', 'export const f = (a: { x: number }) => { a.x = 1; };\n'],
    ['ブラケット代入 a["x"] = 1', "export const f = (a: { x: number }) => { a['x'] = 1; };\n"],
    ['複合代入 a.x += 1', 'export const f = (a: { x: number }) => { a.x += 1; };\n'],
    ['配列分割代入 [a.x] = [1]', 'export const f = (a: { x: number }) => { [a.x] = [1]; };\n'],
    [
      'オブジェクト分割代入 ({ k: a.x } = src)',
      'export const f = (a: { x: number }, src: { k: number }) => { ({ k: a.x } = src); };\n',
    ],
    [
      'for-of メンバー代入',
      'export const f = (a: { x: number }, xs: readonly number[]) => { for (a.x of xs) { void a.x; } };\n',
    ],
    [
      'for-in メンバー代入',
      'export const f = (a: { x: string }, o: Record<string, number>) => { for (a.x in o) { void a.x; } };\n',
    ],
    ['delete 演算子', 'export const f = (a: { x?: number }) => { delete a.x; };\n'],
    ['後置インクリメント a.x++', 'export const f = (a: { x: number }) => { a.x++; };\n'],
    ['前置デクリメント --a["x"]', "export const f = (a: { x: number }) => { --a['x']; };\n"],
    [
      'satisfies で包んだ左辺代入 (a.x satisfies number) = 1',
      'export const f = (a: { x: number }) => { (a.x satisfies number) = 1; };\n',
    ],
  ])('packages/*/src の本番コードで構文書き換え (%s) を禁止する', async (_label, code) => {
    for (const filePath of PACKAGE_PROD_PATHS) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        IMMUTABLE_DATA_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['arr.push(1)', 'export const f = (arr: number[]) => arr.push(1);\n'],
    ['arr.pop()', 'export const f = (arr: number[]) => arr.pop();\n'],
    ['arr.shift()', 'export const f = (arr: number[]) => arr.shift();\n'],
    ['arr.unshift(1)', 'export const f = (arr: number[]) => arr.unshift(1);\n'],
    ['arr.splice(0, 1)', 'export const f = (arr: number[]) => arr.splice(0, 1);\n'],
    ['arr.sort()', 'export const f = (arr: number[]) => arr.sort();\n'],
    ['arr.reverse()', 'export const f = (arr: number[]) => arr.reverse();\n'],
    ['arr.fill(0)', 'export const f = (arr: number[]) => arr.fill(0);\n'],
    ['arr.copyWithin(0, 1)', 'export const f = (arr: number[]) => arr.copyWithin(0, 1);\n'],
    ['ブラケット arr["push"](1)', "export const f = (arr: number[]) => arr['push'](1);\n"],
    ['オプショナル arr?.push(1)', 'export const f = (arr?: number[]) => arr?.push(1);\n'],
  ])('packages/*/src の本番コードで破壊的配列メソッド (%s) を禁止する', async (_label, code) => {
    for (const filePath of PACKAGE_PROD_PATHS) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        IMMUTABLE_DATA_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['O.assign', 'const O = Object;\nexport const x = O.assign(a, b);\n'],
    ['O["assign"]', "const O = Object;\nexport const x = O['assign'](a, b);\n"],
    ['O[`assign`]', 'const O = Object;\nexport const x = O[`assign`](a, b);\n'],
    ['const { assign } = O', 'const { assign } = O;\nexport const x = assign(a, b);\n'],
    ['O.defineProperty', "const O = Object;\nO.defineProperty(a, 'k', { value: 1 });\n"],
    ['O.defineProperties', 'const O = Object;\nO.defineProperties(a, { k: { value: 1 } });\n'],
    ['O.setPrototypeOf', 'const O = Object;\nO.setPrototypeOf(a, null);\n'],
    ['r.deleteProperty', "export const ok = r.deleteProperty(a, 'k');\n"],
    ['a.__defineGetter__', "a.__defineGetter__('k', () => 1);\n"],
    ['a.__defineSetter__', "a.__defineSetter__('k', (v: unknown) => { void v; });\n"],
    ['g.Reflect', 'export const R = g.Reflect;\n'],
    ['g["Proxy"]', "export const P = g['Proxy'];\n"],
  ])(
    'packages/*/src の本番コードで書き換え入口プロパティ (%s) を禁止する',
    async (_label, code) => {
      for (const filePath of PACKAGE_PROD_PATHS) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-properties',
          IMMUTABLE_ENTRY_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['オブジェクトリテラルの getter', 'export const o = { get x() { return 1; } };\n'],
    ['オブジェクトリテラルの setter', 'export const o = { set x(v: number) { void v; } };\n'],
  ])('packages/*/src の本番コードでアクセサ (%s) を禁止する', async (_label, code) => {
    for (const filePath of PACKAGE_PROD_PATHS) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        IMMUTABLE_ENTRY_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['packages/shared/src/index.ts', 'export const next = { ...a, x: 1 };\n'],
    [
      'packages/shared/src/index.ts',
      'export const sorted = (xs: readonly number[]) => xs.toSorted();\n',
    ],
    [
      'packages/shared/src/index.ts',
      'export const o = { assign: true, push: 1, Reflect: 2, Proxy: 3 };\n',
    ],
    [
      'packages/shared/src/index.ts',
      "export const readSort = (q: { readonly sort: 'asc' | 'desc' }) => q.sort;\nexport const pickPush = ({ push }: { readonly push: boolean }) => push;\n",
    ],
    [
      'packages/shared/src/index.ts',
      'export const o = { get() { return 1; }, set(v: number) { return v; } };\n',
    ],
    [
      'packages/shared/src/index.test.ts',
      'export const f = (a: { x: number }, arr: number[]) => { a.x = 1; arr.push(2); };\nexport const o = { get x() { return 1; } };\n',
    ],
    [
      'packages/shared/src/index.spec.ts',
      'export const g = (a: { x?: number }) => { delete a.x; return Object.assign({}, a); };\n',
    ],
    [
      'packages/shared/src/index.type.test.ts',
      'export const f = (a: { x: number }) => { a.x = 1; };\n',
    ],
    [
      'packages/other/src/helper.test.ts',
      'export const f = (arr: number[]) => arr.splice(0, 1);\n',
    ],
  ])('%s で正当な書き方・テストファイルは許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(
      messages.filter(
        (m) =>
          m.message.includes(IMMUTABLE_DATA_FRAGMENT) ||
          m.message.includes(IMMUTABLE_ENTRY_FRAGMENT),
      ),
    ).toEqual([]);
  });

  it('keel 本体の packages/* はアプリ用プリセットの対象外である', async () => {
    const code =
      'export const f = (a: { x: number }, arr: number[]) => { a.x = 1; arr.push(2); };\nexport const o = { get x() { return 1; } };\n';
    const messages = await lintKeel(code, 'packages/runtime/src/sample.ts');
    expect(
      messages.filter(
        (m) =>
          m.message.includes(IMMUTABLE_DATA_FRAGMENT) ||
          m.message.includes(IMMUTABLE_ENTRY_FRAGMENT),
      ),
    ).toEqual([]);
  });
});

describe('項目 c-1: packages/*/src にアプリ向け囲いの和と許可 import リストを適用する', () => {
  const IMPORT_RULE = 'no-restricted-imports';
  const ALLOWLIST_FRAGMENT =
    'packages/shared/src の本番コードで import できるのは相対パス・zod・neverthrow・@keel/runtime のブラウザ安全サブパス（auth-context / http-error / pagination / idempotency / record-id）のみです';

  it.each([
    ['外部パッケージ axios の値 import', "import axios from 'axios';\nexport const x = axios;\n"],
    [
      '外部パッケージ axios の型専用 import',
      "import type { AxiosInstance } from 'axios';\nexport type A = AxiosInstance;\n",
    ],
    ['外部パッケージの再 export', "export { something } from 'lodash-es';\n"],
    ['外部パッケージの型専用再 export', "export type { Foo } from 'some-pkg';\n"],
    ['外部パッケージの side-effect import', "import 'reflect-metadata';\nexport const x = 1;\n"],
    [
      '@keel/runtime ルートの import',
      "import { scopedRepo } from '@keel/runtime';\nexport const x = scopedRepo;\n",
    ],
    [
      '@keel/runtime/qa-protocol の値 import',
      "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const x = QA_TENANT_HEADER;\n",
    ],
    [
      '@keel/runtime/qa-protocol の型専用 import',
      "import type { QaHeader } from '@keel/runtime/qa-protocol';\nexport type H = QaHeader;\n",
    ],
    [
      '@keel/runtime/http の型専用 import',
      "import type { KeelApp } from '@keel/runtime/http';\nexport type A = KeelApp;\n",
    ],
    [
      '@keel/runtime/table の型専用 import',
      "import type { BaseCol } from '@keel/runtime/table';\nexport type C = BaseCol;\n",
    ],
    [
      '@keel/runtime/testing の import',
      "import { createFakeDb } from '@keel/runtime/testing';\nexport const x = createFakeDb;\n",
    ],
    ['@keel/ui の import', "import { Button } from '@keel/ui';\nexport const x = Button;\n"],
    ['zod サブパス zod/v4 の import', "import { z } from 'zod/v4';\nexport const x = z;\n"],
    ['pg の import', "import { Pool } from 'pg';\nexport const f = () => Pool;\n"],
    [
      'node:fs の import',
      "import { readFileSync } from 'node:fs';\nexport const f = () => readFileSync;\n",
    ],
    ['hono の型専用 import', "import type { Hono } from 'hono';\nexport type A = Hono;\n"],
    [
      '@hono/zod-openapi の型専用 import',
      "import type { OpenAPIHono } from '@hono/zod-openapi';\nexport type A = OpenAPIHono;\n",
    ],
    [
      '@tanstack/react-query の型専用 import',
      "import type { QueryClient } from '@tanstack/react-query';\nexport type Q = QueryClient;\n",
    ],
    ['export type * from の再 export', "export type * from 'axios';\n"],
    ['TSImportType import("hono").Hono', "export type A = import('hono').Hono;\n"],
    [
      'TSExternalModuleReference import = require',
      "import pg = require('pg');\nexport const x = pg;\n",
    ],
  ])(
    'packages/*/src 本番（source / type）で許可一覧外の import (%s) を禁止する',
    async (_label, code) => {
      for (const filePath of [
        'packages/shared/src/index.ts',
        'packages/shared/src/index.type.ts',
      ]) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          ALLOWLIST_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['相対 import (./)', "import { Foo } from './foo.ts';\nexport const x = Foo;\n"],
    ['相対 import (../)', "import type { Bar } from '../bar.type.ts';\nexport type T = Bar;\n"],
    ['zod', "import { z } from 'zod';\nexport const S = z.string().min(1);\n"],
    [
      'neverthrow',
      "import { ok, type Result } from 'neverthrow';\nexport const f = (): Result<number, string> => ok(1);\n",
    ],
    [
      '@keel/runtime/auth-context',
      "import { TenantIdSchema, type TenantId } from '@keel/runtime/auth-context';\nexport type T = TenantId;\nexport const S = TenantIdSchema;\n",
    ],
    [
      '@keel/runtime/http-error',
      "import type { HttpError } from '@keel/runtime/http-error';\nexport type E = HttpError;\n",
    ],
    [
      '@keel/runtime/pagination',
      "import { PaginationSchema } from '@keel/runtime/pagination';\nexport const S = PaginationSchema;\n",
    ],
    [
      '@keel/runtime/idempotency',
      "import type { IdempotencyKey } from '@keel/runtime/idempotency';\nexport type K = IdempotencyKey;\n",
    ],
    [
      '@keel/runtime/record-id',
      "import { newRecordIdSchema, type RecordId } from '@keel/runtime/record-id';\nexport const S = newRecordIdSchema('ClientId');\nexport type Id = RecordId<'ClientId'>;\n",
    ],
  ])('packages/shared/src 本番で許可セット内の import (%s) を許可する', async (_label, code) => {
    for (const filePath of ['packages/shared/src/index.ts', 'packages/shared/src/index.type.ts']) {
      const hits = (await lintApp(code, filePath)).filter(
        ({ ruleId, message }) => ruleId === IMPORT_RULE || message.includes(ALLOWLIST_FRAGMENT),
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('packages/shared/src のテストファイルでは vitest などのテスト依存を許可する', async () => {
    const code =
      "import { describe, expect, it } from 'vitest';\nexport const ok = [describe, expect, it];\n";
    const hits = (await lintApp(code, 'packages/shared/src/index.test.ts')).filter(
      ({ ruleId, message }) => ruleId === IMPORT_RULE || message.includes(ALLOWLIST_FRAGMENT),
    );
    expect(hits).toEqual([]);
  });

  it.each([
    [
      'appGroup: KEEL_ENV 参照',
      'packages/shared/src/env.ts',
      'export const e = (env: { KEEL_ENV?: string }) => env.KEEL_ENV;\n',
      'no-restricted-properties',
      'KEEL_ENV',
    ],
    [
      'appGroup: DOM XSS (innerHTML 代入)',
      'packages/shared/src/xss.ts',
      'export const f = (el: HTMLElement) => { el.innerHTML = "x"; };\n',
      'no-restricted-syntax',
      'innerHTML / outerHTML',
    ],
    [
      'appGroup: javascript: URL',
      'packages/shared/src/url.ts',
      "export const href = 'javascript:alert(1)';\n",
      'no-restricted-syntax',
      'javascript: URL',
    ],
    [
      'appQaLiteralGroup: QA テナント固定値',
      'packages/shared/src/qa.ts',
      "export const tenant = 'tenant-a';\n",
      'no-restricted-syntax',
      'QA 用のヘッダ・Cookie・テナント固定値',
    ],
    [
      'appNoJsSourceGroup: .mjs ファイル配置',
      'packages/shared/src/x.mjs',
      'export const n = 1;\n',
      'no-restricted-syntax',
      'JavaScript ソースファイル',
    ],
    [
      'webFetchGroup: fetch グローバル',
      'packages/shared/src/fetch.ts',
      'export const f = () => fetch("/api/x");\n',
      'no-restricted-globals',
      'fetch を直接呼ばないでください',
    ],
    [
      'webFetchGroup: navigator.sendBeacon',
      'packages/shared/src/beacon.ts',
      'export const f = () => navigator.sendBeacon("/api/x");\n',
      'no-restricted-properties',
      'navigator.sendBeacon',
    ],
    [
      'webTestIdGroup: import.meta.glob',
      'packages/shared/src/glob.ts',
      'export const f = () => import.meta.glob("./*.ts");\n',
      'no-restricted-syntax',
      'import.meta.glob',
    ],
    [
      'webApiErrorGroup: ApiError 手組み',
      'packages/shared/src/err.ts',
      "export const e = { kind: 'NetworkError', message: 'fail' };\n",
      'no-restricted-syntax',
      'ApiError を手組みしないでください',
    ],
    [
      'webQueryCacheGroup: getQueryCache',
      'packages/shared/src/cache.ts',
      'export const f = (qc: { getQueryCache: () => unknown }) => qc.getQueryCache();\n',
      'no-restricted-properties',
      'React Query のキャッシュを直接取り出さないでください',
    ],
    [
      'apiReportInternalErrorGroup: 空の reportInternalError',
      'packages/shared/src/err-cb.ts',
      'export const cfg = { reportInternalError: () => {} };\n',
      'no-restricted-syntax',
      'reportInternalError に中身のない空関数を渡さないでください',
    ],
    [
      'apiRawDbDriverGroup: pg 直接 import',
      'packages/shared/src/db.ts',
      "import { Pool } from 'pg';\nexport const f = () => Pool;\n",
      IMPORT_RULE,
      'pg / pg-pool / @electric-sql/pglite / postgres の直接 import は禁止です',
    ],
    [
      'webGroup: node:* 直接 import',
      'packages/shared/src/fs.ts',
      "import { readFileSync } from 'node:fs';\nexport const f = () => readFileSync;\n",
      IMPORT_RULE,
      'Node.js の組み込みモジュールを import できません',
    ],
  ])(
    'packages/*/src で api + web 囲いの和 (%s) が効く',
    async (_label, filePath, code, ruleId, fragment) => {
      const hits = matchingMessages(await lintApp(code, filePath), ruleId, fragment);
      expect(hits.length).toBeGreaterThanOrEqual(1);
    },
  );

  it('keel 本体の packages/ui/src ではルート設定により動的 data-testid と ApiError 組み立てを引き続き許可する', async () => {
    const testIdMessages = await lintKeel(
      'export const View = ({ id }: { readonly id: string }) => <div data-testid={id} />;\n',
      'packages/ui/src/button.tsx',
    );
    expect(testIdMessages.filter((m) => m.message.includes('data-testid'))).toEqual([]);

    const apiErrorMessages = await lintKeel(
      "export const a = { kind: 'NetworkError' };\nexport const b = (message: string) => ({ kind: 'ApiError', status: 400, message });\n",
      'packages/ui/src/api-error.ts',
    );
    expect(
      apiErrorMessages.filter((m) => m.message.includes('ApiError を手組みしないでください')),
    ).toEqual([]);
  });
});
