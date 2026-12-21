import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noZodTrimAfterCheckRule } from './no-zod-trim-after-check.ts';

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

const filename = '/repo/apps/api/src/domain/invoice.ts';

ruleTester.run('no-zod-trim-after-check', noZodTrimAfterCheckRule, {
  valid: [
    {
      name: '検証より前に trim する z.string() チェーンは許可される',
      filename,
      code: "import { z } from 'zod'; export const Name = z.string().trim().min(1).max(100); export const Email = z.string().trim().email();",
    },
    {
      name: 'trim の後に transform や optional を続けるのは許可される',
      filename,
      code: "import { z } from 'zod'; export const Name = z.string().trim().toLowerCase().min(1).optional();",
    },
    {
      name: '検証を伴わない z.string() の trim / transform は許可される',
      filename,
      code: "import { z } from 'zod'; export const A = z.string().trim(); export const B = z.string().transform((s) => s.trim()).pipe(z.string().min(1)); export const C = z.string().optional().trim();",
    },
    {
      name: '中間変数でも trim を先に置けば許可される',
      filename,
      code: "import { z } from 'zod'; const Base = z.string().trim(); export const Name = Base.min(1);",
    },
    {
      name: '通常の String.prototype.trim は許可される',
      filename,
      code: "export const normalize = (raw: string) => raw.trim(); export const first = (xs: string[]) => xs[0]?.slice(0, 10).trim(); export const lit = ' a '.trim();",
    },
    {
      name: 'zod 以外から import した z の trim は対象外',
      filename,
      code: "import { z } from './my-schema.ts'; export const Name = z.string().min(1).trim();",
    },
    {
      name: 'import されていない z の trim は対象外',
      filename,
      code: 'export const Name = z.string().min(1).trim();',
    },
    {
      name: 'let で宣言した中間変数は追跡しない',
      filename,
      code: "import { z } from 'zod'; let base = z.string().min(1); base = z.string(); export const Name = base.trim();",
    },
    {
      name: 'z.number() などの文字列以外のチェーンは対象外',
      filename,
      code: "import { z } from 'zod'; export const N = z.number().min(1).transform((n) => n.toFixed()); export const S = z.array(z.string()).min(1);",
    },
    {
      name: 'trim 以外を行う transform は対象外',
      filename,
      code: "import { z } from 'zod'; export const A = z.string().min(1).transform((s) => s.toUpperCase()); export const B = z.string().min(1).transform((s, ctx) => other.trim()); export const C = z.string().min(1).transform(normalize);",
    },
    {
      name: 'parse / decode / encode 等の終端メソッドの戻り値に対する String.prototype.trim は許可される',
      filename,
      code: "import { z } from 'zod'; const Schema = z.string().min(1); const v = Schema.parse(raw); export const A = v.trim(); export const B = z.string().min(1).parse(raw).trim(); export const C = z.string().min(1).decode(raw).trim(); export const D = z.string().min(1).encode(raw).trim(); export const E = z.string().min(1).toString().trim();",
    },
    {
      name: 'z.coerce.string() で検証前に trim するチェーンや z.date() は許可される',
      filename,
      code: "import { z } from 'zod'; export const A = z.coerce.string().trim().min(1); export const B = z.date().transform((d) => d.trim());",
    },
  ],
  invalid: [
    {
      name: 'min の後の trim はエラーになる',
      filename,
      code: "import { z } from 'zod'; export const Name = z.string().min(1).trim();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'min' } }],
    },
    {
      name: '各種検証メソッドの後の trim はエラーになる',
      filename,
      code: "import { z } from 'zod'; export const A = z.string().email().trim(); export const B = z.string().regex(/a/).trim(); export const C = z.string().max(10).toLowerCase().trim(); export const D = z.string().datetime().trim();",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'email' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'regex' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'max' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'datetime' } },
      ],
    },
    {
      name: 'ブラケット記法の trim もエラーになる',
      filename,
      code: "import { z } from 'zod'; export const Name = z.string().nonempty()['trim']();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'nonempty' } }],
    },
    {
      name: '検証後に trim する transform はエラーになる',
      filename,
      code: "import { z } from 'zod'; export const A = z.string().min(1).transform((s) => s.trim()); export const B = z.string().uuid().transform(function (value) { return value.trim(); });",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'uuid' } },
      ],
    },
    {
      name: '別名 import の z もエラーになる',
      filename,
      code: "import { z as zz } from 'zod'; export const Name = zz.string().length(3).trim();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'length' } }],
    },
    {
      name: '名前空間 import やデフォルト import の zod もエラーになる',
      filename,
      code: "import * as zod from 'zod'; import zd from 'zod'; export const A = zod.string().url().trim(); export const B = zod.z.string().startsWith('a').trim(); export const C = zd.string().endsWith('b').trim();",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'url' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'startsWith' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'endsWith' } },
      ],
    },
    {
      name: '@hono/zod-openapi の z もエラーになる',
      filename,
      code: "import { z } from '@hono/zod-openapi'; export const Name = z.string().min(1).openapi({ example: 'a' }).trim();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'min' } }],
    },
    {
      name: 'const の中間変数をまたいだ trim もエラーになる',
      filename,
      code: "import { z } from 'zod'; const Checked = z.string().min(1); const Lower = Checked.toLowerCase(); export const Name = Lower.trim(); export const Other = (Checked satisfies unknown).trim();",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
      ],
    },
    {
      name: 'import した string ファクトリから始まるチェーンもエラーになる',
      filename,
      code: "import { string } from 'zod'; export const Name = string().includes('@').trim();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'includes' } }],
    },
    {
      name: 'zod v4 のトップレベル文字列フォーマットの後の trim もエラーになる',
      filename,
      code: "import { z } from 'zod'; export const A = z.email().trim(); export const B = z.uuid().transform((s) => s.trim());",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'email' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'uuid' } },
      ],
    },
    {
      name: 'オプショナルチェーンを含むチェーンもエラーになる',
      filename,
      code: "import { z } from 'zod'; export const Name = z.string().cuid2()?.trim();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'cuid2' } }],
    },
    {
      name: 'type と同名の const スキーマ宣言に対する trim もエラーになる',
      filename,
      code: "import { z } from 'zod'; export type UserName = z.infer<typeof UserName>; export const UserName = z.string().min(1); export const Trimmed = UserName.trim();",
      errors: [{ messageId: 'noTrimAfterCheck', data: { check: 'min' } }],
    },
    {
      name: 'refine / superRefine / check の後やコールバック内で連結された trim はエラーになる',
      filename,
      code: "import { z } from 'zod'; export const A = z.string().refine((s) => s.length > 0).transform((s) => s.trim()); export const B = z.string().superRefine(() => {}).trim(); export const C = z.string().check(z.minLength(1)).trim(); export const D = z.string().email().transform((s) => s.trim().toLowerCase()); export const E = z.string().min(1).transform((s) => s.toLowerCase().trim());",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'refine' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'superRefine' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'check' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'email' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
      ],
    },
    {
      name: 'z.coerce.string() や z.iso.*() の後の trim はエラーになる',
      filename,
      code: "import { z, coerce, iso } from 'zod/v4'; export const A = z.coerce.string().min(1).trim(); export const B = z.iso.datetime().trim(); export const C = z.iso.date().trim(); export const D = z.iso.time().trim(); export const E = z.iso.duration().trim(); export const F = coerce.string().min(1).trim(); export const G = iso.date().transform((s) => s.trim());",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'datetime' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'date' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'time' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'duration' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'date' } },
      ],
    },
    {
      name: 'zod/v4 の overwrite や lowercase / uppercase の後の trim はエラーになる',
      filename,
      code: "import { z } from 'zod/v4'; export const A = z.string().min(1).overwrite((s) => s.trim()); export const B = z.string().lowercase().trim(); export const C = z.string().uppercase().trim();",
      errors: [
        { messageId: 'noTrimAfterCheck', data: { check: 'min' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'lowercase' } },
        { messageId: 'noTrimAfterCheck', data: { check: 'uppercase' } },
      ],
    },
  ],
});
