import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireKeelContextRule } from './require-keel-context.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/adapter/presentation/invoice/routes.ts';

const imports =
  "import { OpenAPIHono } from '@hono/zod-openapi'; import { newKeelContext } from '@keel/runtime/http'; const app = new OpenAPIHono();";

ruleTester.run('require-keel-context', requireKeelContextRule, {
  valid: [
    ...newBypassSnippets({
      target: 'app.openapi',
      args: 'listRoute, (c) => newKeelContext(c).json([])',
      prelude: imports,
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    ...newBypassSnippets({
      target: 'Note.openapi',
      args: "'Note', { description: 'note' }",
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    {
      name: 'c を newKeelContext(c) に渡すだけのハンドラは許可される',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => { const ctx = newKeelContext(c); return ctx.json([]); });`,
    },
    {
      name: 'async 関数式のハンドラでも newKeelContext(c) は許可される',
      filename,
      code: `${imports} app.openapi(listRoute, async function (c) { return newKeelContext(c).json(await list()); });`,
    },
    {
      name: '別名 import の newKeelContext は許可される',
      filename,
      code: "import { newKeelContext as keel } from '@keel/runtime/http'; app.openapi(listRoute, (ctx) => keel(ctx).json([]));",
    },
    {
      name: '名前空間 import の newKeelContext は許可される',
      filename,
      code: "import * as http from '@keel/runtime/http'; app.openapi(listRoute, (c) => http.newKeelContext(c).json([])); app.openapi(getRoute, (c) => http['newKeelContext'](c).json({}));",
    },
    {
      name: 'ネストした関数内から newKeelContext(c) を呼ぶのは許可される',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => run(() => newKeelContext(c)));`,
    },
    {
      name: '引数を使わないハンドラは対象外',
      filename,
      code: `${imports} app.openapi(healthRoute, () => ok()); app.openapi(listRoute, function () { return ok(); });`,
    },
    {
      name: 'Zod スキーマの .openapi(refId, metadata) や 1 引数の .openapi は対象外',
      filename,
      code: "import { z } from '@hono/zod-openapi'; const Note = z.object({}).openapi('Note', { description: 'note' }); const Name = z.string().openapi('Name'); const Id = z.string().openapi({ example: 'x' }); const Meta = z.string().openapi(refId, { example: 'x' });",
    },
    {
      name: 'hook が newKeelContext(c) を使うか c を受け取らない場合は許可される',
      filename,
      code: `${imports} app.openapi(createRoute, (c) => newKeelContext(c).json([]), (result, c) => newKeelContext(c).invalidArgument(result)); app.openapi(listRoute, (c) => newKeelContext(c).json([]), (result) => undefined); app.openapi(getRoute, (c) => newKeelContext(c).json({}), undefined);`,
    },
    {
      name: '同名の type 宣言があっても import した newKeelContext を追跡できる',
      filename,
      code: "type newKeelContext = (c: unknown) => unknown; import { newKeelContext } from '@keel/runtime/http'; app.openapi(listRoute, (c) => newKeelContext(c).json([]));",
    },
    {
      name: '型注釈や同名の別変数は c の参照として扱われない',
      filename,
      code: `${imports} app.openapi(listRoute, (c: Context) => { const k = newKeelContext(c); const inner = (c: { json: () => void }) => c.json(); return k.json(inner); });`,
    },
    {
      name: 'openapi(...) の外にある関数での c.json は対象外',
      filename,
      code: `${imports} app.get('/health', (c) => c.json({ ok: true })); export const handler = (c: Context) => c.req.json(); const { req } = c;`,
    },
    {
      name: 'apps/api/src 以外のファイルは対象外',
      filename: '/repo/packages/runtime/src/http.ts',
      code: 'app.openapi(listRoute, (c) => c.json([]));',
    },
    {
      name: 'テスト・spec・型ファイルは対象外',
      filename: '/repo/apps/api/src/adapter/presentation/invoice/routes.test.ts',
      code: 'app.openapi(listRoute, (c) => c.json([]));',
    },
    {
      name: 'spec ファイルは対象外',
      filename: '/repo/apps/api/src/adapter/presentation/invoice/routes.spec.mts',
      code: 'app.openapi(listRoute, (c) => c.json([]));',
    },
    {
      name: '型ファイルは対象外',
      filename: '/repo/apps/api/src/adapter/presentation/invoice/routes.type.ts',
      code: 'app.openapi(listRoute, (c) => c.json([]));',
    },
    {
      name: '宣言ファイルは対象外',
      filename: '/repo/apps/api/src/adapter/presentation/view.d.ts',
      code: 'app.openapi(listRoute, (c) => c.json([]));',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'app.openapi',
      args: 'listRoute, (c) => c.json([])',
      prelude: imports,
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noDirectContextAccess', data: { name: 'c' } }],
    }),
    ...newBypassCases({
      target: 'app.openapi',
      args: 'listRoute, (c) => c.json([])',
      prelude: imports,
      use: (call) => `${call};`,
      filename,
      covers: ['invocation', 'receiver'],
      except: ['optionalCall'],
      errors: [{ messageId: 'requireInlineHandler' }],
    }),
    {
      name: 'オプショナル呼び出しの app.openapi?.(...) でもエラーになる',
      filename,
      code: `${imports} app.openapi?.(listRoute, (c) => c.json([]));`,
      errors: [{ messageId: 'noDirectContextAccess', data: { name: 'c' } }],
    },
    ...newBypassCases({
      target: '((c) => c.json([]))',
      prelude: imports,
      use: (x) => `app.openapi(listRoute, ${x});`,
      filename,
      covers: ['wrapper'],
      errors: [{ messageId: 'noDirectContextAccess' }],
    }),
    ...newBypassCases({
      target: 'c',
      prelude: imports,
      use: (x) => `app.openapi(listRoute, (c) => ${x}.json([]));`,
      filename,
      covers: ['wrapper'],
      errors: [{ messageId: 'requireNewKeelContext' }],
    }),
    ...[
      'routes.tsx',
      'routes.js',
      'routes.jsx',
      'routes.mjs',
      'a.type.impl.ts',
      'a.test.util.ts',
    ].map((name) => ({
      name: `${name} は実装ファイルなのでエラーになる`,
      filename: `/repo/apps/api/src/routes/${name}`,
      code: 'app.openapi(listRoute, (c) => c.json([]));',
      errors: [{ messageId: 'noDirectContextAccess' as const }],
    })),
    {
      name: 'c.json の直接呼び出しはエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => c.json([]));`,
      errors: [{ messageId: 'noDirectContextAccess', data: { name: 'c' } }],
    },
    {
      name: 'c.req / c.get / c.set / c.header / c.text / c.body はエラーになる',
      filename,
      code: `${imports} app.openapi(createRoute, async (c) => { const body = c.req.valid('json'); const user = c.get('user'); c.set('k', 1); c.header('x', 'y'); c.text('a'); return c.body(null); });`,
      errors: [
        { messageId: 'noDirectContextAccess' },
        { messageId: 'noDirectContextAccess' },
        { messageId: 'noDirectContextAccess' },
        { messageId: 'noDirectContextAccess' },
        { messageId: 'noDirectContextAccess' },
        { messageId: 'noDirectContextAccess' },
      ],
    },
    {
      name: 'ブラケット記法とオプショナルチェーンでのアクセスもエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => c['json'](c?.req.query()));`,
      errors: [{ messageId: 'noDirectContextAccess' }, { messageId: 'noDirectContextAccess' }],
    },
    {
      name: 'ネストした関数内での直接アクセスもエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => list().map((rows) => c.json(rows)));`,
      errors: [{ messageId: 'noDirectContextAccess' }],
    },
    {
      name: 'c 以外の名前の引数でも直接アクセスはエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, function (context) { return context.json([]); });`,
      errors: [{ messageId: 'noDirectContextAccess', data: { name: 'context' } }],
    },
    {
      name: '引数の分割代入はエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, ({ req, json }) => json(req.query()));`,
      errors: [{ messageId: 'noContextDestructuring' }],
    },
    {
      name: 'デフォルト値付きの引数の分割代入もエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, ({ json } = fallback) => json([]));`,
      errors: [{ messageId: 'noContextDestructuring' }],
    },
    {
      name: 'ハンドラ内での const 分割代入と代入式の分割代入はエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => { const { req } = c; let json; ({ json } = c); return json(req.query()); });`,
      errors: [{ messageId: 'noContextDestructuring' }, { messageId: 'noContextDestructuring' }],
    },
    {
      name: '別変数への代入や別関数への受け渡しで迂回するとエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => { const ctx = c; return respond(c, ctx); });`,
      errors: [{ messageId: 'requireNewKeelContext' }, { messageId: 'requireNewKeelContext' }],
    },
    {
      name: '@keel/runtime/http 以外の newKeelContext はエラーになる',
      filename,
      code: "import { newKeelContext } from './local.ts'; app.openapi(listRoute, (c) => newKeelContext(c).json([]));",
      errors: [{ messageId: 'requireNewKeelContext' }],
    },
    {
      name: 'import されていない newKeelContext や別名 import した別関数はエラーになる',
      filename,
      code: "import { newOtherContext as newKeelContext } from '@keel/runtime/http'; const run = (c) => c; app.openapi(listRoute, (c) => newKeelContext(c)); app.openapi(getRoute, (c) => newKeelCtx(c));",
      errors: [{ messageId: 'requireNewKeelContext' }, { messageId: 'requireNewKeelContext' }],
    },
    {
      name: '第 2 引数以外に c を渡すとエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => newKeelContext(options, c));`,
      errors: [{ messageId: 'requireNewKeelContext' }],
    },
    {
      name: 'ブラケット記法の openapi やチェーンした登録もエラーになる',
      filename,
      code: `${imports} app['openapi'](listRoute, (c) => c.json([])).openapi(getRoute, (c) => c.json({}));`,
      errors: [{ messageId: 'noDirectContextAccess' }, { messageId: 'noDirectContextAccess' }],
    },
    {
      name: 'satisfies で包んだハンドラもエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, ((c) => c.json([])) satisfies Handler);`,
      errors: [{ messageId: 'noDirectContextAccess' }],
    },
    {
      name: '変数・関数参照・ファクトリ呼び出しで渡したハンドラはエラーになる',
      filename,
      code: `${imports} const h = (c) => c.json([]); app.openapi(listRoute, h); app.openapi(listRoute, listHandler); app.openapi(listRoute, makeHandler());`,
      errors: [
        { messageId: 'requireInlineHandler' },
        { messageId: 'requireInlineHandler' },
        { messageId: 'requireInlineHandler' },
      ],
    },
    {
      name: 'スプレッド構文で渡したルートやハンドラはエラーになる',
      filename,
      code: `${imports} app.openapi(...pair); app.openapi(listRoute, ...handlers);`,
      errors: [{ messageId: 'requireInlineHandler' }, { messageId: 'requireInlineHandler' }],
    },
    {
      name: '.call / .apply / .bind による間接呼び出しはエラーになる',
      filename,
      code: `${imports} app.openapi.call(app, listRoute, (c) => c.json([])); app.openapi.apply(app, [listRoute, (c) => c.json([])]); app['openapi'].bind(app)(listRoute, (c) => c.json([]));`,
      errors: [
        { messageId: 'requireInlineHandler' },
        { messageId: 'requireInlineHandler' },
        { messageId: 'requireInlineHandler' },
      ],
    },
    {
      name: '残余引数や配列分割代入で受け取ったコンテキストはエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (...args) => args[0].json([])); app.openapi(getRoute, (...[c]) => c.json([])); app.openapi(createRoute, ([c]) => c.json([]));`,
      errors: [
        { messageId: 'noContextDestructuring' },
        { messageId: 'noContextDestructuring' },
        { messageId: 'noContextDestructuring' },
      ],
    },
    {
      name: '関数式ハンドラでの arguments 参照はエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, function () { return arguments[0].json([]); });`,
      errors: [{ messageId: 'requireNewKeelContext', data: { name: 'arguments' } }],
    },
    {
      name: '第 3 引数 hook での生コンテキスト操作はエラーになる',
      filename,
      code: `${imports} app.openapi(createRoute, (c) => newKeelContext(c).json({}, 201), (result, c) => c.json({ code: 400 }, 400));`,
      errors: [{ messageId: 'noDirectContextAccess', data: { name: 'c' } }],
    },
    {
      name: '変数で渡した hook はエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => newKeelContext(c).json([]), customHook);`,
      errors: [{ messageId: 'requireInlineHandler' }],
    },
    {
      name: 'hook の残余引数・分割代入・arguments 参照はエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => newKeelContext(c).json([]), (...args) => args[1].json({})); app.openapi(getRoute, (c) => newKeelContext(c).json({}), (result, { json }) => json({})); app.openapi(createRoute, (c) => newKeelContext(c).json({}), function (result) { return arguments[1].json({}); });`,
      errors: [
        { messageId: 'noContextDestructuring' },
        { messageId: 'noContextDestructuring' },
        { messageId: 'requireNewKeelContext', data: { name: 'arguments' } },
      ],
    },
    {
      name: '第 4 引数以降の余分な引数はエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, (c) => newKeelContext(c).json([]), undefined, extra);`,
      errors: [{ messageId: 'requireInlineHandler' }],
    },
    {
      name: 'mts / cts ファイルでもエラーになる',
      filename: '/repo/apps/api/src/app.mts',
      code: 'app.openapi(listRoute, (c) => c.json([]));',
      errors: [{ messageId: 'noDirectContextAccess' }],
    },
  ],
});
