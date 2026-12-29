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

describe('項目 1: アプリの本番コードで Hono アプリを直接作らせない', () => {
  const IMPORT_RULE = 'no-restricted-imports';
  const RAW_HONO_MESSAGE_FRAGMENT =
    'Hono のアプリを直接作らないでください。createKeelApp() が入れる認証・パスの検査・冪等性の準備を通らなくなります。';

  it.each([
    ['hono からの直接 import', "import { Hono } from 'hono';\nexport const a = new Hono();\n"],
    ['hono からの別名 import', "import { Hono as H } from 'hono';\nexport const a = new H();\n"],
    [
      'hono の名前空間 import',
      "import * as hono from 'hono';\nexport const a = new hono.Hono();\n",
    ],
    ['hono の再 export', "export { Hono } from 'hono';\n"],
    [
      'hono/quick からの import',
      "import { Hono } from 'hono/quick';\nexport const a = new Hono();\n",
    ],
    [
      'hono/quick からの別名 import',
      "import { Hono as H } from 'hono/quick';\nexport const a = new H();\n",
    ],
    [
      'hono/tiny からの import',
      "import { Hono } from 'hono/tiny';\nexport const a = new Hono();\n",
    ],
    [
      'hono/tiny の名前空間 import',
      "import * as tiny from 'hono/tiny';\nexport const a = new tiny.Hono();\n",
    ],
    [
      'hono/hono-base からの HonoBase import',
      "import { HonoBase } from 'hono/hono-base';\nexport const a = new HonoBase();\n",
    ],
    [
      'hono/factory からの createFactory import',
      "import { createFactory } from 'hono/factory';\nexport const a = createFactory().createApp();\n",
    ],
    [
      'hono/factory からの Factory import',
      "import { Factory } from 'hono/factory';\nexport const a = new Factory().createApp();\n",
    ],
    [
      'hono/factory からの Factory 別名 import',
      "import { Factory as F } from 'hono/factory';\nexport const a = new F().createApp();\n",
    ],
    [
      '@hono/zod-openapi からの OpenAPIHono import',
      "import { OpenAPIHono } from '@hono/zod-openapi';\nexport const a = new OpenAPIHono();\n",
    ],
    [
      '@hono/zod-openapi からの OpenAPIHono 別名 import',
      "import { OpenAPIHono as OA } from '@hono/zod-openapi';\nexport const a = new OA();\n",
    ],
    [
      '@hono/zod-openapi の名前空間 import',
      "import * as oa from '@hono/zod-openapi';\nexport const a = new oa.OpenAPIHono();\n",
    ],
    [
      '@hono/zod-openapi の default import',
      "import oa from '@hono/zod-openapi';\nexport const a = oa;\n",
    ],
    ['@hono/zod-openapi の再 export', "export { OpenAPIHono } from '@hono/zod-openapi';\n"],
  ])(
    'packages/shared/src と apps/worker/src の本番コードで %s を禁止する',
    async (_label, code) => {
      for (const filePath of ['packages/shared/src/raw-app.ts', 'apps/worker/src/raw-app.ts']) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          IMPORT_RULE,
          RAW_HONO_MESSAGE_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['hono からの別名 import', "import { Hono as H } from 'hono';\nexport const a = new H();\n"],
    [
      'hono の名前空間 import',
      "import * as hono from 'hono';\nexport const a = new hono.Hono();\n",
    ],
    ['hono の再 export', "export { Hono } from 'hono';\n"],
    [
      'hono/quick からの import',
      "import { Hono } from 'hono/quick';\nexport const a = new Hono();\n",
    ],
    [
      'hono/tiny からの import',
      "import { Hono } from 'hono/tiny';\nexport const a = new Hono();\n",
    ],
    [
      'hono/hono-base からの import',
      "import { HonoBase } from 'hono/hono-base';\nexport const a = new HonoBase();\n",
    ],
    [
      'hono/factory からの import',
      "import { createFactory } from 'hono/factory';\nexport const a = createFactory().createApp();\n",
    ],
    [
      '@hono/zod-openapi からの別名 import',
      "import { OpenAPIHono as OA } from '@hono/zod-openapi';\nexport const a = new OA();\n",
    ],
    [
      '@hono/zod-openapi の名前空間 import',
      "import * as oa from '@hono/zod-openapi';\nexport const a = new oa.OpenAPIHono();\n",
    ],
    [
      '@hono/zod-openapi の default import',
      "import oa from '@hono/zod-openapi';\nexport const a = oa;\n",
    ],
    ['@hono/zod-openapi の再 export', "export { OpenAPIHono } from '@hono/zod-openapi';\n"],
  ])('apps/api/src の本番コードで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/__qa/qa-app.ts',
    ]) {
      const hits = (await lintApp(code, filePath)).filter(({ ruleId }) => ruleId === IMPORT_RULE);
      expect({ filePath, hit: hits.length >= 1 }).toEqual({ filePath, hit: true });
    }
  });

  it.each([
    ['new HonoBase()', 'export const a = new HonoBase();\n'],
    ['new mod.HonoBase()', 'export const a = new mod.HonoBase();\n'],
    ['new mod["HonoBase"]()', "export const a = new mod['HonoBase']();\n"],
  ])(
    'apps/api/src・apps/worker/src・packages/shared/src の本番コードで %s を禁止する',
    async (_label, code) => {
      for (const filePath of [
        'apps/api/src/app.ts',
        'apps/worker/src/app.ts',
        'packages/shared/src/app.ts',
      ]) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          RAW_HONO_MESSAGE_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['new Hono()', 'export const a = new Hono();\n'],
    ['new OpenAPIHono()', 'export const a = new OpenAPIHono();\n'],
  ])('packages/shared/src の本番コードでも %s を禁止する', async (_label, code) => {
    const hits = matchingMessages(
      await lintApp(code, 'packages/shared/src/app.ts'),
      'no-restricted-syntax',
      RAW_HONO_MESSAGE_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
  });

  it.each([
    ['packages/shared/src/types.ts', "import type { Hono } from 'hono';\nexport type A = Hono;\n"],
    [
      'packages/shared/src/types.ts',
      "import type { OpenAPIHono } from '@hono/zod-openapi';\nexport type A = OpenAPIHono;\n",
    ],
    [
      'apps/worker/src/types.ts',
      "import { type Hono } from 'hono/quick';\nexport type A = Hono;\n",
    ],
    [
      'apps/api/src/adapter/presentation/routes/clients.ts',
      "import { createRoute, z } from '@hono/zod-openapi';\nexport const r = [createRoute, z];\n",
    ],
    [
      'apps/api/src/app.ts',
      "import { createKeelApp } from '@keel/runtime/http';\nexport const a = createKeelApp;\n",
    ],
    [
      'packages/shared/src/raw-app.test.ts',
      "import { Hono } from 'hono';\nexport const a = new Hono();\n",
    ],
  ])('%s で正当な書き方・型専用 import・対象外テストは許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(messages.filter((m) => m.message.includes(RAW_HONO_MESSAGE_FRAGMENT))).toEqual([]);
  });

  it('keel 本体の runtime 実装はアプリ専用ルールの対象外である', async () => {
    const code =
      "import { OpenAPIHono } from '@hono/zod-openapi';\nexport const a = new OpenAPIHono();\n";
    const messages = await lintKeel(code, 'packages/runtime/src/sample.ts');
    expect(messages.filter((m) => m.message.includes(RAW_HONO_MESSAGE_FRAGMENT))).toEqual([]);
  });
});

