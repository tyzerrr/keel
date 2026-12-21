import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
import { noUnescapedLikePatternRule } from './no-unescaped-like-pattern.ts';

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

const filename = '/repo/apps/api/src/adapter/infrastructure/invoice-repository.ts';

ruleTester.run('no-unescaped-like-pattern', noUnescapedLikePatternRule, {
  valid: [
    {
      name: '静的な文字列リテラルは許可される',
      filename,
      code: "import { like, ilike, notLike, notIlike } from 'drizzle-orm'; like(col, 'INV-%'); ilike(col, '%draft%'); notLike(col, 'TEST_%'); notIlike(col, 'tmp%');",
    },
    {
      name: '補間のないテンプレートリテラルは許可される',
      filename,
      code: "import { ilike } from 'drizzle-orm'; ilike(col, `INV-%`);",
    },
    {
      name: '@keel/runtime の escapeLikePattern を使ったテンプレートリテラルは許可される',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const search = (q: string) => ilike(col, `%${escapeLikePattern(q)}%`);",
    },
    {
      name: '@keel/runtime/table の escapeLikePattern を使ったテンプレートリテラルは許可される',
      filename,
      code: "import { like } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime/table'; const search = (q: string) => like(col, `${escapeLikePattern(q)}%`);",
    },
    {
      name: '複数の補間すべてが escapeLikePattern 呼び出しであれば許可される',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const search = (a: string, b: string) => ilike(col, `%${escapeLikePattern(a)}-${escapeLikePattern(b)}%`);",
    },
    {
      name: 'escapeLikePattern の別名 import と名前空間 import は許可される',
      filename,
      code: "import { like, ilike } from 'drizzle-orm'; import { escapeLikePattern as esc } from '@keel/runtime'; import * as rt from '@keel/runtime/table'; const search = (q: string) => [like(col, `%${esc(q)}%`), ilike(col, `%${rt.escapeLikePattern(q)}%`), ilike(col, `%${rt['escapeLikePattern'](q)}%`)];",
    },
    {
      name: '同一スコープの 1 ホップ const 変数が安全なパターンであれば許可される',
      filename,
      code: "import { ilike, like } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const search = (q: string) => { const pattern = `%${escapeLikePattern(q)}%`; const fixed = 'INV-%'; return [ilike(col, pattern), like(col, fixed)]; };",
    },
    {
      name: 'escapeLikePattern を直接第 2 引数に渡す場合は許可される',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const search = (q: string) => ilike(col, escapeLikePattern(q));",
    },
    {
      name: 'drizzle-orm 以外のローカル関数 like / ilike は対象外',
      filename,
      code: 'const like = (a: unknown, b: string) => [a, b]; function ilike(a: unknown, b: string) { return [a, b]; } const run = (q: string) => [like(col, `%${q}%`), ilike(col, q)];',
    },
    {
      name: '別モジュールから import した like / ilike は対象外',
      filename,
      code: "import { like, ilike } from './matcher.ts'; const run = (q: string) => [like(col, q), ilike(col, `%${q}%`)];",
    },
    {
      name: '未 import の like / ilike は対象外',
      filename,
      code: 'const run = (q: string) => [like(col, q), ilike(col, `%${q}%`)];',
    },
    {
      name: 'ローカル引数でシャドーイングされた like は対象外',
      filename,
      code: "import { like } from 'drizzle-orm'; const run = (like: (a: unknown, b: string) => unknown, q: string) => like(col, q);",
    },
    {
      name: 'drizzle-orm の eq など LIKE 以外の演算子は対象外',
      filename,
      code: "import { eq } from 'drizzle-orm'; const run = (q: string) => eq(col, q);",
    },
  ],
  invalid: [
    {
      name: '未エスケープのテンプレートリテラル補間はエラーになる',
      filename,
      code: "import { like, ilike, notLike, notIlike } from 'drizzle-orm'; const run = (q: string) => [like(col, `%${q}%`), ilike(col, `${q}%`), notLike(col, `%${q}`), notIlike(col, `%${q}%`)];",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'notLike' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'notIlike' } },
      ],
    },
    {
      name: '一部だけ未エスケープのテンプレートリテラルはエラーになる',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const run = (a: string, b: string) => ilike(col, `%${escapeLikePattern(a)}-${b}%`);",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    },
    {
      name: '文字列結合 (+) のパターンはエラーになる',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const run = (q: string) => [ilike(col, '%' + q + '%'), ilike(col, '%' + escapeLikePattern(q) + '%')];",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
      ],
    },
    {
      name: '生の変数参照はエラーになる',
      filename,
      code: "import { ilike } from 'drizzle-orm'; const run = (q: string) => ilike(col, q);",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    },
    {
      name: '1 ホップ const 変数が未エスケープのテンプレートリテラルであればエラーになる',
      filename,
      code: "import { ilike } from 'drizzle-orm'; const run = (q: string) => { const pattern = `%${q}%`; return ilike(col, pattern); };",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    },
    {
      name: '2 ホップ const 変数や let 変数は解決されずエラーになる',
      filename,
      code: "import { like, ilike } from 'drizzle-orm'; const run = () => { const a = 'INV-%'; const b = a; let c = 'INV-%'; return [like(col, b), ilike(col, c)]; };",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
      ],
    },
    {
      name: 'ローカル定義の偽 escapeLikePattern はエラーになる',
      filename,
      code: "import { ilike } from 'drizzle-orm'; const escapeLikePattern = (s: string) => s; const run = (q: string) => ilike(col, `%${escapeLikePattern(q)}%`);",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    },
    {
      name: '別モジュール由来の escapeLikePattern や未 import の escapeLikePattern はエラーになる',
      filename,
      code: "import { like, ilike } from 'drizzle-orm'; import { escapeLikePattern } from './fake-escape.ts'; const run = (q: string) => like(col, `%${escapeLikePattern(q)}%`); const run2 = (q: string) => ilike(col, `%${unknownEscape(q)}%`);",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
      ],
    },
    {
      name: '別名 import の Drizzle 演算子でもエラーになる',
      filename,
      code: "import { ilike as ciLike } from 'drizzle-orm'; const run = (q: string) => ciLike(col, `%${q}%`);",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    },
    {
      name: '名前空間 import とブラケット記法 orm["ilike"] でもエラーになる',
      filename,
      code: "import * as orm from 'drizzle-orm'; const run = (q: string) => [orm.like(col, q), orm['ilike'](col, `%${q}%`), orm[`notLike`](col, q)];",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'notLike' } },
      ],
    },
    {
      name: '名前空間からの分割代入やローカル別名経由でもエラーになる',
      filename,
      code: "import * as orm from 'drizzle-orm'; const { ilike, ['notIlike']: ni } = orm; const alias = ilike; const run = (q: string) => [ilike(col, q), ni(col, `%${q}%`), alias(col, q)];",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'notIlike' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } },
      ],
    },
    {
      name: '事前に変数へ格納した escapeLikePattern の結果を補間する書き方はエラーになる',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const run = (q: string) => { const escaped = escapeLikePattern(q); return ilike(col, `%${escaped}%`); };",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    },
  ],
});

describe('no-unescaped-like-pattern のエラーメッセージ', () => {
  it('@keel/runtime と `%${escapeLikePattern(q)}%` を案内する', () => {
    const message = noUnescapedLikePatternRule.meta.messages.noUnescapedLikePattern;
    expect(message).toContain('@keel/runtime');
    expect(message).toContain('`%${escapeLikePattern(q)}%`');
  });
});
