import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { TSESLint } from '@typescript-eslint/utils';
import { afterAll, describe, expect, it } from 'vitest';
import { noCommentsRule } from './no-comments.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  linterOptions: {
    reportUnusedDisableDirectives: 'off',
  },
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

ruleTester.run('no-comments', noCommentsRule, {
  valid: [
    {
      name: 'コメントを含まないコードは許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'export const answer = 42;',
    },
    {
      name: '先頭行のシェバンはインタプリタ指定子として許可される',
      filename: '/repo/packages/cli/src/bin.ts',
      code: '#!/usr/bin/env node\nexport const run = () => 0;',
    },
    {
      name: '文字列リテラル内のスラッシュやアスタリスクはコメントではない',
      filename: '/repo/apps/api/src/url.ts',
      code: "export const endpoint = 'https://example.com/*test*/';",
    },
    {
      name: '型宣言ファイル先頭の types 参照ディレクティブは許可される',
      filename: '/repo/apps/web/src/env.d.ts',
      code: '/// <reference types="vite/client" />\ninterface ImportMetaEnv {\n  readonly VITE_API_URL: string;\n}',
    },
    {
      name: '型宣言ファイル先頭の lib 参照ディレクティブは許可される',
      filename: '/repo/apps/web/src/env.d.mts',
      code: '/// <reference lib=\'dom\' />\n/// <reference types="vite/client" />\nexport {};',
    },
    {
      name: '文を含まない型宣言ファイルの types 参照ディレクティブは許可される',
      filename: 'C:\\repo\\apps\\web\\src\\vite-env.d.ts',
      code: '/// <reference types="vite/client" />',
    },
  ],
  invalid: [
    {
      name: '行コメントはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: '// stale comment\nexport const answer = 42;',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: 'ブロックコメントはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: '/* block comment */\nexport const answer = 42;',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: 'JSDoc コメントはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: '/** JSDoc comment */\nexport const answer = 42;',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: 'eslint-disable コメントはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: '// eslint-disable-next-line no-console\nexport const answer = 42;\n/* eslint-disable no-console */',
      errors: [
        { messageId: 'noComments', line: 1 },
        { messageId: 'noComments', line: 3 },
      ],
    },
    {
      name: '@ts-expect-error と @ts-ignore はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: '// @ts-expect-error\nexport const a = 1;\n// @ts-ignore\nexport const b = 2;',
      errors: [
        { messageId: 'noComments', line: 1 },
        { messageId: 'noComments', line: 3 },
      ],
    },
    {
      name: 'シェバンの後に続く通常コメントはエラーになる',
      filename: '/repo/packages/cli/src/bin.ts',
      code: '#!/usr/bin/env node\n// explanation\nexport const run = () => 0;',
      errors: [{ messageId: 'noComments', line: 2 }],
    },
    {
      name: '先頭行でもシェバンではなく行コメントとして書かれた #! はエラーになる',
      filename: '/repo/packages/cli/src/bin.ts',
      code: '// #!/usr/bin/env node\nexport const run = () => 0;',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: 'JSX 内のブロックコメントはエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'export const View = () => <div>{/* hidden comment */}</div>;',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: '型宣言ファイルでも path 参照ディレクティブはエラーになる',
      filename: '/repo/apps/web/src/env.d.ts',
      code: '/// <reference path="./other.d.ts" />\nexport {};',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: '型宣言ファイルでも通常の行コメントはエラーになる',
      filename: '/repo/apps/web/src/env.d.ts',
      code: '/// <reference types="vite/client" />\n// note\nexport {};',
      errors: [{ messageId: 'noComments', line: 2 }],
    },
    {
      name: '型宣言ファイルでも最初の文より後の types 参照ディレクティブはエラーになる',
      filename: '/repo/apps/web/src/env.d.ts',
      code: 'export {};\n/// <reference types="vite/client" />',
      errors: [{ messageId: 'noComments', line: 2 }],
    },
    {
      name: '型宣言ファイルでもブロックコメント形式の参照ディレクティブはエラーになる',
      filename: '/repo/apps/web/src/env.d.ts',
      code: '/* <reference types="vite/client" /> */\nexport {};',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: '通常ファイルの types 参照ディレクティブはエラーになる',
      filename: '/repo/apps/web/src/main.ts',
      code: '/// <reference types="vite/client" />\nexport const answer = 42;',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
    {
      name: '参照ディレクティブの後ろに説明を続けた行はエラーになる',
      filename: '/repo/apps/web/src/env.d.ts',
      code: '/// <reference types="vite/client" /> vite types\nexport {};',
      errors: [{ messageId: 'noComments', line: 1 }],
    },
  ],
});

const SELF_DISABLING_SOURCE =
  '/* eslint-disable */\n/* eslint-disable @keel/no-comments */\nexport const a = 1; // eslint-disable-line @keel/no-comments';

const lintWithInlineConfig = (noInlineConfig: boolean): readonly number[] =>
  new TSESLint.Linter({ configType: 'flat' })
    .verify(
      SELF_DISABLING_SOURCE,
      [
        {
          files: ['**/*.ts'],
          plugins: { '@keel': { rules: { 'no-comments': noCommentsRule } } },
          rules: { '@keel/no-comments': 'error' },
          linterOptions: { noInlineConfig },
          languageOptions: { parser: tsParser },
        },
      ],
      'apps/api/src/features/invoice/service.ts',
    )
    .filter((message) => message.ruleId === '@keel/no-comments')
    .map((message) => message.line);

describe('no-comments と eslint-disable ディレクティブ', () => {
  it('noInlineConfig 有効時は全無効化や自己無効化の eslint-disable もすべてエラーになる', () => {
    expect(lintWithInlineConfig(true)).toStrictEqual([1, 2, 3]);
  });

  it('noInlineConfig 無効時は eslint-disable で自身の報告が抑制されるため設定側での併用が必須である', () => {
    expect(lintWithInlineConfig(false)).toStrictEqual([]);
  });
});