describe('項目 5: アプリ本番コードでオブジェクトと配列の書き換えを禁止する', () => {
  const IMMUTABLE_MESSAGE_FRAGMENT =
    'オブジェクトや配列を書き換えないでください。新しい値を作って返してください';

  it.each([
    ['ドット代入 a.b = 1', 'export const f = (a: { b: number }) => { a.b = 1; };\n'],
    [
      '文字列ブラケット代入 a["b"] = 1',
      "export const f = (a: Record<string, number>) => { a['b'] = 1; };\n",
    ],
    [
      '動的キー代入 a[k] = 1',
      'export const f = (a: Record<string, number>, k: string) => { a[k] = 1; };\n',
    ],
    ['複合代入 a.b += 1', 'export const f = (a: { b: number }) => { a.b += 1; };\n'],
    ['論理代入 a.b ||= 1', 'export const f = (a: { b: number }) => { a.b ||= 1; };\n'],
    ['論理代入 a.b &&= 1', 'export const f = (a: { b: number }) => { a.b &&= 1; };\n'],
    ['論理代入 a.b ??= 1', 'export const f = (a: { b?: number }) => { a.b ??= 1; };\n'],
    [
      'ref.current への代入',
      'export const f = (ref: { current: number }) => { ref.current = 1; };\n',
    ],
    ['配列分割代入 [a.b] = [1]', 'export const f = (a: { b: number }) => { [a.b] = [1]; };\n'],
    [
      'ネスト配列分割代入 [[a.b]] = [[1]]',
      'export const f = (a: { b: number }) => { [[a.b]] = [[1]]; };\n',
    ],
    [
      'デフォルト値付き配列分割代入 [a.b = 1] = []',
      'export const f = (a: { b: number }) => { [a.b = 1] = []; };\n',
    ],
    [
      'rest 要素への配列分割代入 [...a.b] = [1]',
      'export const f = (a: { b: number[] }) => { [...a.b] = [1]; };\n',
    ],
    [
      'オブジェクト分割代入 ({ x: a.b } = { x: 1 })',
      'export const f = (a: { b: number }) => { ({ x: a.b } = { x: 1 }); };\n',
    ],
    [
      'デフォルト値付きオブジェクト分割代入 ({ x: a.b = 1 } = {})',
      'export const f = (a: { b: number }) => { ({ x: a.b = 1 } = {}); };\n',
    ],
    [
      'ネストオブジェクト分割代入 ({ x: { y: a.b } } = o)',
      'export const f = (a: { b: number }, o: { x: { y: number } }) => { ({ x: { y: a.b } } = o); };\n',
    ],
    [
      'rest 要素へのオブジェクト分割代入 ({ ...a.b } = o)',
      'export const f = (a: { b: unknown }, o: Record<string, number>) => { ({ ...a.b } = o); };\n',
    ],
    [
      'for-of のメンバー左辺',
      'export const f = (a: { b: number }, xs: readonly number[]) => { for (a.b of xs) { void a; } };\n',
    ],
    [
      'for-of の分割代入メンバー左辺',
      'export const f = (a: { b: number }, xs: readonly (readonly number[])[]) => { for ([a.b] of xs) { void a; } };\n',
    ],
    [
      'for-in のメンバー左辺',
      'export const f = (a: { b: string }, o: Record<string, number>) => { for (a.b in o) { void a; } };\n',
    ],
    ['delete a.b', 'export const f = (a: { b?: number }) => { delete a.b; };\n'],
    ['delete a["b"]', "export const f = (a: Record<string, number>) => { delete a['b']; };\n"],
    ['後置インクリメント a.b++', 'export const f = (a: { b: number }) => { a.b++; };\n'],
    ['前置デクリメント --a.b', 'export const f = (a: { b: number }) => { --a.b; };\n'],
    [
      'satisfies で包んだ左辺代入 (a.b satisfies number) = 1',
      'export const f = (a: { b: number }) => { (a.b satisfies number) = 1; };\n',
    ],
    [
      'satisfies で包んだ更新 (a.b satisfies number)++',
      'export const f = (a: { b: number }) => { (a.b satisfies number)++; };\n',
    ],
    [
      'satisfies で包んだ配列分割代入 [(a.b satisfies number)] = [1]',
      'export const f = (a: { b: number }) => { [(a.b satisfies number)] = [1]; };\n',
    ],
  ])('apps/*/src の本番コードで構文による書き換え (%s) を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/adapter/infrastructure/db/client.ts',
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'apps/web/src/shared/api-client.ts',
      'apps/worker/src/job.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        IMMUTABLE_MESSAGE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['push (ドット)', 'export const f = (xs: number[]) => xs.push(1);\n'],
    ['pop (ドット)', 'export const f = (xs: number[]) => xs.pop();\n'],
    ['shift (ドット)', 'export const f = (xs: number[]) => xs.shift();\n'],
    ['unshift (ドット)', 'export const f = (xs: number[]) => xs.unshift(1);\n'],
    ['splice (ドット)', 'export const f = (xs: number[]) => xs.splice(0, 1);\n'],
    ['sort (ドット)', 'export const f = (xs: number[]) => xs.sort();\n'],
    ['reverse (ドット)', 'export const f = (xs: number[]) => xs.reverse();\n'],
    ['fill (ドット)', 'export const f = (xs: number[]) => xs.fill(0);\n'],
    ['copyWithin (ドット)', 'export const f = (xs: number[]) => xs.copyWithin(0, 1);\n'],
    ['push (ブラケット)', "export const f = (xs: number[]) => xs['push'](1);\n"],
    ['splice (テンプレートブラケット)', 'export const f = (xs: number[]) => xs[`splice`](0, 1);\n'],
    ['push (オプショナルチェーン)', 'export const f = (xs?: number[]) => xs?.push(1);\n'],
    ['push (括弧付きオプショナル)', 'export const f = (xs?: number[]) => (xs?.push)(1);\n'],
    [
      'sort (satisfies 経由の呼び出し)',
      'export const f = (xs: number[]) => (xs.sort satisfies () => number[])();\n',
    ],
    [
      'push (satisfies + オプショナル経由の呼び出し)',
      'export const f = (xs?: number[]) => (xs?.push satisfies ((v: number) => number) | undefined)?.(1);\n',
    ],
    [
      'push (タグ付きテンプレート呼び出し)',
      'export const f = (xs: { push: TemplateStringsArray extends never ? never : (...args: unknown[]) => void }) => xs.push`1`;\n',
    ],
  ])('apps/*/src の本番コードで配列を書き換えるメソッド (%s) を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'apps/web/src/shared/api-client.ts',
      'apps/worker/src/job.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        IMMUTABLE_MESSAGE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'apps/api/src/app.ts',
      'export const next = (a: { readonly b: number }) => ({ ...a, b: 2 });\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const next = (xs: readonly number[]) => [...xs, 1].toSorted().toReversed().toSpliced(0, 1).with(0, 2).concat([3]);\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const read = (obj: { readonly k: string }, src: Record<string, number>) => { const { [obj.k]: x } = src; return x; };\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const read = (obj: { readonly d: number }, src: { readonly x?: number }) => { const { x = obj.d } = src; return x; };\n',
    ],
    ['apps/api/src/app.ts', "export const opts = { sort: 'asc', push: true };\n"],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      "export const readSort = (search: { readonly sort: 'asc' | 'desc' }) => search.sort;\n",
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const pickSort = ({ sort }: { readonly sort: string }) => sort;\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const toQuery = (q: { readonly sort: string }) => ({ sort: q.sort });\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const f = (xs: { readonly sort: string }) => { const { sort } = xs; return sort; };\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const f = (xs: { readonly reverse: boolean }) => { const { reverse: rev } = xs; return rev; };\n',
    ],
    [
      'apps/api/src/app.ts',
      "export const f = (xs: { readonly fill: string }) => { const { 'fill': fn } = xs; return fn; };\n",
    ],
    [
      'apps/api/src/app.ts',
      'export const x = { a: 1 } satisfies { readonly a: number };\nexport const y = (o: { readonly d: number }) => ({ x: o.d satisfies number });\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const setVal = (m: Map<string, number>) => { m.set("a", 1); m.delete("a"); m.clear(); };\n',
    ],
    [
      'apps/api/src/app.test.ts',
      'export const f = (a: { b: number }, xs: number[]) => { a.b = 1; delete a.b; a.b++; xs.push(1); };\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.test.tsx',
      'export const f = (a: { b: number }, xs: number[]) => { a.b = 1; xs.push(1); };\n',
    ],
    [
      'e2e/smoke.spec.ts',
      'export const f = (locator: { fill: (v: string) => void }) => locator.fill("abc");\n',
    ],
  ])('%s で非破壊的な書き方・対象外ファイルは許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(messages.filter((m) => m.message.includes(IMMUTABLE_MESSAGE_FRAGMENT))).toEqual([]);
  });

  it('keel 本体のパッケージはアプリ専用ルールの対象外である', async () => {
    const code = 'export const f = (a: { b: number }, xs: number[]) => { a.b = 1; xs.push(1); };\n';
    const messages = await lintKeel(code, 'packages/cli/src/sample.ts');
    expect(messages.filter((m) => m.message.includes(IMMUTABLE_MESSAGE_FRAGMENT))).toEqual([]);
  });
});

