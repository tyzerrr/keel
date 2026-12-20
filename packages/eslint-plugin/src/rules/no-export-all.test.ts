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
      name: '名前空間 import を内部で使い、メンバーだけを export するのは許可される',
      filename,
      code: "import * as ns from './a.js'; import type * as Types from './a.type.js'; const run = () => ns.a(); export const b = ns.b; export type Foo = Types.Foo; export { run }; export default ns.c;",
    },
    {
      name: '名前付き import の再 export は許可される',
      filename,
      code: "import { a, type Foo } from './a.js'; import b from './b.js'; export { a, b, type Foo }; export const c = a; export default b;",
    },
    {
      name: '名前空間と同名でも別スコープのローカル変数の export は許可される',
      filename,
      code: "import * as ns from './a.js'; export const run = (ns: number) => ns; export const value = ns.a;",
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
    {
      name: '名前空間 import をそのまま export { ns } するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export { ns };",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
    {
      name: '名前空間 import を別名で export { ns as api } するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export { ns as api };",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
    {
      name: '型の名前空間 import を export type { Types } / export { type Types } するとエラーになる',
      filename,
      code: "import type * as Types from './a.type.js'; import * as Other from './b.type.js'; export type { Types }; export { type Other };",
      errors: [{ messageId: 'noNamespaceReExport' }, { messageId: 'noNamespaceReExport' }],
    },
    {
      name: '名前空間 import を export const に代入するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export const api = ns; export const typed = ns satisfies object;",
      errors: [{ messageId: 'noNamespaceReExport' }, { messageId: 'noNamespaceReExport' }],
    },
    {
      name: '名前空間 import を export default するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export default ns;",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
    {
      name: 'ローカル変数を経由した名前空間の export もエラーになる',
      filename,
      code: "import * as ns from './a.js'; const api = ns; const alias = api; export { alias }; export default api;",
      errors: [{ messageId: 'noNamespaceReExport' }, { messageId: 'noNamespaceReExport' }],
    },
  ],
});
