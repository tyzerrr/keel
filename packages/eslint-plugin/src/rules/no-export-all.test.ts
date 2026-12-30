import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noExportAllRule } from './no-export-all.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/runtime/src/index.ts';

ruleTester.run('no-export-all', noExportAllRule, {
  valid: [
    ...newBypassSnippets({
      target: 'ns.a',
      prelude: "import * as ns from './a.js';",
      use: (x) => `export const value = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    ...newBypassSnippets({
      target: 'a',
      prelude: "import { a } from './a.js';",
      use: (x) => `export const value = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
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
    {
      name: '名前空間から公開するメンバーを明示列挙する分割代入 export は許可される',
      filename,
      code: "import * as ns from './a.js'; export const { a, b } = ns;",
    },
    {
      name: '型アサーション経由でも名前空間から公開メンバーを分割代入する export は許可される',
      filename,
      code: "import * as ns from './a.js'; export const { a } = ns as unknown as Api;",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'ns',
      prelude: "import * as ns from './a.js';",
      use: (x) => `export const api = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noNamespaceReExport' }],
    }),
    ...newBypassCases({
      target: 'ns',
      prelude: "import * as ns from './a.js';",
      use: (x) => `export default ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noNamespaceReExport' }],
    }),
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
    {
      name: '名前空間の分割代入で残余プロパティを export するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export const { a, ...rest } = ns;",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
    {
      name: '初期化済み export let へ後から名前空間を再代入するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export let api = fallback; api = ns;",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
    {
      name: '未初期化 export let へ後から名前空間を代入するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export let api; api = ns;",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
    {
      name: 'コンテナオブジェクトから分割代入して名前空間をそのまま export するとエラーになる',
      filename,
      code: "import * as ns from './a.js'; export const { held } = { held: ns };",
      errors: [{ messageId: 'noNamespaceReExport' }],
    },
  ],
});
