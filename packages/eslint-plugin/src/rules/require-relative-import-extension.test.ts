import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireRelativeImportExtensionRule } from './require-relative-import-extension.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/ui/src/invoice.ts';

const EXTENSIONS = '.ts .tsx .mts .cts .json .css .scss .svg .png .jpg .jpeg .webp .wasm';

const newErrors = (...specifiers: readonly string[]) =>
  specifiers.map((specifier) => ({
    messageId: 'missingExtension' as const,
    data: { specifier, extensions: EXTENSIONS },
  }));

ruleTester.run('require-relative-import-extension', requireRelativeImportExtensionRule, {
  valid: [
    ...newBypassSnippets({
      target: "'./invoice.ts'",
      use: (x) => `import(${x});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
    }),
    ...EXTENSIONS.split(' ').map((extension) => ({
      name: `${extension} で終わる相対 import は許可される`,
      filename,
      code: `import held from './held${extension}'; export * from '../held${extension}';`,
    })),
    {
      name: '.type や .gen を含むファイル名でも、実ファイルの拡張子まで書けば許可される',
      filename,
      code: "import type { TestId } from './test-id.type.ts'; import { routeTree } from './routeTree.gen.ts';",
    },
    {
      name: '拡張子のあとにクエリが付いた import は許可される',
      filename,
      code: "import raw from './query.json?raw'; import url from '../logo.svg?url&inline'; import worker from './worker.ts?worker';",
    },
    {
      name: 'パッケージ・エイリアス・node: の import は対象外',
      filename,
      code: "import { z } from 'zod'; import { http } from '@keel/runtime/http'; import { api } from '@/lib/api'; import { join } from 'node:path'; import hidden from '.hidden'; import hiddenRaw from '.hidden?raw'; type A = import('zod').ZodType;",
    },
    {
      name: '.mjs の実ファイルと、別ルールが報告する .js は対象外',
      filename,
      code: "import { groups } from './eslint-base.mjs'; import old from './old.cjs'; import { a } from './a.js'; import { B } from './B.jsx';",
    },
    {
      name: '静的に決まらない動的 import と、source のない export は対象外',
      filename,
      code: 'export const load = (name: string) => import(`./locales/${name}`); const held = 1; export { held };',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: "'./invoice'",
      use: (x) => `import(${x});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
      errors: newErrors('./invoice'),
    }),
    {
      name: '拡張子のない相対 import・再 export・動的 import・import 型はエラーになる',
      filename,
      code: "import { a } from './a'; import '../b'; export { c } from './c'; export * from '../../d'; const e = import('./e'); const f = import(`./f`); type G = import('./g').G; import h = require('./h');",
      errors: newErrors('./a', '../b', './c', '../../d', './e', './f', './g', './h'),
    },
    {
      name: '型だけの import と再 export もエラーになる',
      filename,
      code: "import type { A } from './a'; import { type B } from './b'; export type { C } from './c'; type D = typeof import('./d');",
      errors: newErrors('./a', './b', './c', './d'),
    },
    {
      name: '.type や .gen など、拡張子に見えるだけの名前はエラーになる',
      filename,
      code: "import type { TestId } from './test-id.type'; import { routeTree } from './routeTree.gen'; import data from './v1.2'; import { d } from './env.d';",
      errors: newErrors('./test-id.type', './routeTree.gen', './v1.2', './env.d'),
    },
    {
      name: 'ディレクトリを指す import はエラーになる',
      filename,
      code: "import { a } from '.'; import { b } from '..'; import { c } from './'; import { d } from './features/'; import { e } from './next.ts/entry';",
      errors: newErrors('.', '..', './', './features/', './next.ts/entry'),
    },
    {
      name: 'クエリの中の拡張子では許可されない',
      filename,
      code: "import raw from './query?file=a.ts'; import url from './logo?url';",
      errors: newErrors('./query?file=a.ts', './logo?url'),
    },
    {
      name: 'ディレクトリを指す . と .. にクエリやフラグメントが付いた import もエラーになる',
      filename,
      code: "import raw from '.?raw'; import url from '..?url'; import hash from '.#frag';",
      errors: newErrors('.?raw', '..?url', '.#frag'),
    },
    {
      name: 'JavaScript と TSX のファイルでもエラーになる',
      filename: '/repo/apps/web/src/main.tsx',
      code: "import { routeTree } from './routeTree.gen';",
      errors: newErrors('./routeTree.gen'),
    },
    {
      name: '設定ファイルでもエラーになる',
      filename: '/repo/eslint.config.js',
      code: "import { groups } from './groups';",
      errors: newErrors('./groups'),
    },
  ],
});

describe('require-relative-import-extension のエラーメッセージ', () => {
  it('拡張子まで書いた例と、ディレクトリの場合の例を案内する', () => {
    const message = requireRelativeImportExtensionRule.meta.messages.missingExtension;
    expect(message).toContain("'./invoice.type.ts'");
    expect(message).toContain("'./invoice/index.ts'");
  });
});
