import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noJsImportExtensionRule } from './no-js-import-extension.ts';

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

const filename = '/repo/packages/runtime/src/invoice.ts';

ruleTester.run('no-js-import-extension', noJsImportExtensionRule, {
  valid: [
    {
      name: '実ファイルの .ts / .tsx / .mts / .cts 拡張子を使う相対 import は許可される',
      filename,
      code: "import { a } from './a.ts'; import { B } from '../ui/B.tsx'; import { c } from './c.mts'; import { d } from './d.cts';",
    },
    {
      name: '.mjs / .cjs / .css / .json / 拡張子なしの相対 import は許可される',
      filename,
      code: "import a from './a.mjs'; import b from './b.cjs'; import './style.css'; import data from './data.json' with { type: 'json' }; import { fixtures } from './fixtures';",
    },
    {
      name: '外部パッケージのサブパスに付いた .js は許可される',
      filename,
      code: "import { x } from 'foo/bar.js'; import y from '@scope/pkg/dist/index.js'; export * from 'foo/baz.js'; const z = import('foo/qux.jsx');",
    },
    {
      name: '@/ エイリアスでも .ts / .tsx なら許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "import { api } from '@/lib/api.ts'; import { Button } from '@/components/Button.tsx';",
    },
    {
      name: 're-export と動的 import でも .ts を使えば許可される',
      filename,
      code: "export { a } from './a.ts'; export * from './b.ts'; export * as c from './c.ts'; const d = import('./d.ts'); const e = import(`./e.ts`);",
    },
    {
      name: 'source を持たない export や式を渡す動的 import は対象外',
      filename,
      code: 'const a = 1; export { a }; export const load = (name: string) => import(`./${name}.js`);',
    },
    {
      name: '.js 拡張子に見えるだけのディレクトリ名や別拡張子は許可される',
      filename,
      code: "import { a } from './next.js/index.ts'; import { b } from './b.json'; import { c } from './c.jsonc';",
    },
    {
      name: 'import 型でも .ts や外部パッケージなら許可される',
      filename,
      code: "type A = import('./a.ts').A; type B = import('foo/bar.js').B; type C = typeof import('../c.tsx');",
    },
    {
      name: 'import = require でも .ts や外部パッケージなら許可される',
      filename: '/repo/packages/cli/src/main.cts',
      code: "import a = require('./a.ts'); import b = require('foo/bar.js'); import type c = require('../c.cts');",
    },
    {
      name: 'JavaScript ファイルは対象外',
      filename: '/repo/packages/cli/scripts/build.mjs',
      code: "import { a } from './a.js'; export * from '../b.js';",
    },
    {
      name: 'cjs / js ファイルも対象外',
      filename: '/repo/packages/cli/scripts/build.js',
      code: "import { a } from './a.js'; const b = import('./b.jsx');",
    },
  ],
  invalid: [
    {
      name: '相対 import の .js はエラーになる',
      filename,
      code: "import { a } from './a.js';",
      errors: [
        { messageId: 'noJsImportExtension', data: { specifier: './a.js', suggestion: './a.ts' } },
      ],
    },
    {
      name: '親ディレクトリへの相対 import の .jsx はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "import { Button } from '../../ui/Button.jsx';",
      errors: [
        {
          messageId: 'noJsImportExtension',
          data: { specifier: '../../ui/Button.jsx', suggestion: '../../ui/Button.tsx' },
        },
      ],
    },
    {
      name: '@/ エイリアスの .js / .jsx はエラーになり、拡張子なしまたは相対パスを案内する',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "import { api } from '@/lib/api.js'; import { Button } from '@/components/Button.jsx';",
      errors: [
        {
          messageId: 'noJsImportExtensionAlias',
          data: { specifier: '@/lib/api.js', suggestion: '@/lib/api' },
        },
        {
          messageId: 'noJsImportExtensionAlias',
          data: { specifier: '@/components/Button.jsx', suggestion: '@/components/Button' },
        },
      ],
    },
    {
      name: '型のみの import と副作用 import の .js もエラーになる',
      filename,
      code: "import type { A } from './a.js'; import './polyfill.js';",
      errors: [{ messageId: 'noJsImportExtension' }, { messageId: 'noJsImportExtension' }],
    },
    {
      name: 'export { ... } from と export * from の .js はエラーになる',
      filename,
      code: "export { a } from './a.js'; export type { B } from './b.js'; export * from '../c.js'; export * as d from './d.jsx';",
      errors: [
        { messageId: 'noJsImportExtension' },
        { messageId: 'noJsImportExtension' },
        { messageId: 'noJsImportExtension' },
        { messageId: 'noJsImportExtension' },
      ],
    },
    {
      name: '文字列リテラルとテンプレートリテラルの動的 import の .js はエラーになる',
      filename,
      code: "const a = import('./a.js'); const b = import(`../b.jsx`);",
      errors: [{ messageId: 'noJsImportExtension' }, { messageId: 'noJsImportExtension' }],
    },
    {
      name: 'import 型と typeof import の .js / .jsx はエラーになる',
      filename,
      code: "type A = import('./a.js').A; type Mod = typeof import('../b.jsx'); type Api = import('@/lib/api.js').Api;",
      errors: [
        { messageId: 'noJsImportExtension', data: { specifier: './a.js', suggestion: './a.ts' } },
        {
          messageId: 'noJsImportExtension',
          data: { specifier: '../b.jsx', suggestion: '../b.tsx' },
        },
        {
          messageId: 'noJsImportExtensionAlias',
          data: { specifier: '@/lib/api.js', suggestion: '@/lib/api' },
        },
      ],
    },
    {
      name: 'import = require と import type = require の .js / .jsx はエラーになる',
      filename: '/repo/packages/cli/src/main.cts',
      code: "import a = require('./a.js'); import type b = require('../b.jsx');",
      errors: [
        { messageId: 'noJsImportExtension', data: { specifier: './a.js', suggestion: './a.ts' } },
        {
          messageId: 'noJsImportExtension',
          data: { specifier: '../b.jsx', suggestion: '../b.tsx' },
        },
      ],
    },
    {
      name: 'tsx / mts / cts ファイルでもエラーになる',
      filename: '/repo/packages/cli/src/main.mts',
      code: "import { a } from './a.js';",
      errors: [{ messageId: 'noJsImportExtension' }],
    },
    {
      name: 'cts ファイルでもエラーになる',
      filename: '/repo/packages/cli/src/main.cts',
      code: "export * from './a.js';",
      errors: [{ messageId: 'noJsImportExtension' }],
    },
    {
      name: '.d.ts を含む型定義ファイルでもエラーになる',
      filename: '/repo/packages/runtime/src/env.d.ts',
      code: "export type { Env } from './env.js';",
      errors: [{ messageId: 'noJsImportExtension' }],
    },
    {
      name: 'テストファイルでもエラーになる',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: "import { a } from './invoice.js';",
      errors: [{ messageId: 'noJsImportExtension' }],
    },
  ],
});
