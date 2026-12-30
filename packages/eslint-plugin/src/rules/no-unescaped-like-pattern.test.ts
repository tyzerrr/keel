import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noUnescapedLikePatternRule } from './no-unescaped-like-pattern.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/adapter/infrastructure/invoice-repository.ts';

ruleTester.run('no-unescaped-like-pattern', noUnescapedLikePatternRule, {
  valid: [
    ...newBypassSnippets({
      target: 'orm.eq',
      args: 'col, q',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (call) => `run(${call});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'cycle'],
    }),
    ...newBypassSnippets({
      target: 'like',
      args: "col, 'INV-%'",
      prelude: "import { like } from 'drizzle-orm';",
      use: (call) => `run(${call});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'invocation'],
    }),
    {
      name: 'const の別名と分割代入で受けた escapeLikePattern は許可される',
      filename,
      code: "import { ilike } from 'drizzle-orm'; import * as rt from '@keel/runtime'; const { escapeLikePattern: esc } = rt; const again = esc; const table = rt; const search = (q: string) => [ilike(col, `%${esc(q)}%`), ilike(col, again(q)), ilike(col, table.escapeLikePattern(q))];",
    },
    {
      name: 'bind で列だけを束縛した like に安全なパターンを渡すのは許可される',
      filename,
      code: "import { like } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const byName = like.bind(null, col); const search = (q: string) => [byName('INV-%'), byName(`${escapeLikePattern(q)}%`)];",
    },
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
      name: 'satisfies と as const で包んだ安全なパターンや escapeLikePattern は許可される',
      filename,
      code: "import { like, ilike } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const search = (q: string) => [like(col, 'INV-%' as const), ilike(col, `%${(escapeLikePattern satisfies (s: string) => string)(q)}%` satisfies string)];",
    },
    {
      name: 'ローカルに束縛した Reflect の apply に入れた like も安全なパターンなら許可される',
      filename,
      code: "import { like } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const Reflect = { apply: like }; Reflect.apply(col, escapeLikePattern(q));",
    },
    {
      name: 'drizzle-orm の eq など LIKE 以外の演算子は対象外',
      filename,
      code: "import { eq } from 'drizzle-orm'; const run = (q: string) => eq(col, q);",
    },
    ...[
      'SELECT count(*) FROM invoices WHERE title = ${q}',
      "SELECT 'I like it', 'a ~~ b' FROM invoices",
      "SELECT 'it''s like ${q}'",
      'SELECT "like", t.like, t . ilike, note AS like FROM invoices',
      'SELECT like FROM invoices WHERE like = ${q} ORDER BY like',
      'CREATE TABLE copied (LIKE invoices INCLUDING ALL)',
      'SELECT likes, dislike, like_count, unlike FROM posts',
      'SELECT 1 -- names like this\\n FROM invoices /* title LIKE q */',
      'SELECT title ~ ${q}, title ~* ${q}, title !~ ${q} FROM invoices',
      'SELECT similar, to_char(at) FROM invoices',
      'SELECT $$title LIKE foo$$ FROM invoices',
      'SELECT $tag$a $$ ILIKE b$tag$ FROM invoices',
      "SELECT E'a\\\\' LIKE b', e'a'' LIKE b' FROM invoices",
      "SELECT date'\\\\' /* title LIKE 'x' */ FROM invoices",
      "SELECT a$$ /* title LIKE 'x' */, b$$ FROM invoices",
    ].map((query) => ({
      name: `LIKE 演算子を使わない sql テンプレートは許可される: ${query}`,
      filename,
      code: `import { sql } from 'drizzle-orm'; sql\`${query}\`;`,
    })),
    {
      name: 'drizzle-orm 以外の sql タグや、タグのないテンプレートは対象外',
      filename,
      code: "import { sql } from './sql.ts'; import { sql as drizzleSql } from 'drizzle-orm'; sql`title LIKE ${q}`; const text = `title LIKE ${q}`; const run = (drizzleSql) => drizzleSql`title LIKE ${q}`;",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'sql',
      prelude: "import { sql } from 'drizzle-orm';",
      use: (x) => `(${x})\`title ILIKE ${'${q}'}\`;`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
      errors: [{ messageId: 'noRawSqlLike', data: { operator: 'ILIKE' } }],
    }),
    ...newBypassCases({
      target: 'orm.sql',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (x) => `(${x})\`title LIKE ${'${q}'}\`;`,
      filename,
      covers: ['wrapper', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noRawSqlLike', data: { operator: 'LIKE' } }],
    }),
    ...[
      ['SELECT * FROM invoices WHERE title LIKE ${q}', 'LIKE'],
      ['SELECT * FROM invoices WHERE ${invoices.title} ilike ${q}', 'ILIKE'],
      ['title NOT LIKE ${q}', 'NOT LIKE'],
      ['"title" not\\n  ilike ${q}', 'NOT ILIKE'],
      ['title SIMILAR TO ${q}', 'SIMILAR TO'],
      ['title NOT SIMILAR  TO ${q}', 'NOT SIMILAR TO'],
      ['title ~~ ${q}', '~~'],
      ['title~~*${q}', '~~*'],
      ['title !~~ ${q}', '!~~'],
      ['title !~~* ${q}', '!~~*'],
      ['title OPERATOR(pg_catalog.~~) ${q}', '~~'],
      ["title LIKE '%' || ${q}", 'LIKE'],
      ["title LIKE 'INV-%'", 'LIKE'],
      ['lower(title) LIKE lower(${q})', 'LIKE'],
      ['title::text LIKE ANY(${patterns})', 'LIKE'],
      ["'it''s' LIKE ${q}", 'LIKE'],
      ['title /* note */ LIKE/**/${q}', 'LIKE'],
      ["'--' LIKE ${q}", 'LIKE'],
      ['title \\u004cIKE ${q}', 'LIKE'],
      ['LIKE ${q}', 'LIKE'],
      ['ILIKE', 'ILIKE'],
      ["WHERE note = E'\\\\'' AND title LIKE '%' || ${q}", 'LIKE'],
      ["WHERE note = E'O\\\\'Brien' AND title ILIKE ${q} AND status = 'open'", 'ILIKE'],
      ["WHERE note = e'O\\\\'Brien' AND title ILIKE ${q} AND status = 'open'", 'ILIKE'],
      ["WHERE note = $$O'Brien$$ AND title LIKE ${q} AND status = 'open'", 'LIKE'],
      ["WHERE note = $tag$O'Brien$tag$ AND title LIKE ${q} AND status = 'open'", 'LIKE'],
      ['WHERE note = $$--$$ AND title LIKE ${q}', 'LIKE'],
      ["WHERE note = E'\\\\'--' AND title LIKE ${q}", 'LIKE'],
      ["WHERE note = e'\\\\'--' AND title LIKE ${q}", 'LIKE'],
      ['WHERE note = $tag$--$tag$ AND title LIKE ${q}', 'LIKE'],
      ['WHERE note = $tag$a $$ --$tag$ AND title LIKE ${q}', 'LIKE'],
      ['WHERE a$$ = 1 AND title LIKE ${q} AND b$$ = 1', 'LIKE'],
      ["WHERE title LIKE'INV-%'", 'LIKE'],
      ["WHERE title LIKE'\\\\' AND note = 'open'", 'LIKE'],
    ].map(([query = '', operator = '']) => ({
      name: `sql テンプレートの LIKE 演算子はエラーになる: ${query}`,
      filename,
      code: `import { sql } from 'drizzle-orm'; sql\`${query}\`;`,
      errors: [{ messageId: 'noRawSqlLike' as const, data: { operator } }],
    })),
    {
      name: '型引数つきの sql と、入れ子の sql もエラーになる',
      filename,
      code: "import { sql as s } from 'drizzle-orm'; s<boolean>`title LIKE ${q}`; s`SELECT * FROM t WHERE ${s`title ILIKE ${q}`}`;",
      errors: [
        { messageId: 'noRawSqlLike', data: { operator: 'LIKE' } },
        { messageId: 'noRawSqlLike', data: { operator: 'ILIKE' } },
      ],
    },
    ...newBypassCases({
      target: 'like',
      args: 'col, q',
      prelude: "import { like } from 'drizzle-orm';",
      use: (call) => `run(${call});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'invocation', 'cycle'],
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'like' } }],
    }),
    ...newBypassCases({
      target: 'orm.ilike',
      args: 'col, `%${q}%`',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (call) => `run(${call});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'ilike' } }],
    }),
    {
      name: '引数をスプレッドや変数の配列で渡して中身が分からない呼び出しはエラーになる',
      filename,
      code: "import { like } from 'drizzle-orm'; like(...args); like(col, ...rest); like.apply(null, args); like.bind(...args);",
      errors: [
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
        { messageId: 'noUnescapedLikePattern', data: { operator: 'like' } },
      ],
    },
    {
      name: '分岐・let・循環・仮引数を通した escapeLikePattern は安全とみなさない',
      filename,
      code: "import { like } from 'drizzle-orm'; import { escapeLikePattern } from '@keel/runtime'; const either = escapeLikePattern ?? fake; let held = escapeLikePattern; const a = b; const b = a; const run = (escapeLikePattern, q) => [like(col, either(q)), like(col, held(q)), like(col, a(q)), like(col, escapeLikePattern(q))];",
      errors: Array.from({ length: 4 }, () => ({
        messageId: 'noUnescapedLikePattern' as const,
        data: { operator: 'like' },
      })),
    },
    {
      name: '本物の escapeLikePattern への省略可能呼び出し・スプレッド・0 引数・型アサーション・既定値付き分割代入は安全とみなさない',
      filename,
      code: "import { like } from 'drizzle-orm'; import * as rt from '@keel/runtime'; import { escapeLikePattern } from '@keel/runtime'; const { escapeLikePattern: escWithDefault = fake } = rt; const run = (q: string, args: string[]) => [like(col, escapeLikePattern?.(q)), like(col, escapeLikePattern(...args)), like(col, escapeLikePattern()), like(col, rt?.escapeLikePattern(q)), like(col, 'INV-%' as string), like(col, escapeLikePattern(q)!), like(col, (escapeLikePattern as typeof escapeLikePattern)(q)), like(col, escWithDefault(q))];",
      errors: Array.from({ length: 8 }, () => ({
        messageId: 'noUnescapedLikePattern' as const,
        data: { operator: 'like' },
      })),
    },
    {
      name: 'ローカルに束縛した Reflect の apply に入れた like もエラーになる',
      filename,
      code: "import { like } from 'drizzle-orm'; const Reflect = { apply: like }; Reflect.apply(col, q);",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'like' } }],
    },
    {
      name: 'ローカルに束縛した Reflect の apply に入れた束縛済みの like もエラーになる',
      filename,
      code: "import { like } from 'drizzle-orm'; const Reflect = { apply: like.bind(null, col) }; Reflect.apply(q);",
      errors: [{ messageId: 'noUnescapedLikePattern', data: { operator: 'like' } }],
    },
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

  it('sql テンプレートの LIKE では ilike と escapeLikePattern を案内する', () => {
    expect(noUnescapedLikePatternRule.meta.messages.noRawSqlLike).toContain(
      'ilike(col, `%${escapeLikePattern(q)}%`)',
    );
  });
});
