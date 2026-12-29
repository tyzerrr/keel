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
