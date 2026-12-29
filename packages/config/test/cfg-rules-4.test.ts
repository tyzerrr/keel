import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const presetsDir = join(configPackageDir, 'presets');
const repositoryRoot = resolve(configPackageDir, '../..');
const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');

const OxlintReportSchema = z.object({
  diagnostics: z.array(z.object({ code: z.string(), severity: z.string() })),
});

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

const createdWorkspaces: string[] = [];

const createOxlintWorkspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-cfg-rules-4-oxlint-'));
  createdWorkspaces.push(dir);
  const installedPresetsDir = join(dir, 'node_modules', '@keel', 'config', 'presets');
  mkdirSync(installedPresetsDir, { recursive: true });
  copyFileSync(join(presetsDir, 'oxlint.json'), join(installedPresetsDir, 'oxlint.json'));
  writeFileSync(
    join(dir, 'oxlint.json'),
    JSON.stringify({
      extends: ['./node_modules/@keel/config/presets/oxlint.json'],
      ignorePatterns: ['**/dist/**', '**/node_modules/**'],
    }),
  );
  return dir;
};

const runOxlintOnSource = (relPath: string, source: string) => {
  const dir = createOxlintWorkspace();
  const absPath = join(dir, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, source);
  const result = spawnSync(
    oxlintBin,
    ['-c', 'oxlint.json', '-f', 'json', '--deny-warnings', relPath],
    { cwd: dir, encoding: 'utf8' },
  );
  const report = OxlintReportSchema.parse(JSON.parse(result.stdout));
  return { status: result.status, diagnostics: report.diagnostics };
};

