import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noStatefulRegexpTestRule } from './no-stateful-regexp-test.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/runtime/src/invoice.ts';

const STATEFUL = [{ messageId: 'statefulRegexp' }] as const;

ruleTester.run('no-stateful-regexp-test', noStatefulRegexpTestRule, {
  valid: [
    ...newBypassSnippets({
      target: 'pattern.test',
      args: 'text',
      prelude: 'const pattern = /^INV-/imsu;',
      use: (call) => `export const matched = ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
    }),
    {
      name: 'String のメソッドへ渡す使い方',
      filename,
      code: "const pattern = /a/g; export const read = (text) => [text.match(pattern), [...text.matchAll(pattern)], text.replace(pattern, ''), text.replaceAll(pattern, ''), text.split(pattern), text.search(/a/y)];",
    },
    {
      name: '引数で受け取った正規表現',
      filename,
      code: 'export const isMatched = ({ pattern, text }: Input) => pattern.test(text); export const read = (pattern: RegExp) => pattern.exec(value);',
    },
    {
      name: 'フラグが静的に読めない RegExp',
      filename,
      code: "export const read = (flags) => [new RegExp('a', flags).test(text), RegExp('a', options.flags).exec(text), new RegExp(...args).test(text), RegExp.apply(undefined, args).test(text)];",
    },
    {
      name: 'g も y も含まないフラグとフラグなし',
      filename,
      code: "export const matched = [new RegExp('a').test(text), new RegExp('g').test(text), RegExp('a', 'im').exec(text), new RegExp(/a/).test(text)];",
    },
    {
      name: 'RegExp の第 2 引数で g を外す',
      filename,
      code: "const base = /a/g; export const matched = new RegExp(base, 'i').test(text);",
    },
    {
      name: 'RegExp 以外の test と exec、g 付きの正規表現のほかのメンバー',
      filename,
      code: "schema.test(text); child.exec('ls'); 'g'.test(text); const pattern = /a/g; export const parts = [pattern.source, pattern.flags, pattern.toString()];",
    },
    {
      name: 'ローカルに定義した同名の RegExp',
      filename,
      code: "import { RegExp } from './safe-regexp.ts'; export const matched = new RegExp('a', 'g').test(text);",
    },
    ...[
      "const base = /a/g; const undefined = 'i'; export const matched = new RegExp(base, undefined).test(text);",
      "const base = /a/g; export const matched = new RegExp(base, '').test(text);",
      'const base = /a/g; export const matched = new RegExp(base, typeof flags).test(text);',
      'const base = /a/g; export const matched = new RegExp(base, options.undefined).test(text);',
      'const base = /a/g; export const matched = new RegExp(base, [void 0]).test(text);',
      'const base = /a/i; export const matched = new RegExp(base, undefined).test(text);',
      'const base = /a/i; export const matched = new RegExp(base.source, base.flags).test(text);',
      "const base = /a/g; export const matched = new RegExp(base.source, base.flags.replace('g', '')).test(text);",
      'const base = /a/g; export const matched = new RegExp(base.source, base.source).test(text);',
      'const base = /a/g; const other = /b/i; export const matched = new RegExp(base, other.flags).test(text);',
      'const base = /a/g; export const matched = new RegExp(base.source, base.flags.length).test(text);',
      "export const matched = new RegExp('a', options.flags).test(text);",
      "const base = /a/g; export const matched = new RegExp('a', base.source.flags).test(text);",
    ].map((code) => ({ name: code, filename, code })),
    {
      name: 'flags と undefined を通して互いを参照し合う再代入でも停止する',
      filename,
      code: `let a = /a/i; let b = /b/i; ${'a = new RegExp(b, b.flags); b = new RegExp(a, cond ? a.flags : undefined); '.repeat(12)} export const matched = a.test(text);`,
    },
    {
      name: '自分を参照する変数でも停止する',
      filename,
      code: 'let pattern = new RegExp(pattern); export const matched = pattern.test(text);',
    },
  ],
  invalid: [
    ...['g', 'y', 'gy', 'gi', 'dgimsuy'].map((flags) => ({
      name: `フラグ ${flags}`,
      filename,
      code: `const pattern = /^INV-/${flags}; export const isInvoice = (text) => pattern.test(text);`,
      errors: STATEFUL,
    })),
    ...newBypassCases({
      target: 'pattern.test',
      args: 'text',
      prelude: 'const pattern = /^INV-/g;',
      use: (call) => `export const matched = ${call};`,
      filename,
      covers: [
        'wrapper',
        'branch',
        'await',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
      except: ['cyclicCall'],
      errors: STATEFUL,
    }),
    ...newBypassCases({
      target: '/^INV-/g',
      use: (x) => `export const matched = ${x}.exec(text);`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: STATEFUL,
    }),
    ...newBypassCases({
      target: 'globalThis.RegExp',
      args: "'^INV-', 'g'",
      use: (call) => `const pattern = ${call}; export const matched = pattern.test(text);`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: STATEFUL,
    }),
    ...newBypassCases({
      target: "'gi'",
      use: (x) => `export const matched = new RegExp('^INV-', ${x}).test(text);`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: STATEFUL,
    }),
    ...newBypassCases({
      target: 'undefined',
      prelude: 'const base = /^INV-/g;',
      use: (x) => `export const matched = new RegExp(base, ${x}).test(text);`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: STATEFUL,
    }),
    ...newBypassCases({
      target: 'base.flags',
      prelude: 'const base = /^INV-/g;',
      use: (x) => `export const matched = new RegExp(base.source, ${x}).test(text);`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      errors: STATEFUL,
    }),
    ...[
      'const base = /a/g; export const matched = RegExp(base, undefined).test(text);',
      'const base = /a/g; export const matched = new RegExp(base, void 0).test(text);',
      "const base = /a/g; export const matched = new RegExp(base, ignoreCase ? 'i' : undefined).test(text);",
      "const base = /a/g; export const matched = new RegExp(base, ignoreCase ? 'i' : void 0).test(text);",
      'const base = /a/g; export const matched = RegExp.call(null, base, undefined).test(text);',
      'const base = /a/g; export const matched = new RegExp(new RegExp(base, undefined), undefined).test(text);',
      'const base = /a/g; const cloned = new RegExp(base.source, base.flags); export const matched = cloned.test(text);',
      "const { flags } = /a/g; export const matched = new RegExp('^INV-', flags).test(text);",
      "export const matched = new RegExp('a', new RegExp('b', 'y').flags).exec(text);",
      "const rules = { id: /a/y }; export const matched = new RegExp('a', rules.id.flags).exec(text);",
      "const base = /a/g; export const matched = new RegExp('a', new RegExp(base, undefined).flags).test(text);",
      "const base = /a/g; export const matched = new RegExp('b', ignoreCase ? 'i' : base.flags).test(text);",
    ].map((code) => ({ name: code, filename, code, errors: STATEFUL })),
    ...[
      "export const matched = new RegExp('a', 'g').test(text);",
      "export const matched = new RegExp('a', `y`).exec(text);",
      "export const matched = new RegExp(...source, 'g').test(text);",
      'const base = /a/g; export const matched = new RegExp(base).test(text);',
      'const base = /a/g; export const matched = RegExp(new RegExp(base)).test(text);',
      'const PATTERNS = { id: /a/g } as const; export const matched = PATTERNS.id.test(text);',
      'export const isMatched = (text, pattern = /a/g) => pattern.test(text);',
      'const pattern = /a/g; export const matched = lines.filter(pattern.test.bind(pattern));',
      'const pattern = /a/g; while (pattern.exec(text) !== null) { count(); }',
      'const pattern = /a/g; export const matched = RegExp.prototype.test.call(pattern, text);',
    ].map((code) => ({ name: code, filename, code, errors: STATEFUL })),
    {
      name: 'テストファイルも対象',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: 'const pattern = /a/g; expect(pattern.test(text)).toBe(true);',
      errors: STATEFUL,
    },
    {
      name: 'test の結果をさらに呼ぶ形は、test を呼ぶたびに報告する',
      filename,
      code: 'const pattern = /a/g; let alias = pattern.test; alias = alias(text); export const matched = alias(text);',
      errors: [...STATEFUL, ...STATEFUL],
    },
  ],
});