describe('項目 6: 束縛への再代入を止めるルールがプリセットで有効である', () => {
  const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');
  const oxlintPresetPath = join(configPackageDir, 'presets', 'oxlint.json');
  const OxlintReportSchema = z.object({
    diagnostics: z.array(
      z.object({
        code: z.string(),
        severity: z.string(),
      }),
    ),
  });
  const createdDirs: string[] = [];

  const createOxlintWorkspace = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'keel-cfg-rules-3-oxlint-'));
    createdDirs.push(dir);
    const installedPresetsDir = join(dir, 'node_modules', '@keel', 'config', 'presets');
    mkdirSync(installedPresetsDir, { recursive: true });
    copyFileSync(oxlintPresetPath, join(installedPresetsDir, 'oxlint.json'));
    writeFileSync(
      join(dir, 'oxlint.json'),
      JSON.stringify({
        extends: ['./node_modules/@keel/config/presets/oxlint.json'],
      }),
    );
    writeFileSync(join(dir, 'dep.ts'), 'export const imported = 1;\n');
    return dir;
  };

  const runOxlintOnFile = (
    dir: string,
    relativePath: string,
    code: string,
  ): { readonly status: number | null; readonly codes: readonly string[] } => {
    const fullPath = join(dir, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, code);
    const result = spawnSync(
      oxlintBin,
      ['-c', 'oxlint.json', '-f', 'json', '--deny-warnings', relativePath],
      { cwd: dir, encoding: 'utf8' },
    );
    const parsed = OxlintReportSchema.parse(JSON.parse(result.stdout));
    return {
      status: result.status,
      codes: parsed.diagnostics.map(({ code: diagCode }) => diagCode),
    };
  };

  afterEach(() => {
    for (const dir of createdDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    [
      '仮引数への直接再代入',
      'apps/api/src/param.ts',
      'export const f = (x: number): number => {\n  x = 2;\n  return x;\n};\n',
    ],
    [
      '仮引数への複合代入',
      'apps/api/src/param-compound.ts',
      'export const f = (x: number): number => {\n  x += 1;\n  return x;\n};\n',
    ],
    [
      '仮引数への更新演算',
      'apps/api/src/param-update.ts',
      'export const f = (x: number): number => {\n  x++;\n  return x;\n};\n',
    ],
    [
      '仮引数への分割代入再代入',
      'apps/api/src/param-destruct.ts',
      'export const f = (x: number): number => {\n  [x] = [2];\n  return x;\n};\n',
    ],
    [
      'for-of での仮引数再代入',
      'apps/api/src/param-for-of.ts',
      'export const f = (x: number, xs: readonly number[]): number => {\n  for (x of xs) {\n    void x;\n  }\n  return x;\n};\n',
    ],
    [
      'テストファイルでの仮引数再代入',
      'apps/api/src/param.test.ts',
      'export const f = (x: number): number => {\n  x = 2;\n  return x;\n};\n',
    ],
    [
      'e2e ファイルでの仮引数再代入',
      'e2e/smoke.spec.ts',
      'export const f = (x: number): number => {\n  x = 2;\n  return x;\n};\n',
    ],
  ])('oxlint プリセットが %s を eslint(no-param-reassign) で禁止する', (_label, filePath, code) => {
    const dir = createOxlintWorkspace();
    const { status, codes } = runOxlintOnFile(dir, filePath, code);
    expect(status).toBe(1);
    expect(codes).toContain('eslint(no-param-reassign)');
  });

  it.each([
    [
      'function 宣言への再代入',
      'eslint(no-func-assign)',
      'apps/api/src/func.ts',
      'export function f(): number {\n  return 1;\n}\nf = (): number => 2;\n',
    ],
    [
      'catch 束縛への再代入',
      'eslint(no-ex-assign)',
      'apps/api/src/ex.ts',
      'export const f = (): void => {\n  try {\n    void 0;\n  } catch (e) {\n    e = 1;\n    void e;\n  }\n};\n',
    ],
    [
      'import 束縛への再代入',
      'eslint(no-import-assign)',
      'imp.ts',
      "import { imported } from './dep.ts';\nimported = 2;\nexport const y: number = imported;\n",
    ],
    [
      'class 宣言への再代入',
      'eslint(no-class-assign)',
      'apps/api/src/cls.ts',
      'export class C {}\nC = class {};\n',
    ],
    [
      'グローバル束縛への再代入',
      'eslint(no-global-assign)',
      'apps/api/src/global.ts',
      'Object = Object;\nexport const y = Object;\n',
    ],
    [
      'const 束縛への再代入',
      'eslint(no-const-assign)',
      'apps/api/src/const.ts',
      'export const x = 1;\nx = 2;\n',
    ],
  ])(
    'oxlint プリセットが %s を %s で禁止することを固定する',
    (_label, expectedCode, filePath, code) => {
      const dir = createOxlintWorkspace();
      const { status, codes } = runOxlintOnFile(dir, filePath, code);
      expect(status).toBe(1);
      expect(codes).toContain(expectedCode);
    },
  );

  it.each([
    ['仮引数を読み取り新しい値を返す', 'export const inc = (x: number): number => x + 1;\n'],
    ['デフォルト引数', "export const greet = (name = 'guest'): string => name;\n"],
    [
      '分割代入パラメータの読み取り',
      'export const pick = ({ id }: { readonly id: string }): string => id;\n',
    ],
  ])('再代入しない正当なコード (%s) は許可する', (_label, code) => {
    const dir = createOxlintWorkspace();
    const { status, codes } = runOxlintOnFile(dir, 'apps/api/src/valid.ts', code);
    expect(status).toBe(0);
    expect(codes).toEqual([]);
  });
});

