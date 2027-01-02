import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const keelEslint = new ESLint({
  cwd: repositoryRoot,
  overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
});

const APP_PATHS = [
  'scripts/helper.ts',
  'apps/api/src/main.ts',
  'apps/api/src/app.test.ts',
  'apps/api/src/qa-main.ts',
  'apps/api/src/__qa/x.ts',
  'apps/api/src/adapter/infrastructure/db/client.ts',
  'apps/web/src/x.tsx',
  'apps/web/src/x.test.tsx',
  'packages/shared/src/x.ts',
  'packages/shared/src/x.mjs',
  'e2e/fixtures.ts',
  'e2e/x.spec.ts',
  'e2e/qa/x.qa.spec.ts',
];

const KEEL_PATHS = ['packages/cli/src/sample.ts', 'packages/cli/src/sample.test.ts'];

const findReports = async (params: {
  readonly eslint: ESLint;
  readonly root: string;
  readonly path: string;
  readonly code: string;
  readonly message: string;
}): Promise<readonly string[]> => {
  const results = await params.eslint.lintText(params.code, {
    filePath: resolve(params.root, params.path),
  });
  const messages = results.flatMap((result) => result.messages);
  expect(messages.filter(({ fatal }) => fatal === true)).toEqual([]);
  return messages.flatMap(({ ruleId, message }) =>
    ruleId !== null && message.includes(params.message) ? [ruleId] : [],
  );
};

const listUnreportedPaths = async (params: {
  readonly target: 'app' | 'keel';
  readonly code: string;
  readonly message: string;
}): Promise<readonly string[]> => {
  const { eslint, root, paths } =
    params.target === 'app'
      ? { eslint: appEslint, root: '/repo', paths: APP_PATHS }
      : { eslint: keelEslint, root: repositoryRoot, paths: KEEL_PATHS };
  const found = await Promise.all(
    paths.map(async (path) => ({
      path,
      reports: await findReports({ ...params, eslint, root, path }),
    })),
  );
  return found.flatMap(({ path, reports }) => (reports.length === 0 ? [path] : []));
};

describe('process.getBuiltinModule の禁止', () => {
  const MESSAGE = 'process から組み込みモジュールを取り出す読み込みは';

  it.each([
    ['プロパティ参照', "export const fs = process.getBuiltinModule('node:fs');\n"],
    ['呼び出さない参照', 'export const load = process.getBuiltinModule;\n'],
    ['省略可能な呼び出し', "export const fs = process.getBuiltinModule?.('node:fs');\n"],
    ['ブラケット記法', "export const fs = process['getBuiltinModule']('node:fs');\n"],
    ['テンプレートリテラルのキー', "export const fs = process[`getBuiltinModule`]('node:fs');\n"],
    ['分割代入', 'const { getBuiltinModule } = process;\nexport const load = getBuiltinModule;\n'],
    [
      '別名の分割代入',
      "const { 'getBuiltinModule': load } = process;\nexport const fs = load('node:fs');\n",
    ],
    [
      '入れ子の分割代入',
      'const { process: { getBuiltinModule: load } } = globalThis;\nexport const fs = load;\n',
    ],
    ['globalThis 経由', "export const fs = globalThis.process.getBuiltinModule('node:fs');\n"],
    ['global 経由', "export const fs = global.process.getBuiltinModule('node:fs');\n"],
    [
      'node:process の default import',
      "import proc from 'node:process';\nexport const fs = proc.getBuiltinModule('node:fs');\n",
    ],
    [
      'node:process の名前空間 import',
      "import * as proc from 'node:process';\nexport const fs = proc.getBuiltinModule('node:fs');\n",
    ],
    [
      'node:process の名前つき import',
      "import { getBuiltinModule } from 'node:process';\nexport const fs = getBuiltinModule('node:fs');\n",
    ],
    [
      'process の別名 import',
      "import { getBuiltinModule as load } from 'process';\nexport const fs = load('node:fs');\n",
    ],
    ['node:process からの再 export', "export { getBuiltinModule } from 'node:process';\n"],
    ['process からの再 export', "export { getBuiltinModule as load } from 'process';\n"],
    ['node:process の全体の再 export', "export * from 'node:process';\n"],
  ])('%s を、案件と keel の本番・テストの両方で報告する', async (_label, code) => {
    expect({
      app: await listUnreportedPaths({ target: 'app', code, message: MESSAGE }),
      keel: await listUnreportedPaths({ target: 'keel', code, message: MESSAGE }),
    }).toEqual({ app: [], keel: [] });
  });

  it('代わりに使うもの（静的な import 文）を案内する', async () => {
    expect(
      await listUnreportedPaths({
        target: 'app',
        code: "export const fs = process.getBuiltinModule('node:fs');\n",
        message: 'トップレベルの静的な import 文を使ってください',
      }),
    ).toEqual([]);
  });

  it.each([
    ['process のほかのプロパティ', 'export const dir = process.cwd();\n'],
    ['node:process のほかの名前', "import { argv } from 'node:process';\nexport const a = argv;\n"],
    ['同じ名前の自前の関数', 'export const getBuiltinModule = (name: string): string => name;\n'],
  ])('%s は報告しない', async (_label, code) => {
    expect(await listUnreportedPaths({ target: 'app', code, message: MESSAGE })).toEqual(APP_PATHS);
  });
});

