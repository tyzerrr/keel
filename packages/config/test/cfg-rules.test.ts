import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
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

describe('項目 1: z.coerce の全ファイル禁止', () => {
  const COERCE_FRAGMENT = 'z.coerce は空文字や null を黙って 0 に変換するため禁止です';

  it.each([
    ['ドット記法', 'export const Port = z.coerce.number();\n'],
    ['ブラケット記法', "export const Port = z['coerce'].number();\n"],
    ['別名 import', "import { z as zod } from 'zod';\nexport const Port = zod.coerce.number();\n"],
    [
      '名前空間 import',
      "import * as zod from 'zod';\nexport const Port = zod.z.coerce.number();\n",
    ],
    ['分割代入', 'const { coerce } = z;\nexport const Port = coerce.number();\n'],
    ['関数引数の分割代入', 'export const make = ({ coerce }: typeof z) => coerce.number();\n'],
    ['ネスト分割代入', 'const { z: { coerce: c } } = zod;\nexport const Port = c.number();\n'],
    [
      'zod からの直接 import',
      "import { coerce } from 'zod';\nexport const Port = coerce.number();\n",
    ],
    [
      'zod からの別名 import',
      "import { coerce as c } from 'zod';\nexport const Port = c.number();\n",
    ],
    ['テンプレートリテラルブラケット記法', 'export const Port = z[`coerce`].number();\n'],
    ['zod からの再 export', "export { coerce } from 'zod';\n"],
    ['zod からの別名再 export', "export { coerce as num } from 'zod';\n"],
  ])('アプリ側の非ルート・テストを含む全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/main.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/features/clients/api.ts',
      'packages/shared/src/index.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身のソース・テストファイルでも z.coerce を禁止する', async () => {
    const code = 'export const Port = z.coerce.number();\n';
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
    [
      'newIntegerQueryParamSchema の利用',
      "import { newIntegerQueryParamSchema } from '@keel/runtime';\nexport const Port = newIntegerQueryParamSchema({ min: 1, max: 65_535 });\n",
    ],
    ['通常の z.number()', 'export const Port = z.number().int().min(1);\n'],
    [
      'coerce という名前の変数・オブジェクトプロパティ',
      'export const coerce = 1;\nexport const obj = { coerce };\n',
    ],
    ['zod からの z 再 export', "export { z } from 'zod';\n"],
    ['別モジュールからの coerce 再 export', "export { coerce } from './semver.ts';\n"],
    ['テンプレートリテラルで別プロパティを参照', 'export const Name = z[`string`]();\n'],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/main.ts'),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      ),
    ).toEqual([]);
  });

  it('apps/web では web でそのまま使える z.string().regex(...) 代替案を案内し、そのコードはエラー 0 件になる', async () => {
    const filePath = 'apps/web/src/features/clients/api.ts';
    const hits = matchingMessages(
      await lintApp('export const Port = z.coerce.number();\n', filePath),
      'no-restricted-syntax',
      COERCE_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toContain('z.string().regex(');

    const guidedCode =
      "import { z } from 'zod';\nconst PortSchema = z.string().regex(/^-?\\d+$/).transform(Number).pipe(z.number().int().safe());\nconst parsePort = (raw: unknown) => PortSchema.safeParse(raw);\nvoid parsePort;\n";
    expect(await lintApp(guidedCode, filePath)).toEqual([]);
  });
});