describe('項目 2: アプリ全ファイルで bind・call・apply・Reflect.apply・Function.prototype を禁止する', () => {
  const BIND_CALL_APPLY_FRAGMENT =
    'bind・call・apply を使わないでください。this を使わない書き方では不要で';

  it.each([
    ['ドット記法 f.bind(x)', 'export const a = f.bind(x);\n'],
    ['ドット記法 f.call(x)', 'export const a = f.call(x);\n'],
    ['ドット記法 f.apply(x, [])', 'export const a = f.apply(x, []);\n'],
    ['オプショナルチェーン f?.bind(x)', 'export const a = f?.bind(x);\n'],
    ['ブラケット記法 f["bind"](x)', "export const a = f['bind'](x);\n"],
    ['ブラケット記法 f["call"](x)', "export const a = f['call'](x);\n"],
    ['ブラケット記法 f["apply"](x, [])', "export const a = f['apply'](x, []);\n"],
    ['テンプレートブラケット記法 f[`bind`](x)', 'export const a = f[`bind`](x);\n'],
    ['分割代入 const { bind } = f', 'const { bind } = f;\nexport const a = bind;\n'],
    ['別名分割代入 const { call: c } = f', 'const { call: c } = f;\nexport const a = c;\n'],
    [
      '文字列キー分割代入 const { "apply": ap } = f',
      "const { 'apply': ap } = f;\nexport const a = ap;\n",
    ],
    [
      '引数分割代入 ({ bind }) => bind',
      'export const g = ({ bind }: { readonly bind: unknown }) => bind;\n',
    ],
    ['Reflect.apply', 'export const a = Reflect.apply(f, x, []);\n'],
    ['Reflect["apply"]', "export const a = Reflect['apply'](f, x, []);\n"],
    ['const { apply } = Reflect', 'const { apply } = Reflect;\nexport const a = apply;\n'],
    ['globalThis.Reflect.apply', 'export const a = globalThis.Reflect.apply(f, x, []);\n'],
  ])('アプリ全ファイル（本番・テスト・e2e）で %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/routes/index.tsx',
      'apps/web/src/shared/qa-auth.test.ts',
      'packages/shared/src/index.ts',
      'packages/shared/src/index.test.ts',
      'e2e/smoke.spec.ts',
      'e2e/fixtures.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-properties',
        BIND_CALL_APPLY_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['Function.prototype', 'export const a = Function.prototype;\n'],
    ['Function?.prototype', 'export const a = Function?.prototype;\n'],
    ['Function["prototype"]', "export const a = Function['prototype'];\n"],
    ['Function[`prototype`]', 'export const a = Function[`prototype`];\n'],
    ['globalThis.Function.prototype', 'export const a = globalThis.Function.prototype;\n'],
    ['globalThis["Function"].prototype', "export const a = globalThis['Function'].prototype;\n"],
    [
      'const { prototype } = Function',
      'const { prototype } = Function;\nexport const a = prototype;\n',
    ],
    [
      'const { prototype: p } = globalThis.Function',
      'const { prototype: p } = globalThis.Function;\nexport const a = p;\n',
    ],
  ])('アプリ全ファイル（本番・テスト・e2e）で %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/shared/qa-auth.test.ts',
      'packages/shared/src/index.ts',
      'e2e/smoke.spec.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        BIND_CALL_APPLY_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['apps/web/src/shared/qa-auth.test.ts', "Reflect.deleteProperty(globalThis, 'document');\n"],
    ['apps/api/src/app.ts', 'export const opts = { bind: 1, call: 2, apply: 3 };\n'],
    ['apps/api/src/app.ts', 'export const run = (f: (x: number) => number) => f(1);\n'],
    ['apps/api/src/app.test.ts', 'export const proto = Object.prototype;\n'],
  ])('%s で対象外の正当な書き方は許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(messages.filter((m) => m.message.includes(BIND_CALL_APPLY_FRAGMENT))).toEqual([]);
  });

  it('keel 本体のパッケージはアプリ専用ルールの対象外である', async () => {
    const code =
      'export const a = f.bind(x);\nexport const b = Reflect.apply(f, x, []);\nexport const p = Function.prototype;\n';
    const messages = await lintKeel(code, 'packages/runtime/src/sample.ts');
    expect(messages.filter((m) => m.message.includes(BIND_CALL_APPLY_FRAGMENT))).toEqual([]);
  });
});