afterEach(() => {
  for (const dir of createdWorkspaces.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ビルトインのグローバルと同名の値束縛の禁止（no-builtin-global-shadowing）', () => {
  const SHADOW_MESSAGE_FRAGMENT =
    '組み込みグローバル（Object・Promise・Date・globalThis・window・self・process・fetch 等）と同名の変数・引数・関数・クラス・値 import';

  const ALL_SCOPE_APP_PATHS = [
    'apps/api/src/a.ts',
    'apps/web/src/a.tsx',
    'packages/shared/src/a.ts',
    'apps/api/src/a.test.ts',
    'e2e/a.spec.ts',
  ] as const;

  const ALL_SCOPE_KEEL_PATHS = [
    'packages/runtime/src/sample.ts',
    'packages/runtime/src/sample.test.ts',
  ] as const;

  it.each([
    ['変数宣言 (Object)', 'export const Object = { freeze: () => undefined };\n'],
    ['変数宣言 (Array)', 'export const Array = { isArray: () => false };\n'],
    ['変数宣言 (Promise)', 'export const Promise = { resolve: () => 1 };\n'],
    ['変数宣言 (Date)', 'export const Date = () => 0;\n'],
    ['変数宣言 (Reflect)', 'export const Reflect = {};\n'],
    ['変数宣言 (Proxy)', 'export const Proxy = {};\n'],
    ['変数宣言 (Function)', 'export const Function = () => 1;\n'],
    ['変数宣言 (Temporal)', 'export const Temporal = {};\n'],
    ['変数宣言 (crypto)', 'export const crypto = {};\n'],
    ['変数宣言 (fetch)', 'export const fetch = () => 1;\n'],
    ['変数宣言 (globalThis)', 'export const globalThis = {};\n'],
    ['変数宣言 (window)', 'export const window = {};\n'],
    ['変数宣言 (self)', 'export const self = {};\n'],
    ['変数宣言 (global)', 'export const global = {};\n'],
    ['変数宣言 (process)', 'export const process = {};\n'],
    ['変数宣言 (document)', 'export const document = {};\n'],
    ['変数宣言 (navigator)', 'export const navigator = {};\n'],
    ['変数宣言 (console)', 'export const console = {};\n'],
    ['変数宣言 (Uint8Array)', 'export const Uint8Array = [];\n'],
    ['変数宣言 (structuredClone)', 'export const structuredClone = () => 1;\n'],
    ['変数宣言 (parseInt)', 'export const parseInt = () => 1;\n'],
    ['変数宣言 (encodeURIComponent)', 'export const encodeURIComponent = () => "";\n'],
    [
      '分割代入の短縮形 ({ Object })',
      'export const f = (x: { Object: number }) => { const { Object } = x; return Object; };\n',
    ],
    [
      '分割代入の改名先 ({ a: Object })',
      'export const f = (x: { a: number }) => { const { a: Object } = x; return Object; };\n',
    ],
    [
      '入れ子の分割代入 ({ a: { b: Promise } })',
      'export const f = (x: { a: { b: number } }) => { const { a: { b: Promise } } = x; return Promise; };\n',
    ],
    [
      '配列分割代入 ([Array])',
      'export const f = (xs: readonly number[]) => { const [Array] = xs; return Array; };\n',
    ],
    [
      '分割代入の既定値 ({ Date = 1 })',
      'export const f = (x: { Date?: number }) => { const { Date = 1 } = x; return Date; };\n',
    ],
    [
      '分割代入の改名先＋既定値 ({ a: Date = 1 })',
      'export const f = (x: { a?: number }) => { const { a: Date = 1 } = x; return Date; };\n',
    ],
    [
      '配列分割代入の既定値 ([Map = 1])',
      'export const f = (xs: readonly (number | undefined)[]) => { const [Map = 1] = xs; return Map; };\n',
    ],
    [
      'オブジェクト残余 ({ ...Set })',
      'export const f = (x: Record<string, number>) => { const { ...Set } = x; return Set; };\n',
    ],
    [
      '配列残余 ([...Error])',
      'export const f = (xs: readonly number[]) => { const [...Error] = xs; return Error; };\n',
    ],
    ['アロー関数の仮引数 ((self) => ...)', 'export const f = (self: number) => self;\n'],
    ['関数の省略可能仮引数 ((URL?: string) => ...)', 'export const f = (URL?: string) => URL;\n'],
    [
      '関数の既定値付き仮引数 ((process = 1) => ...)',
      'export const f = (process = 1) => process;\n',
    ],
    [
      '関数の残余仮引数 ((...fetch: number[]) => ...)',
      'export const f = (...fetch: readonly number[]) => fetch;\n',
    ],
    ['関数宣言名 (function Promise() {})', 'export function Promise(): number { return 1; }\n'],
    [
      '関数式名 (const f = function Error() {})',
      'export const f = function Error(): number { return 1; };\n',
    ],
    ['クラス宣言名 (class URL {})', 'export class URL {}\n'],
    ['クラス式名 (const C = class Headers {})', 'export const C = class Headers {};\n'],
    [
      'TSParameterProperty (constructor(public Math: number))',
      'export class A { constructor(public Math: number) {} }\n',
    ],
    [
      'catch 仮引数 (catch (Error))',
      'export const f = () => { try { return 1; } catch (Error) { return Error; } };\n',
    ],
    [
      'for-of の変数宣言 (for (const window of xs))',
      'export const f = (xs: readonly number[]) => { for (const window of xs) { return window; } return 0; };\n',
    ],
    [
      '値 import（名前付き）',
      "import { Response } from './local.ts';\nexport const r = Response;\n",
    ],
    [
      '値 import（別名）',
      "import { x as Promise } from './local.ts';\nexport const p = Promise;\n",
    ],
    ['値 import（default）', "import fetch from './local.ts';\nexport const f = fetch;\n"],
    [
      '値 import（namespace）',
      "import * as console from './local.ts';\nexport const c = console;\n",
    ],
    ['値 import = 参照', 'import Object = Foo.Bar;\nexport const o = Object;\n'],
  ])('アプリ・keel の全ファイル種別（テスト含む）で %s を禁止する', async (_label, code) => {
    for (const filePath of ALL_SCOPE_APP_PATHS) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        SHADOW_MESSAGE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
    for (const filePath of ALL_SCOPE_KEEL_PATHS) {
      const hits = matchingMessages(
        await lintKeel(code, filePath),
        'no-restricted-syntax',
        SHADOW_MESSAGE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['undefined', 'export const f = () => { const undefined = 1; return undefined; };\n'],
    ['NaN', 'export const f = () => { const NaN = 1; return NaN; };\n'],
    ['Infinity', 'export const f = () => { const Infinity = 1; return Infinity; };\n'],
    ['globalThis', 'export const f = () => { const globalThis = 1; return globalThis; };\n'],
  ])(
    'ESLint コアの no-shadow-restricted-names で %s の束縛を全ファイル種別で禁止する',
    async (_label, code) => {
      for (const filePath of ['apps/api/src/a.ts', 'apps/api/src/a.test.ts']) {
        const hits = (await lintApp(code, filePath)).filter(
          (message) => message.ruleId === 'no-shadow-restricted-names',
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
      for (const filePath of ALL_SCOPE_KEEL_PATHS) {
        const hits = (await lintKeel(code, filePath)).filter(
          (message) => message.ruleId === 'no-shadow-restricted-names',
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['undefined', 'export const f = (): number => { const undefined = 1; return undefined; };\n'],
    ['NaN', 'export const f = (): number => { const NaN = 1; return NaN; };\n'],
    ['Infinity', 'export const f = (): number => { const Infinity = 1; return Infinity; };\n'],
    [
      'globalThis',
      'export const f = (): number => { const globalThis = 1; return globalThis; };\n',
    ],
  ])(
    'oxlint プリセットでも eslint(no-shadow-restricted-names) で %s の束縛を禁止する',
    (_label, source) => {
      const { status, diagnostics } = runOxlintOnSource('src/shadow.ts', source);
      expect(status).toBe(1);
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'eslint(no-shadow-restricted-names)',
            severity: 'error',
          }),
        ]),
      );
    },
  );

  it.each([
    [
      'オブジェクトリテラルのプロパティ名 ({ fetch: app.fetch })',
      'export const run = (app: { fetch: () => void }) => ({ fetch: app.fetch, Date: "2026-01-01" });\n',
    ],
    [
      'メンバーアクセス (globalThis.Object / window.document / obj.Error)',
      'export const read = (obj: { Error: string }) => [globalThis.Object, window.document, obj.Error];\n',
    ],
    [
      '分割代入で別名へ取り出すキー側 ({ Object: obj, window: w })',
      'export const read = (custom: { Object: number; window: number }) => { const { Object: obj, window: w } = custom; return [obj, w]; };\n',
    ],
    [
      '分割代入で別名＋既定値 ({ Object: obj = 1 })',
      'export const read = (custom: { Object?: number }) => { const { Object: obj = 1 } = custom; return obj; };\n',
    ],
    [
      '既定値の右辺で組み込みを参照 ((a = Object) => a)',
      'export const read = (a = Object, { b = Date }: { b?: typeof Date } = {}) => [a, b];\n',
    ],
    [
      '型専用 import (import type { Response })',
      "import type { Response } from './local.ts';\nexport type R = Response;\n",
    ],
    [
      'インライン型専用 import (import { type Request })',
      "import { type Request } from './local.ts';\nexport type R = Request;\n",
    ],
    [
      '型専用 default import (import type Response)',
      "import type Response from './local.ts';\nexport type R = Response;\n",
    ],
    [
      '型専用 namespace import (import type * as URL)',
      "import type * as URL from './local.ts';\nexport type U = URL.Item;\n",
    ],
    [
      '値 import の別名退避 (import { Response as LocalResponse })',
      "import { Response as LocalResponse } from './local.ts';\nexport const r = LocalResponse;\n",
    ],
    [
      '型エイリアス・インターフェース・型パラメータ・関数型引数名',
      'export type Response = { readonly Date: string };\nexport interface Request { readonly fetch: () => void; }\nexport type Box<Promise> = { readonly value: Promise };\nexport type Handler = (self: string) => void;\n',
    ],
  ])('誤検知しない: %s', async (_label, code) => {
    for (const filePath of ['apps/api/src/ok.ts', 'apps/api/src/ok.test.ts']) {
      const messages = await lintApp(code, filePath);
      expect(
        messages.filter(
          (message) =>
            message.ruleId === 'no-shadow-restricted-names' ||
            message.message.includes(SHADOW_MESSAGE_FRAGMENT),
        ),
      ).toEqual([]);
    }
    const keelMessages = await lintKeel(code, 'packages/runtime/src/ok.ts');
    expect(
      keelMessages.filter(
        (message) =>
          message.ruleId === 'no-shadow-restricted-names' ||
          message.message.includes(SHADOW_MESSAGE_FRAGMENT),
      ),
    ).toEqual([]);
  });
});

describe('動的キーでのメソッド呼び出しの禁止（app-no-dynamic-method-call）', () => {
  const DYNAMIC_CALL_MESSAGE_FRAGMENT = '動的なキーでのメソッド呼び出し（obj[key](...)）は';

  const PROD_PATHS = [
    'apps/api/src/a.ts',
    'apps/api/src/adapter/infrastructure/db/client.ts',
    'apps/api/src/__qa/a.ts',
    'apps/worker/src/a.ts',
    'apps/web/src/a.ts',
    'apps/web/src/a.tsx',
    'packages/shared/src/a.ts',
  ] as const;

  const TEST_PATHS = [
    'apps/api/src/a.test.ts',
    'apps/web/src/a.test.tsx',
    'packages/shared/src/a.test.ts',
    'e2e/a.spec.ts',
  ] as const;

  it.each([
    [
      '識別子キー呼び出し (f[k]())',
      'export const run = (f: Record<string, () => void>, k: string) => f[k]();\n',
    ],
    [
      'オプショナルメンバー呼び出し (f?.[k]())',
      'export const run = (f: Record<string, () => void> | undefined, k: string) => f?.[k]();\n',
    ],
    [
      'オプショナル呼び出し (f[k]?.())',
      'export const run = (f: Record<string, (() => void) | undefined>, k: string) => f[k]?.();\n',
    ],
    [
      '両側オプショナル (f?.[k]?.())',
      'export const run = (f: Record<string, (() => void) | undefined> | undefined, k: string) => f?.[k]?.();\n',
    ],
    [
      '括弧付きオプショナル直結 ((f?.[k])())',
      'export const run = (f: Record<string, () => void> | undefined, k: string) => (f?.[k])();\n',
    ],
    [
      '括弧付きオプショナル呼び出し ((f?.[k])?.())',
      'export const run = (f: Record<string, (() => void) | undefined> | undefined, k: string) => (f?.[k])?.();\n',
    ],
    [
      '二項式キー (f[a + b]())',
      'export const run = (f: Record<string, () => void>, a: string, b: string) => f[a + b]();\n',
    ],
    [
      '補間ありテンプレートリテラル (f[`${k}`]())',
      'export const run = (f: Record<string, () => void>, k: string) => f[`${k}`]();\n',
    ],
    [
      '関数戻り値キー (f[getKey()]())',
      'export const run = (f: Record<string, () => void>, getKey: () => string) => f[getKey()]();\n',
    ],
    [
      '条件式キー (f[cond ? "a" : "b"]())',
      'export const run = (f: Record<string, () => void>, cond: boolean) => f[cond ? "a" : "b"]();\n',
    ],
    [
      '配列添字の直接呼び出し (rows[i]())',
      'export const run = (rows: readonly (() => void)[], i: number) => rows[i]();\n',
    ],
    [
      'satisfies 経由の動的キー呼び出し',
      'export const run = (f: Record<string, () => void>, k: string) => (f[k] satisfies () => void)();\n',
    ],
    [
      'satisfies + オプショナル経由の動的キー呼び出し',
      'export const run = (f: Record<string, () => void> | undefined, k: string) => (f?.[k] satisfies (() => void) | undefined)?.();\n',
    ],
  ])('すべての本番ソース置き場で %s を禁止する', async (_label, code) => {
    for (const filePath of PROD_PATHS) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        DYNAMIC_CALL_MESSAGE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      '識別子キー呼び出し (f[k]())',
      'export const run = (f: Record<string, () => void>, k: string) => f[k]();\n',
    ],
    [
      '配列添字の直接呼び出し (rows[i]())',
      'export const run = (rows: readonly (() => void)[], i: number) => rows[i]();\n',
    ],
  ])('テストファイルでは %s を許可する', async (_label, code) => {
    for (const filePath of TEST_PATHS) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        DYNAMIC_CALL_MESSAGE_FRAGMENT,
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it.each([
    [
      '通常のドット呼び出し (obj.run())',
      'export const f = (obj: { readonly run: () => number }) => obj.run();\n',
    ],
    [
      'オプショナルドット呼び出し (obj?.run())',
      'export const f = (obj: { readonly run: () => number } | undefined) => obj?.run();\n',
    ],
    [
      '静的文字列リテラルキーでの呼び出し (obj["run"]())',
      "export const f = (obj: { readonly run: () => number }) => obj['run']();\n",
    ],
    [
      '補間なしテンプレートリテラルキーでの呼び出し (obj[`run`]())',
      'export const f = (obj: { readonly run: () => number }) => obj[`run`]();\n',
    ],
    [
      '静的リテラルキーのオプショナル呼び出し ((obj?.["run"])?.())',
      "export const f = (obj: { readonly run: () => number } | undefined) => (obj?.['run'])?.();\n",
    ],
    [
      '呼び出しではない添字読み取り (rows[index])',
      'export const f = (rows: readonly string[], index: number) => rows[index];\n',
    ],
    [
      '関数参照の読み取りのみ (handlers[key])',
      'export const f = (handlers: Readonly<Record<string, () => void>>, key: string) => handlers[key];\n',
    ],
    [
      'マップ読み取りの null 合体 (map[id] ?? null)',
      'export const f = (map: Readonly<Record<string, string>>, id: string) => map[id] ?? null;\n',
    ],
    [
      '添字読み取り後の通常メソッド呼び出し (rows[index].trim())',
      'export const f = (rows: readonly string[], index: number) => rows[index].trim();\n',
    ],
    [
      '添字読み取り後のオプショナルメソッド呼び出し (rows[index]?.trim())',
      'export const f = (rows: readonly string[], index: number) => rows[index]?.trim();\n',
    ],
    [
      '添字読み取り結果を引数に渡す呼び出し (fn(rows[index]))',
      'export const f = (fn: (s: string) => number, rows: readonly string[], index: number) => fn(rows[index]);\n',
    ],
  ])('本番ファイルで誤検知しない: %s', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/ok.ts',
      'apps/web/src/ok.ts',
      'packages/shared/src/ok.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        DYNAMIC_CALL_MESSAGE_FRAGMENT,
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });
});
