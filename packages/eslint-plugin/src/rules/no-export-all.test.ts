import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noExportAllRule } from './no-export-all.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

const filename = '/repo/packages/runtime/src/index.ts';

ruleTester.run('no-export-all', noExportAllRule, {
  valid: [
    {
      name: '名前付き再 export は許可される',
      filename,
      code: "export { a, b } from './a.js';",
    },
    {
      name: '型のみの名前付き再 export は許可される',
      filename,
      code: "export type { Foo } from './a.type.js'; export { a, type Bar } from './a.js';",
    },
    {
      name: '別名付きの名前付き再 export は許可される',
      filename,
      code: "export { a as b } from './a.js';",
    },
    {
      name: '名前空間 import は再 export ではないため許可される',
      filename,
      code: "import * as ns from './a.js'; export const value = ns.a;",
    },
    {
      name: 'ローカル宣言の export は許可される',
      filename,
      code: 'const a = 1; export { a }; export const b = 2; export default a;',
    },
  ],
  invalid: [
    {
      name: 'export * from はエラーになる',
      filename,
      code: "export * from './a.js';",
      errors: [{ messageId: 'noExportAll' }],
    },
    {
      name: 'export * as ns from はエラーになる',
      filename,
      code: "export * as ns from './a.js';",
      errors: [{ messageId: 'noExportAll' }],
    },
    {
      name: 'export type * from はエラーになる',
      filename,
      code: "export type * from './a.type.js';",
      errors: [{ messageId: 'noExportAll' }],
    },
    {
      name: 'export type * as Types from はエラーになる',
      filename,
      code: "export type * as Types from './a.type.js';",
      errors: [{ messageId: 'noExportAll' }],
    },
    {
      name: '外部パッケージの export * もエラーになる',
      filename,
      code: "export * from 'zod';",
      errors: [{ messageId: 'noExportAll' }],
    },
    {
      name: '名前付き再 export と併記しても export * はそれぞれエラーになる',
      filename,
      code: "export { a } from './a.js'; export * from './b.js'; export * as c from './c.js';",
      errors: [{ messageId: 'noExportAll' }, { messageId: 'noExportAll' }],
    },
  ],
});