describe('項目 3: apps/web/src 全ファイルで React Query のキャッシュ直接取得を禁止する', () => {
  const QUERY_CACHE_FRAGMENT =
    'React Query のキャッシュを直接取り出さないでください。再取得の対象は useAppMutation の affectedQueries で宣言してください。';

  it.each([
    ['ドット記法 getQueryCache', 'export const c = queryClient.getQueryCache();\n'],
    ['ドット記法 getMutationCache', 'export const c = queryClient.getMutationCache();\n'],
    ['オプショナルチェーン getQueryCache', 'export const c = queryClient?.getQueryCache();\n'],
    ['ブラケット記法 getQueryCache', "export const c = queryClient['getQueryCache']();\n"],
    ['ブラケット記法 getMutationCache', "export const c = queryClient['getMutationCache']();\n"],
    [
      'テンプレートブラケット記法 getQueryCache',
      'export const c = queryClient[`getQueryCache`]();\n',
    ],
    [
      '分割代入 const { getQueryCache } = qc',
      'const { getQueryCache } = qc;\nexport const c = getQueryCache();\n',
    ],
    [
      '別名分割代入 const { getMutationCache: get } = qc',
      'const { getMutationCache: get } = qc;\nexport const c = get();\n',
    ],
    [
      '文字列キー分割代入 const { "getQueryCache": get } = qc',
      "const { 'getQueryCache': get } = qc;\nexport const c = get();\n",
    ],
    [
      '引数分割代入 ({ getQueryCache }) => getQueryCache()',
      'export const f = ({ getQueryCache }: { readonly getQueryCache: () => unknown }) => getQueryCache();\n',
    ],
  ])(
    'apps/web/src の全ファイル（本番・テスト・api-client・qa）で %s を禁止する',
    async (_label, code) => {
      for (const filePath of [
        'apps/web/src/features/clients/pages/ClientsPage.tsx',
        'apps/web/src/features/clients/components/client-query-cache.ts',
        'apps/web/src/features/clients/components/client-query-cache.test.ts',
        'apps/web/src/routes/__root.tsx',
        'apps/web/src/shared/api-client.ts',
        'apps/web/src/shared/api-client.test.ts',
        'apps/web/src/shared/qa-auth.ts',
        'apps/web/src/shared/qa-auth.test.ts',
      ]) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-properties',
          QUERY_CACHE_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const q = queryClient.invalidateQueries({ queryKey: ["clients"] });\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const obj = { getQueryCache: 1, getMutationCache: 2 };\n',
    ],
    ['apps/api/src/app.ts', 'export const c = client.getQueryCache();\n'],
    ['apps/web/helper.ts', 'export const c = client.getQueryCache();\n'],
    ['e2e/smoke.spec.ts', 'export const c = client.getQueryCache();\n'],
  ])('%s で正当な書き方・対象外パスは許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(messages.filter((m) => m.message.includes(QUERY_CACHE_FRAGMENT))).toEqual([]);
  });

  it('keel 本体の packages/ui はアプリ専用ルールの対象外である', async () => {
    const code =
      'export const a = queryClient.getQueryCache();\nexport const b = queryClient.getMutationCache();\n';
    const messages = await lintKeel(code, 'packages/ui/src/sample.ts');
    expect(messages.filter((m) => m.message.includes(QUERY_CACHE_FRAGMENT))).toEqual([]);
  });
});