describe('node:module / module の禁止', () => {
  const MESSAGE = '案件のコードでは node:module / module を読み込めません';

  it.each([
    [
      '名前つき import',
      "import { builtinModules } from 'node:module';\nexport const names = builtinModules;\n",
    ],
    [
      '接頭辞なしの名前つき import',
      "import { isBuiltin } from 'module';\nexport const f = isBuiltin;\n",
    ],
    ['register の import', "import { register } from 'node:module';\nexport const f = register;\n"],
    [
      'registerHooks の import',
      "import { registerHooks } from 'module';\nexport const f = registerHooks;\n",
    ],
    ['名前空間 import', "import * as mod from 'node:module';\nexport const m = mod;\n"],
    ['default import', "import mod from 'module';\nexport const m = mod;\n"],
    ['型だけの import', "import type { Module } from 'node:module';\nexport type M = Module;\n"],
    ['副作用だけの import', "import 'node:module';\n"],
    ['import 代入', "import mod = require('node:module');\nexport const m = mod;\n"],
    ['名前つきの再 export', "export { register } from 'node:module';\n"],
    ['全体の再 export', "export * from 'module';\n"],
    ['動的 import', "export const load = async () => await import('node:module');\n"],
    ['接頭辞なしの動的 import', "export const load = async () => await import('module');\n"],
    [
      'テンプレートリテラルの動的 import',
      'export const load = async () => await import(`node:module`);\n',
    ],
    [
      'satisfies つきの動的 import',
      "export const load = async () => await import('node:module' satisfies string);\n",
    ],
    ['require', "export const m = require('node:module');\n"],
    ['テンプレートリテラルの require', 'export const m = require(`module`);\n'],
    ['satisfies つきの require', "export const m = require('module' satisfies string);\n"],
    ['globalThis.require', "export const m = globalThis.require('module');\n"],
    ['global.require の省略可能な呼び出し', "export const m = global.require?.('node:module');\n"],
    ['ブラケット記法の require', "export const m = globalThis['require']('node:module');\n"],
    ['テンプレートキーの require', 'export const m = global[`require`](`node:module`);\n'],
  ])('案件の本番・テストの全ファイルで %s を報告する', async (_label, code) => {
    expect(await listUnreportedPaths({ target: 'app', code, message: MESSAGE })).toEqual([]);
  });

  it.each([
    ['node:module', 'register'],
    ['node:module', 'registerHooks'],
    ['module', 'register'],
    ['module', 'registerHooks'],
  ])('keel 自身でも、%s の %s の import を報告する', async (source, name) => {
    expect(
      await listUnreportedPaths({
        target: 'keel',
        code: `import { ${name} as install } from '${source}';\nexport const f = install;\n`,
        message: 'createRequire は CommonJS の require を迂回導入できるため禁止です',
      }),
    ).toEqual([]);
  });

  it('代わりに使うもの（静的な import 文）を案内する', async () => {
    expect(
      await listUnreportedPaths({
        target: 'app',
        code: "import { register } from 'node:module';\nexport const f = register;\n",
        message: 'トップレベルの静的な import 文で直接読み込んでください',
      }),
    ).toEqual([]);
  });

  it.each([
    ['ほかの組み込みモジュール', "import { join } from 'node:path';\nexport const f = join;\n"],
    ['自分のファイルの module', "import { m } from './module.ts';\nexport const f = m;\n"],
    ['ほかの名前の動的 import', "export const load = async () => await import('./module.ts');\n"],
    ['require ではない呼び出し', "export const m = lookup('node:module');\n"],
  ])('%s は報告しない', async (_label, code) => {
    expect(await listUnreportedPaths({ target: 'app', code, message: MESSAGE })).toEqual(APP_PATHS);
  });
});
