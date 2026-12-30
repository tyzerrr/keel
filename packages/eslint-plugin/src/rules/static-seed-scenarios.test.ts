import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticSeedScenariosRule } from './static-seed-scenarios.ts';

const ruleTester = newRuleTester();

const QA_FILE = '/repo/apps/api/src/__qa/seed.ts';
const NESTED_QA_FILE = '/repo/apps/web/src/__qa/scenarios/index.ts';
const APP_FILE = '/repo/apps/api/src/usecase/seed.ts';

ruleTester.run('static-seed-scenarios', staticSeedScenariosRule, {
  valid: [
    ...newBypassSnippets({
      target: 'defineSeedScenarios',
      args: 'handlers',
      prelude: "import { defineSeedScenarios } from './local-seed.ts';",
      use: (call) => `export const registry = ${call};`,
      filename: QA_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: 'as const を付けたオブジェクトリテラルや satisfies で包んだ直接呼び出しは許可される',
      filename: QA_FILE,
      code: [
        "import { defineSeedScenarios } from '@keel/runtime';",
        'export const registryA = defineSeedScenarios({ default: seedDefault, empty: seedEmpty } as const);',
        'export const registryB = (defineSeedScenarios satisfies unknown)({ default: seedDefault, empty: seedEmpty });',
      ].join('\n'),
    },
    {
      name: '__qa 配下で default と empty を静的キーで定義した呼び出しは許可される',
      filename: QA_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ default: seedDefault, empty: seedEmpty });",
    },
    {
      name: 'default / empty に加えて追加のシナリオを定義するのは許可される',
      filename: NESTED_QA_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ default: seedDefault, empty: seedEmpty, 'large-list': seedLarge, overdue() { return seedOverdue(); } });",
    },
    {
      name: '文字列リテラルキーの default / empty と satisfies は許可される',
      filename: QA_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ 'default': seedDefault, \"empty\": seedEmpty } satisfies Handlers);",
    },
    {
      name: '別名 import した defineSeedScenarios の直接呼び出しは許可される',
      filename: QA_FILE,
      code: "import { defineSeedScenarios as define } from '@keel/runtime'; export const registry = define({ default: a, empty: b });",
    },
    {
      name: '名前空間 import 経由の直接呼び出しは許可される',
      filename: QA_FILE,
      code: "import * as runtime from '@keel/runtime'; export const registry = runtime.defineSeedScenarios({ default: a, empty: b }); export const other = runtime['defineSeedScenarios']({ default: a, empty: b });",
    },
    {
      name: '@keel/runtime 以外から import した defineSeedScenarios は対象外',
      filename: QA_FILE,
      code: "import { defineSeedScenarios } from './local-seed.ts'; const register = defineSeedScenarios; export const registry = register(handlers);",
    },
    {
      name: '__qa 以外では default / empty を省略してもよい',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ demo: seedDemo });",
    },
    {
      name: '無関係なローカル識別子やオブジェクトは対象外',
      filename: QA_FILE,
      code: "import { parseAllowedKeelEnv } from '@keel/runtime'; const scenarios = { a: 1 }; const register = parseAllowedKeelEnv; export const value = register(scenarios, ['qa']);",
    },
    {
      name: '__qa 以外ではレジストリ形状のオブジェクトリテラルも対象外',
      filename: APP_FILE,
      code: 'export const registry = { scenarios, names, resolve, run };',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/api/src/__qa/seed.test.ts',
      code: "import { defineSeedScenarios } from '@keel/runtime'; const register = defineSeedScenarios; export const registry = { scenarios, names, resolve, run };",
    },
    {
      name: '名前空間から defineSeedScenarios 以外を分割代入するのは許可される',
      filename: QA_FILE,
      code: "import * as runtime from '@keel/runtime'; const { qaId } = runtime; export const id = qaId('tenant-a', 'invoice', 1);",
    },
    {
      name: '型位置の typeof defineSeedScenarios は許可される',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export type Define = typeof defineSeedScenarios;",
    },
    {
      name: '@keel/runtime から defineSeedScenarios 以外を再 export するのは許可される',
      filename: QA_FILE,
      code: "export { qaId } from '@keel/runtime';",
    },
    {
      name: '@keel/runtime からの型の再 export は許可される',
      filename: QA_FILE,
      code: "export type { SeedScenarioRegistry } from '@keel/runtime';",
    },
    {
      name: '型位置の typeof runtime は許可される',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; export const size = (ns: typeof runtime) => 0;",
    },
    {
      name: '型位置の typeof runtime.defineSeedScenarios や名前空間経由の型参照は許可される',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; export type F = typeof runtime.defineSeedScenarios; export type R = runtime.SeedScenarioRegistry;",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'defineSeedScenarios',
      args: '{ default: a, empty: b }',
      prelude: "import { defineSeedScenarios } from '@keel/runtime';",
      use: (call) => `export const registry = ${call};`,
      filename: QA_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['satisfiesExpression', 'nullishSelf'],
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    }),
    ...newBypassCases({
      target: 'runtime.defineSeedScenarios',
      args: '{ default: a, empty: b }',
      prelude: "import * as runtime from '@keel/runtime';",
      use: (call) => `export const registry = ${call};`,
      filename: QA_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['satisfiesExpression', 'nullishSelf', 'bracketKey', 'templateKey'],
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    }),
    ...newBypassCases({
      target: '{ default: a, empty: b }',
      prelude: "import { defineSeedScenarios } from '@keel/runtime';",
      use: (expression) => `export const registry = defineSeedScenarios(${expression});`,
      filename: QA_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      except: ['satisfiesExpression'],
      errors: [{ messageId: 'nonObjectScenarios' }],
    }),
    {
      name: 'nullishSelf のような二重参照もそれぞれエラーになる',
      filename: QA_FILE,
      code: [
        "import { defineSeedScenarios } from '@keel/runtime';",
        "import * as runtime from '@keel/runtime';",
        'export const a = (defineSeedScenarios ?? defineSeedScenarios)({ default: x, empty: y });',
        'export const b = (runtime.defineSeedScenarios ?? runtime.defineSeedScenarios)({ default: x, empty: y });',
      ].join('\n'),
      errors: [
        { messageId: 'noAliasSeedScenarios' },
        { messageId: 'noAliasSeedScenarios' },
        { messageId: 'noAliasSeedScenarios' },
        { messageId: 'noAliasSeedScenarios' },
      ],
    },
    {
      name: '.test.js は免除されずエラーになる',
      filename: '/repo/apps/api/src/__qa/seed.test.js',
      code: "import { defineSeedScenarios } from '@keel/runtime'; const register = defineSeedScenarios; export const registry = register(handlers);",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: 'defineSeedScenarios を変数に代入するとエラーになる',
      filename: QA_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; const register = defineSeedScenarios; export const registry = register(handlers);",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '別名 import した defineSeedScenarios を変数に代入するとエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios as define } from '@keel/runtime'; export const register = define;",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間からの分割代入で defineSeedScenarios を取り出すとエラーになる',
      filename: QA_FILE,
      code: "import * as runtime from '@keel/runtime'; const { defineSeedScenarios: d } = runtime; export const registry = d({ default: a, empty: b });",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間の別名から分割代入で取り出してもエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; const rt = runtime; const { defineSeedScenarios } = rt;",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間のブラケット記法で取り出して代入するとエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; const register = runtime['defineSeedScenarios'];",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間への動的キーアクセスはエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; const key = 'defineSeedScenarios'; export const registry = runtime[key]({ demo });",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間からのレスト分割代入はエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; const { ...rest } = runtime;",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: 'defineSeedScenarios を引数として渡すとエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = wrap(defineSeedScenarios);",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: 'defineSeedScenarios の再 export はエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export { defineSeedScenarios };",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '@keel/runtime から defineSeedScenarios を直接再 export するとエラーになる',
      filename: '/repo/apps/api/src/__qa/seed-helpers.ts',
      code: "export { defineSeedScenarios } from '@keel/runtime';",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '@keel/runtime から defineSeedScenarios を別名で再 export するとエラーになる',
      filename: '/repo/apps/api/src/__qa/seed-helpers.ts',
      code: "export { qaId, defineSeedScenarios as define } from '@keel/runtime';",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間オブジェクトを関数の引数に渡すとエラーになる',
      filename: QA_FILE,
      code: "import * as runtime from '@keel/runtime'; const pick = (ns: typeof runtime) => ns.defineSeedScenarios; export const registry = pick(runtime)({ demo: seedDemo });",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間オブジェクトをスプレッドで持ち出すとエラーになる',
      filename: QA_FILE,
      code: "import * as runtime from '@keel/runtime'; const rt = { ...runtime }; export const registry = rt.defineSeedScenarios({ demo: seedDemo });",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間オブジェクトを再代入や let 変数で持ち出すとエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; let rt; rt = runtime; let other = runtime;",
      errors: [{ messageId: 'noAliasSeedScenarios' }, { messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '名前空間の const 別名を関数の引数に渡してもエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; const rt = runtime; export const registry = wrap(rt);",
      errors: [{ messageId: 'noAliasSeedScenarios' }],
    },
    {
      name: '第 1 引数に変数を渡すとエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios(handlers);",
      errors: [{ messageId: 'nonObjectScenarios' }],
    },
    {
      name: '引数なしの呼び出しはエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios();",
      errors: [{ messageId: 'nonObjectScenarios' }],
    },
    {
      name: 'シナリオ定義でスプレッド構文を使うとエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ ...base, demo });",
      errors: [{ messageId: 'noSpreadScenario' }],
    },
    {
      name: 'シナリオ名に算出キーを使うとエラーになる',
      filename: APP_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ [name]: handler, ['demo']: demo });",
      errors: [{ messageId: 'noComputedScenarioKey' }, { messageId: 'noComputedScenarioKey' }],
    },
    {
      name: 'satisfies の内側でスプレッドを使ってもエラーになる',
      filename: APP_FILE,
      code: "import * as runtime from '@keel/runtime'; export const registry = runtime.defineSeedScenarios({ ...base } satisfies Handlers);",
      errors: [{ messageId: 'noSpreadScenario' }],
    },
    {
      name: '__qa 配下で empty が無いとエラーになる',
      filename: QA_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ default: seedDefault });",
      errors: [{ messageId: 'missingRequiredScenario', data: { name: 'empty' } }],
    },
    {
      name: '__qa 配下で default と empty の両方が無いとエラーになる',
      filename: NESTED_QA_FILE,
      code: "import { defineSeedScenarios as define } from '@keel/runtime'; export const registry = define({ demo });",
      errors: [
        { messageId: 'missingRequiredScenario', data: { name: 'default' } },
        { messageId: 'missingRequiredScenario', data: { name: 'empty' } },
      ],
    },
    {
      name: '__qa 配下で算出キーの default は必須シナリオとして数えない',
      filename: QA_FILE,
      code: "import { defineSeedScenarios } from '@keel/runtime'; export const registry = defineSeedScenarios({ ['default']: a, empty: b });",
      errors: [
        { messageId: 'missingRequiredScenario', data: { name: 'default' } },
        { messageId: 'noComputedScenarioKey' },
      ],
    },
    {
      name: '__qa 配下でレジストリを手書きするとエラーになる',
      filename: QA_FILE,
      code: "export const registry = { scenarios: handlers, names: ['default', 'empty'], resolve: (name) => handlers[name], run() { return 1; } };",
      errors: [{ messageId: 'noHandcraftedRegistry' }],
    },
    {
      name: '__qa 配下で文字列キーのレジストリを手書きしてもエラーになる',
      filename: NESTED_QA_FILE,
      code: "export const registry = { 'scenarios': s, 'names': n, 'resolve': r, 'run': x };",
      errors: [{ messageId: 'noHandcraftedRegistry' }],
    },
  ],
});

describe('static-seed-scenarios のエラーメッセージ', () => {
  it.each([['missingRequiredScenario'], ['noHandcraftedRegistry']])(
    '%s は defineSeedScenarios での定義を案内する',
    (messageId) => {
      const messages: Readonly<Record<string, string>> = staticSeedScenariosRule.meta.messages;
      expect(messages[messageId]).toContain('defineSeedScenarios');
    },
  );
});