describe('項目 4: no-zod-coerce でオブジェクトリテラルの coerce キーを全ファイル禁止する', () => {
  const COERCE_FRAGMENT = 'z.coerce は空文字や null を黙って 0 に変換するため禁止です';

  it.each([
    ['z.number({ coerce: true })', 'export const S = z.number({ coerce: true });\n'],
    ['z.date({ coerce: false })', 'export const S = z.date({ coerce: false });\n'],
    ['文字列キー { "coerce": true }', "export const S = z.number({ 'coerce': true });\n"],
    ['計算文字列キー { ["coerce"]: true }', "export const S = z.number({ ['coerce']: true });\n"],
    [
      '計算テンプレートキー { [`coerce`]: true }',
      'export const S = z.number({ [`coerce`]: true });\n',
    ],
    ['省略記法 { coerce }', 'const coerce = true;\nexport const S = z.number({ coerce });\n'],
    [
      '変数経由スプレッド const o = { coerce: true }',
      'const o = { coerce: true };\nexport const S = z.number({ ...o });\n',
    ],
  ])('アプリ全ファイル（本番・テスト・型・e2e）で %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/domain/client/client.type.ts',
      'apps/api/src/app.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/features/clients/api.ts',
      'packages/shared/src/index.ts',
      'e2e/smoke.spec.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身のソース・テストファイルでもオブジェクトリテラルの coerce キーを禁止する', async () => {
    const code = 'export const S = z.number({ coerce: true });\n';
    for (const filePath of [
      'packages/runtime/src/sample.ts',
      'packages/runtime/src/sample.test.ts',
    ]) {
      const hits = matchingMessages(
        await lintKeel(code, filePath),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['coerce という名前の変数', 'export const coerce = 1;\n'],
    ['型リテラルの coerce プロパティ', 'export type Opts = { readonly coerce: boolean };\n'],
    ['変数キー { [coerce]: 1 }', "const coerce = 'foo';\nexport const o = { [coerce]: 1 };\n"],
    ['通常の z.number()', 'export const S = z.number().int().min(1);\n'],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/domain/client/client.type.ts'),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 7: アプリ本番コードで項目 5 以外の書き換え入口を禁止する', () => {
  const IMMUTABLE_ENTRY_FRAGMENT =
    'オブジェクトや配列を書き換える関数（Object.assign・defineProperty・setPrototypeOf・Reflect・Proxy・アクセサなど）を使わないでください';

  it.each([
    ['別名経由の O.assign', 'const O = Object;\nexport const x = O.assign(a, b);\n'],
    ['ブラケット記法 O["assign"]', "const O = Object;\nexport const x = O['assign'](a, b);\n"],
    [
      'テンプレートブラケット記法 O[`assign`]',
      'const O = Object;\nexport const x = O[`assign`](a, b);\n',
    ],
    ['分割代入 const { assign } = O', 'const { assign } = O;\nexport const x = assign(a, b);\n'],
    [
      '別名分割代入 const { assign: m } = O',
      'const { assign: m } = O;\nexport const x = m(a, b);\n',
    ],
    [
      '引数分割代入 ({ assign }) => assign',
      'export const f = ({ assign }: typeof Object) => assign;\n',
    ],
    ['別名経由の O.defineProperty', "const O = Object;\nO.defineProperty(a, 'k', { value: 1 });\n"],
    [
      'ブラケット記法 O["defineProperty"]',
      "const O = Object;\nO['defineProperty'](a, 'k', { value: 1 });\n",
    ],
    [
      '別名経由の O.defineProperties',
      'const O = Object;\nO.defineProperties(a, { k: { value: 1 } });\n',
    ],
    ['別名経由の O.setPrototypeOf', 'const O = Object;\nO.setPrototypeOf(a, null);\n'],
    ['受け手不問の deleteProperty', "export const ok = r.deleteProperty(a, 'k');\n"],
    ['ブラケット記法 r["deleteProperty"]', "export const ok = r['deleteProperty'](a, 'k');\n"],
    ['__defineGetter__ (ドット)', "a.__defineGetter__('k', () => 1);\n"],
    ['__defineGetter__ (ブラケット)', "a['__defineGetter__']('k', () => 1);\n"],
    ['__defineSetter__ (ドット)', "a.__defineSetter__('k', (v: unknown) => { void v; });\n"],
    [
      '__defineSetter__ (分割代入)',
      'const { __defineSetter__: defSet } = a;\nexport const x = defSet;\n',
    ],
    ['任意オブジェクトの .Reflect', 'export const R = g.Reflect;\n'],
    ['任意オブジェクトの ["Reflect"]', "export const R = g['Reflect'];\n"],
    ['任意オブジェクトの [`Reflect`]', 'export const R = g[`Reflect`];\n'],
    ['任意オブジェクトからの Reflect 分割代入', 'const { Reflect: R } = g;\nexport const x = R;\n'],
    ['任意オブジェクトの .Proxy', 'export const P = g.Proxy;\n'],
    ['任意オブジェクトの ["Proxy"]', "export const P = g['Proxy'];\n"],
    ['任意オブジェクトの [`Proxy`]', 'export const P = g[`Proxy`];\n'],
    ['任意オブジェクトからの Proxy 分割代入', 'const { Proxy: P } = g;\nexport const x = P;\n'],
  ])('apps/*/src の本番コードでプロパティ経由 (%s) を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/adapter/infrastructure/db/client.ts',
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'apps/web/src/shared/api-client.ts',
      'apps/worker/src/job.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-properties',
        IMMUTABLE_ENTRY_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['グローバル Reflect 別名', 'export const R = Reflect;\n'],
    ['Reflect.set', "export const ok = Reflect.set(a, 'k', 1);\n"],
    ['Reflect.construct', 'export const x = Reflect.construct(Fn, []);\n'],
    ['グローバル Proxy 別名', 'export const P = Proxy;\n'],
    ['new Proxy', 'export const p = new Proxy({}, {});\n'],
    ['globalThis.Reflect', 'export const R = globalThis.Reflect;\n'],
    ['window["Proxy"]', "export const P = window['Proxy'];\n"],
    [
      'globalThis からの Reflect 分割代入',
      'const { Reflect: R } = globalThis;\nexport const x = R;\n',
    ],
  ])('apps/*/src の本番コードで Reflect / Proxy (%s) を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'apps/worker/src/job.ts',
    ]) {
      const hits = (await lintApp(code, filePath)).filter(
        ({ ruleId }) =>
          ruleId === 'no-restricted-globals' ||
          ruleId === 'no-restricted-properties' ||
          ruleId === 'no-restricted-syntax',
      );
      expect({ filePath, hit: hits.length >= 1 }).toEqual({ filePath, hit: true });
    }
  });

  it.each([
    ['オブジェクトリテラルの getter', 'export const o = { get x() { return 1; } };\n'],
    ['オブジェクトリテラルの setter', 'export const o = { set x(v: number) { void v; } };\n'],
    ['文字列キーの getter', "export const o = { get 'x'() { return 1; } };\n"],
    ['計算キーの getter', 'export const o = { get [k]() { return 1; } };\n'],
    [
      'ネストしたオブジェクトの getter',
      'export const o = { nested: { get x() { return 1; } } };\n',
    ],
  ])('apps/*/src の本番コードでアクセサ (%s) を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/adapter/infrastructure/db/client.ts',
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'apps/web/src/shared/api-client.ts',
      'apps/worker/src/job.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        IMMUTABLE_ENTRY_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'apps/api/src/app.ts',
      'export const o = { assign: true, defineProperty: 1, Reflect: 2, Proxy: 3 };\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const o = { get() { return 1; }, set(v: number) { return v; } };\n',
    ],
    ['apps/api/src/app.ts', 'export const merged = { ...a, ...b };\n'],
    [
      'apps/web/src/shared/qa-auth.test.ts',
      "Object.defineProperty(globalThis, 'document', { value: { get cookie() { return ''; }, set cookie(v: string) { void v; } } });\nReflect.deleteProperty(globalThis, 'document');\n",
    ],
    [
      'apps/api/src/app.test.ts',
      'export const x = Object.assign({}, a);\nexport const p = new Proxy({}, {});\n',
    ],
    ['e2e/smoke.spec.ts', 'export const o = { get x() { return 1; } };\n'],
  ])('%s で正当な書き方・対象外ファイルは許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(messages.filter((m) => m.message.includes(IMMUTABLE_ENTRY_FRAGMENT))).toEqual([]);
  });

  it('keel 本体のパッケージはアプリ専用ルールの対象外である', async () => {
    const code =
      'export const x = Object.assign({}, a);\nexport const o = { get x() { return 1; } };\n';
    const messages = await lintKeel(code, 'packages/runtime/src/sample.ts');
    expect(messages.filter((m) => m.message.includes(IMMUTABLE_ENTRY_FRAGMENT))).toEqual([]);
  });
});
