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
