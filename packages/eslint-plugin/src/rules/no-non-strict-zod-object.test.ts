import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noNonStrictZodObjectRule } from './no-non-strict-zod-object.ts';

const ruleTester = newRuleTester();

const apiTypeFile = '/repo/apps/api/src/domain/invoice.type.ts';
const webTypeFile = '/repo/apps/web/src/features/invoice/form.type.tsx';
const sharedTypeFile = '/repo/packages/shared/src/schemas/user.type.ts';

ruleTester.run('no-non-strict-zod-object', noNonStrictZodObjectRule, {
  valid: [
    ...newBypassSnippets({
      target: 'z.object',
      args: '{ id: z.string() }',
      prelude: "import { z } from 'zod';",
      use: (call) => `export const A = ${call}.strict();`,
      filename: apiTypeFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['cyclicCall'],
    }),
    ...newBypassSnippets({
      target: 'local.object',
      args: '{ id: 1 }',
      prelude: "import * as local from './local-schema.ts';",
      use: (call) => `export const A = ${call};`,
      filename: apiTypeFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    {
      name: '呼び出していない z.object の bind だけでは報告しない',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const newSchema = z.object.bind(z);",
    },
    {
      name: 'satisfies で包んだスキーマに .strict() が付いていれば許可される',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = (z.object({ id: z.string() }) satisfies Schema).strict(); export const B = z.object({ id: z.string() }).strict() satisfies Schema;",
    },
    {
      name: 'apps/api/src/__qa 配下の入れ子のディレクトリも対象外',
      filename: 'C:\\repo\\apps\\api\\src\\__qa\\seeds\\seed.type.ts',
      code: "import { z } from 'zod'; export const SeedSchema = z.object({ id: z.string() });",
    },
    {
      name: '*.test.type.tsx も対象外',
      filename: '/repo/apps/web/src/features/invoice/form.test.type.tsx',
      code: "import { z } from 'zod'; export const TestSchema = z.object({ id: z.string() });",
    },
    {
      name: 'zod の z.object(...).strict() は許可される',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const InvoiceSchema = z.object({ id: z.string() }).strict();",
    },
    {
      name: '@hono/zod-openapi の z.object(...).strict() は許可される',
      filename: apiTypeFile,
      code: "import { z } from '@hono/zod-openapi'; export const InvoiceSchema = z.object({ id: z.string() }).strict().openapi('Invoice');",
    },
    {
      name: '.strict().readonly() や .readonly().strict() のチェーンは許可される',
      filename: sharedTypeFile,
      code: "import { z } from 'zod'; export const A = z.object({ id: z.string() }).strict().readonly(); export const B = z.object({ id: z.string() }).readonly().strict();",
    },
    {
      name: 'ブラケット記法の ["strict"]() やテンプレートリテラル記法も許可される',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = z.object({ id: z.string() })['strict'](); export const B = z.object({ id: z.string() })[`strict`]().readonly();",
    },
    {
      name: 'ネストした z.object もすべて .strict() であれば許可される',
      filename: webTypeFile,
      code: "import { z } from 'zod'; export const Outer = z.object({ inner: z.object({ x: z.string() }).strict() }).strict();",
    },
    {
      name: 'apps/api/src/__qa/** 配下は対象外',
      filename: '/repo/apps/api/src/__qa/seed.type.ts',
      code: "import { z } from 'zod'; export const SeedSchema = z.object({ id: z.string() });",
    },
    {
      name: 'packages/runtime/** 配下は対象外',
      filename: '/repo/packages/runtime/src/http-error.type.ts',
      code: "import { z } from 'zod'; export const ErrorSchema = z.object({ message: z.string() });",
    },
    {
      name: 'packages/cli/** 配下は対象外',
      filename: '/repo/packages/cli/src/config.type.ts',
      code: "import { z } from 'zod'; export const ConfigSchema = z.object({ cwd: z.string() });",
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/api/src/domain/invoice.type.test.ts',
      code: "import { z } from 'zod'; export const TestSchema = z.object({ id: z.string() });",
    },
    {
      name: 'spec ファイルや *.test.type.ts も対象外',
      filename: '/repo/packages/shared/src/schemas/user.spec.type.ts',
      code: "import { z } from 'zod'; export const SpecSchema = z.object({ id: z.string() });",
    },
    {
      name: '*.type.* 以外の実装ファイルは対象外',
      filename: '/repo/apps/api/src/domain/invoice.ts',
      code: "import { z } from 'zod'; export const Schema = z.object({ id: z.string() });",
    },
    {
      name: 'zod 以外のローカル object() や別ライブラリの z.object() は対象外',
      filename: apiTypeFile,
      code: "import { z as localZ } from './local-schema.ts'; const object = (v: unknown) => v; export const A = object({ id: 1 }); export const B = localZ.object({ id: 1 });",
    },
    {
      name: '未 import の z.object() は対象外',
      filename: apiTypeFile,
      code: 'export const A = z.object({ id: 1 });',
    },
    {
      name: 'call / apply / bind 経由でも .strict() が付いていれば許可される',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; const bound = z.object.bind(z); export const A = z.object.call(z, { id: z.string() }).strict(); export const B = z.object.apply(z, [{ id: z.string() }]).strict(); export const C = bound({ id: z.string() }).strict();",
    },
    {
      name: '分岐を挟んでも、.strict() を打ち消さないメソッドの呼び出しは許可される',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; const DESCRIBE = 'describe'; export const A = (cond ? z.object({ id: z.string() }).strict() : other).readonly(); export const B = (z.object({ id: z.string() }).strict() ?? other)[DESCRIBE]('invoice'); export const C = (z.object({ id: z.string() }).strict().readonly satisfies () => unknown)();",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'z.object',
      args: '{ id: z.string() }',
      prelude: "import { z } from 'zod';",
      use: (call) => `export const A = ${call};`,
      filename: apiTypeFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'requireStrictZodObject' }],
    }),
    ...newBypassCases({
      target: 'ns.z',
      prelude: "import * as ns from '@hono/zod-openapi';",
      use: (x) => `export const A = ${x}.object({ id: 1 });`,
      filename: apiTypeFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'requireStrictZodObject' }],
    }),
    ...newBypassCases({
      target: 'z.looseObject',
      args: '{ id: z.string() }',
      prelude: "import { z } from 'zod/v4';",
      use: (call) => `export const A = ${call}.strict();`,
      filename: apiTypeFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'requireStrictZodObject' }],
    }),
    {
      name: 'let に入れた z.object を自身の戻り値で再代入しても停止し、両方の呼び出しがエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; let factory = z.object; factory = factory(input); export const A = factory({ id: z.string() });",
      errors: [{ messageId: 'requireStrictZodObject' }, { messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'call / apply を入れ子にしたり変数へ退避したりしてもエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; const { call } = z.object; const forward = z.object.call.bind(z.object); export const A = z.object.call.call(z.object, z, {}); export const B = call(z, {}); export const C = forward(z, {});",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: 'z と default を重ねてたどった object もエラーになる',
      filename: apiTypeFile,
      code: "import * as ns from 'zod'; export const A = ns.default.z.object({ id: 1 }); export const B = ns.z.z.object({ id: 1 });",
      errors: [{ messageId: 'requireStrictZodObject' }, { messageId: 'requireStrictZodObject' }],
    },
    {
      name: '型アサーションで包んだ後の .strict() は認めず、包んだ後の .passthrough() による打ち消しは検出する',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = (z.object({ id: z.string() }) as unknown as Schema).strict(); export const B = (z.object({ id: z.string() }).strict() as Schema).passthrough();",
      errors: [{ messageId: 'requireStrictZodObject' }, { messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'apps/api/src 直下以外の __qa ディレクトリは除外されない',
      filename: '/repo/apps/web/src/__qa/seed.type.ts',
      code: "import { z } from 'zod'; export const SeedSchema = z.object({ id: z.string() });",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'zod の z.object(...) に .strict() がないとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const InvoiceSchema = z.object({ id: z.string() });",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: '@hono/zod-openapi の z.object(...) に .strict() がないとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from '@hono/zod-openapi'; export const InvoiceSchema = z.object({ id: z.string() }).openapi('Invoice');",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'apps/web の .type.tsx と packages/shared の .type.ts と .type.mts / .type.cts でもエラーになる',
      filename: webTypeFile,
      code: "import { z } from 'zod'; export const FormSchema = z.object({ name: z.string() }).readonly();",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'packages/shared/src/**/*.type.ts でもエラーになる',
      filename: sharedTypeFile,
      code: "import { z } from 'zod'; export const UserSchema = z.object({ id: z.string() });",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: '.type.mts と .type.cts も対象になる',
      filename: '/repo/apps/api/src/usecase/dto.type.mts',
      code: "import { z } from 'zod'; export const DtoSchema = z.object({ id: z.string() });",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: '別名 import・デフォルト import・名前空間 import でもエラーになる',
      filename: apiTypeFile,
      code: "import { z as zod } from 'zod'; import zDef from '@hono/zod-openapi'; import * as ns from 'zod'; export const A = zod.object({ a: zod.string() }); export const B = zDef.object({ b: zDef.string() }); export const C = ns.object({ c: ns.string() }); export const D = ns.z.object({ d: ns.z.string() });",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: 'ブラケット記法 z["object"](...) や分割代入・直接 import の object(...) でもエラーになる',
      filename: apiTypeFile,
      code: "import { z, object as zObj } from 'zod'; const { object, ['object']: bracketObj } = z; export const A = z['object']({ a: z.string() }); export const B = zObj({ b: z.string() }); export const C = object({ c: z.string() }); export const D = bracketObj({ d: z.string() });",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: 'ネストした内側の z.object(...) に .strict() が欠けているとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const Outer = z.object({ inner: z.object({ x: z.string() }) }).strict();",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: '.strict() の後に .passthrough() や .strip() で打ち消すとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = z.object({ id: z.string() }).strict().passthrough(); export const B = z.object({ id: z.string() }).strict().strip();",
      errors: [{ messageId: 'requireStrictZodObject' }, { messageId: 'requireStrictZodObject' }],
    },
    {
      name: '.strict プロパティを参照しただけで呼び出していない場合はエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = z.object({ id: z.string() }).strict;",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: '.strict() の後に .catchall(...) で打ち消すとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = z.object({ id: z.string() }).strict().catchall(z.unknown());",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'zod/v4 の looseObject は呼び出し方法にかかわらず無条件でエラーになる',
      filename: apiTypeFile,
      code: "import { z, looseObject } from 'zod/v4'; const { looseObject: destructuredLoose, ['looseObject']: bracketLoose } = z; export const A = z.looseObject({ id: z.string() }); export const B = looseObject({ id: z.string() }); export const C = z['looseObject']({ id: z.string() }); export const D = destructuredLoose({ id: z.string() }); export const E = bracketLoose({ id: z.string() }); export const F = z.looseObject({ id: z.string() }).strict();",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: 'z.object の call / apply / bind 経由で .strict() がないとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; const obj = z.object.bind(z); export const A = z.object.call(z, { id: z.string() }); export const B = z.object.apply(z, [{ id: z.string() }]); export const C = z.object.bind(z)({ id: z.string() }); export const D = obj({ id: z.string() });",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: 'z.looseObject の call / apply / bind 経由でもエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod/v4'; const loose = z.looseObject.bind(z); export const A = z.looseObject.call(z, { id: z.string() }); export const B = z.looseObject.apply(z, [{ id: z.string() }]); export const C = z.looseObject.bind(z)({ id: z.string() }); export const D = loose({ id: z.string() });",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: 'const の算出キーで呼び出した strip / passthrough / catchall による打ち消しもエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; const STRIP = 'strip'; const PASS = 'passthrough'; const METHODS = { rest: 'catchall' }; export const A = z.object({ id: z.string() }).strict()[STRIP](); export const B = z.object({ id: z.string() }).strict()[PASS](); export const C = z.object({ id: z.string() }).strict()[METHODS.rest](z.unknown());",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: '名前を特定できない算出キーのメソッドを .strict() の後に呼び出すとエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const newSchema = (key: Key) => z.object({ id: z.string() }).strict()[key]();",
      errors: [{ messageId: 'requireStrictZodObject' }],
    },
    {
      name: 'ラッパーで包んだメソッドによる打ち消しもエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = (z.object({ id: z.string() }).strict().strip satisfies () => unknown)(); export const B = (z.object({ id: z.string() }).strict().passthrough satisfies () => unknown)();",
      errors: [{ messageId: 'requireStrictZodObject' }, { messageId: 'requireStrictZodObject' }],
    },
    {
      name: '.strict() の結果を分岐に入れた後の打ち消しもエラーになる',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = (cond ? z.object({ id: z.string() }).strict() : other).strip(); export const B = (z.object({ id: z.string() }).strict() ?? other).passthrough(); export const C = (cond && z.object({ id: z.string() }).strict()).catchall(z.unknown());",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
    {
      name: '型検査を外すラッパーやオプショナルチェーンの後は、別のメソッドを挟んだ .strict() も認めない',
      filename: apiTypeFile,
      code: "import { z } from 'zod'; export const A = (z.object({ id: z.string() }) as unknown as Schema).readonly().strict(); export const B = (0, z.object({ id: z.string() })).readonly().strict(); export const C = z.object({ id: z.string() })?.readonly().strict(); export const D = z.object({ id: z.string() }).readonly?.().strict(); export const E = (z.object({ id: z.string() }).readonly as Method)().strict();",
      errors: [
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
        { messageId: 'requireStrictZodObject' },
      ],
    },
  ],
});

describe('no-non-strict-zod-object のエラーメッセージ', () => {
  it('.strict() の付与を案内する', () => {
    expect(noNonStrictZodObjectRule.meta.messages.requireStrictZodObject).toContain('.strict()');
  });
});
