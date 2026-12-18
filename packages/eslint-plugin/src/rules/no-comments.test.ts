import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noCommentsRule } from './no-comments.js';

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
  ],
});
