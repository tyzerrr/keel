import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
import { noOptionalOpenapiBodyRule } from './no-optional-openapi-body.ts';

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

const filename = '/repo/apps/api/src/adapter/presentation/routes/invoices.ts';

const imports = "import { createRoute } from '@hono/zod-openapi';";

const content = "content: { 'application/json': { schema: CreateInvoiceSchema } }";

const route = (request: string): string =>
  `{ method: 'post', path: '/api/invoices', ${request}, responses: {} }`;

ruleTester.run('no-optional-openapi-body', noOptionalOpenapiBodyRule, {
  valid: [
    {
      name: 'request を持たない createRoute は許可される',
      filename,
      code: `${imports} export const a = createRoute({ method: 'get', path: '/api/invoices', responses: {} });`,
    },
    {
      name: 'body を持たない request は許可される',
      filename,
      code: `${imports} export const a = createRoute(${route('request: { params: ParamsSchema, query: QuerySchema }')});`,
    },
    {
      name: 'required: true を直接指定した body は許可される',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { required: true, ${content} } }`)});`,
    },
    {
      name: 'required: true が content の後ろにあっても許可される',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { params: ParamsSchema, body: { ${content}, description: 'payload', required: true } }`)});`,
    },
    {
      name: "文字列キーの 'request' / 'body' / 'required' も許可される",
      filename,
      code: `${imports} export const a = createRoute(${route(`'request': { 'body': { 'required': true, ${content} } }`)});`,
    },
    {
      name: 'satisfies と as const で包んだ指定も許可される',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { required: true satisfies boolean, ${content} } satisfies object } satisfies object`)} satisfies object); export const b = createRoute(${route(`request: { body: { required: true as const, ${content} } }`)});`,
    },
    {
      name: '別名 import・名前空間 import・ブラケット記法でも required: true なら許可される',
      filename,
      code: `import { createRoute as cr } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; export const a = cr(${route(`request: { body: { required: true, ${content} } }`)}); export const b = OpenApi.createRoute(${route(`request: { body: { required: true, ${content} } }`)}); export const c = OpenApi['createRoute'](${route(`request: { body: { required: true, ${content} } }`)});`,
    },
    {
      name: '@hono/zod-openapi 以外から import した createRoute は対象外',
      filename: '/repo/apps/web/src/router.ts',
      code: `import { createRoute } from '@tanstack/react-router'; import * as Router from '@tanstack/react-router'; export const a = createRoute(${route(`request: { body: { ${content} } }`)}); export const b = Router.createRoute(${route('request: options')});`,
    },
    {
      name: 'ローカル定義の createRoute は対象外',
      filename,
      code: `const createRoute = (options: object) => options; export const a = createRoute(${route(`request: { body: { ${content} } }`)});`,
    },
    {
      name: '関数引数として受け取った同名の createRoute は対象外',
      filename,
      code: `export const build = (createRoute: (options: object) => object) => createRoute(${route(`request: { body: { ${content} } }`)});`,
    },
    {
      name: '@hono/zod-openapi 以外のオブジェクトの createRoute メソッドは対象外',
      filename,
      code: `${imports} export const a = router.createRoute(${route(`request: { body: { ${content} } }`)}); export const b = router['createRoute'](${route('request: options')});`,
    },
    {
      name: '@hono/zod-openapi 以外の名前空間から分割代入した createRoute は対象外',
      filename,
      code: `import * as Router from '@tanstack/react-router'; const { createRoute } = Router; const { createRoute: cr } = Router; export const a = createRoute(${route(`request: { body: { ${content} } }`)}); export const b = cr(${route('request: options')});`,
    },
    {
      name: 'createRoute の外にある request / body オブジェクトは対象外',
      filename,
      code: `${imports} export const options = { request: { body: { ${content} } } }; export const send = () => fetch('/api/invoices', { method: 'POST', body: JSON.stringify({}) });`,
    },
    {
      name: 'createRoute 以外の @hono/zod-openapi API は対象外',
      filename,
      code: `import { OpenAPIHono, z } from '@hono/zod-openapi'; export const schema = z.object({ request: z.object({ body: z.object({}) }) }); export const app = new OpenAPIHono();`,
    },
    {
      name: 'request 以外の階層にある body / required は対象外',
      filename,
      code: `${imports} export const a = createRoute({ method: 'post', path: '/api/invoices', body: { ${content} }, responses: { 200: { description: 'ok', body: { required: false }, content: { 'application/json': { schema: z.object({ request: z.object({ body: z.string() }) }) } } } } });`,
    },
    {
      name: 'ルート設定自体がオブジェクトリテラルでない場合は static-api-route の担当のため対象外',
      filename,
      code: `${imports} export const a = createRoute(routeConfig); export const b = createRoute(buildRoute()); export const c = createRoute();`,
    },
    {
      name: 'request を明示しないルート設定のスプレッドは static-api-route の担当のため対象外',
      filename,
      code: `${imports} export const a = createRoute({ ...baseRoute, method: 'post', path: '/api/invoices' });`,
    },
    {
      name: 'createRoute を呼び出さない参照や型注釈は対象外',
      filename,
      code: `${imports} export type Route = ReturnType<typeof createRoute>; export const names = { createRoute: 'createRoute' };`,
    },
    {
      name: 'app.openapi に required: true を直接指定したルート設定オブジェクトは許可される',
      filename,
      code: `app.openapi(${route(`request: { body: { required: true, ${content} } }`)}, handler); app['openapi'](${route(`request: { body: { required: true, ${content} } }`)} satisfies object, handler); app.openapi({ method: 'get', path: '/api/invoices', responses: {} }, handler);`,
    },
    {
      name: '1 引数の openapi メソッド呼び出しはルート登録ではないため対象外',
      filename,
      code: `builder.openapi(${route(`request: { body: { ${content} } }`)});`,
    },
  ],
  invalid: [
    {
      name: 'required を省略した body はエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: '空の body はエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route('request: { body: {} }')});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: 'required: false はエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { required: false, ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: 'required に変数・関数呼び出し・真値の非 boolean を渡すとエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { required: isRequired, ${content} } }`)}); export const b = createRoute(${route(`request: { body: { required: Boolean(1), ${content} } }`)}); export const c = createRoute(${route(`request: { body: { required: 'true', ${content} } }`)}); export const d = createRoute(${route(`request: { body: { required: 1, ${content} } }`)}); export const e = createRoute(${route(`request: { body: { required: !false, ${content} } }`)});`,
      errors: [
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
      ],
    },
    {
      name: '省略記法・メソッド・アクセサの required はエラーになる',
      filename,
      code: `${imports} const required = true; export const a = createRoute(${route(`request: { body: { required, ${content} } }`)}); export const b = createRoute(${route(`request: { body: { required() { return true; }, ${content} } }`)}); export const c = createRoute(${route(`request: { body: { get required() { return true; }, ${content} } }`)});`,
      errors: [
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
      ],
    },
    {
      name: '後ろの required: false で上書きするとエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { required: true, ${content}, required: false } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: '後ろの request / body で上書きするとエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { required: true, ${content} } }, request: { body: { ${content} } }`)}); export const b = createRoute(${route(`request: { body: { required: true, ${content} }, body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }, { messageId: 'missingRequired' }],
    },
    {
      name: '計算プロパティ名の required はエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { ['required']: true, ${content} } }`)}); export const b = createRoute(${route(`request: { body: { [key]: true, ${content} } }`)});`,
      errors: [{ messageId: 'dynamicRequest' }, { messageId: 'dynamicRequest' }],
    },
    {
      name: 'body 内のスプレッドは required: true があってもエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route('request: { body: { ...jsonBody, required: true } }')}); export const b = createRoute(${route('request: { body: { required: true, ...jsonBody } }')}); export const c = createRoute(${route('request: { body: { ...jsonBody } }')});`,
      errors: [
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
      ],
    },
    {
      name: 'body に変数・関数呼び出し・省略記法を使うとエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route('request: { body: jsonBody }')}); export const b = createRoute(${route('request: { body: jsonBody(CreateInvoiceSchema) }')}); export const c = createRoute(${route('request: { body }')}); export const d = createRoute(${route('request: { body() { return {}; } }')});`,
      errors: [
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
      ],
    },
    {
      name: 'GET ルートで request に変数参照やスプレッドを使うと dynamicRequest が報告される',
      filename,
      code: `${imports} export const a = createRoute({ method: 'get', path: '/api/invoices', request: listRequest, responses: {} }); export const b = createRoute({ method: 'get', path: '/api/invoices', request: { ...baseRequest, query: QuerySchema }, responses: {} });`,
      errors: [{ messageId: 'dynamicRequest' }, { messageId: 'dynamicRequest' }],
    },
    {
      name: 'request に変数・関数呼び出し・省略記法を使うとエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route('request: invoiceRequest')}); export const b = createRoute(${route('request: buildRequest()')}); export const c = createRoute(${route('request')}); export const d = createRoute(${route('request: flag ? { body: {} } : {}')});`,
      errors: [
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
      ],
    },
    {
      name: 'request 内のスプレッドや計算プロパティ名は body を隠せるためエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route('request: { ...baseRequest }')}); export const b = createRoute(${route(`request: { ...baseRequest, body: { required: true, ${content} } }`)}); export const c = createRoute(${route('request: { [key]: jsonBody }')}); export const d = createRoute(${route(`request: { ['body']: { required: true, ${content} } }`)});`,
      errors: [
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
        { messageId: 'dynamicRequest' },
      ],
    },
    {
      name: 'satisfies で包んでも required が無ければエラーになる',
      filename,
      code: `${imports} export const a = createRoute(${route(`request: { body: { ${content} } satisfies object } satisfies object`)} satisfies object);`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: '計算プロパティ名の request でも中身は検証される',
      filename,
      code: `${imports} export const a = createRoute(${route(`['request']: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: 'ルート設定にスプレッドがあっても明示した request は検証される',
      filename,
      code: `${imports} export const a = createRoute({ ...baseRoute, request: { body: { ${content} } } });`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: '別名 import した createRoute でもエラーになる',
      filename,
      code: `import { createRoute as cr } from '@hono/zod-openapi'; export const a = cr(${route(`request: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: '名前空間 import の createRoute でもエラーになる',
      filename,
      code: `import * as OpenApi from '@hono/zod-openapi'; export const a = OpenApi.createRoute(${route(`request: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: 'ブラケット記法の createRoute でもエラーになる',
      filename,
      code: `import * as OpenApi from '@hono/zod-openapi'; export const a = OpenApi['createRoute'](${route(`request: { body: { ${content} } }`)}); export const b = OpenApi[\`createRoute\`](${route('request: options')});`,
      errors: [{ messageId: 'missingRequired' }, { messageId: 'dynamicRequest' }],
    },
    {
      name: '名前空間から分割代入した createRoute でもエラーになる',
      filename,
      code: `import * as OpenApi from '@hono/zod-openapi'; const { createRoute } = OpenApi; const { createRoute: cr } = OpenApi; export const a = createRoute(${route(`request: { body: { ${content} } }`)}); export const b = cr(${route(`request: { body: { required: false, ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }, { messageId: 'missingRequired' }],
    },
    {
      name: '変数へ代入した createRoute でもエラーになる',
      filename,
      code: `${imports} import * as OpenApi from '@hono/zod-openapi'; const define = createRoute; const again = define; const member = OpenApi.createRoute; export const a = again(${route(`request: { body: { ${content} } }`)}); export const b = member(${route(`request: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }, { messageId: 'missingRequired' }],
    },
    {
      name: '動的 import から取り出した createRoute でもエラーになる',
      filename,
      code: `const { createRoute } = await import('@hono/zod-openapi'); const OpenApi = await import('@hono/zod-openapi'); export const a = createRoute(${route(`request: { body: { ${content} } }`)}); export const b = OpenApi.createRoute(${route(`request: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }, { messageId: 'missingRequired' }],
    },
    {
      name: 'カンマ式・オプショナル呼び出し経由の createRoute でもエラーになる',
      filename,
      code: `${imports} import * as OpenApi from '@hono/zod-openapi'; export const a = (0, createRoute)(${route(`request: { body: { ${content} } }`)}); export const b = createRoute?.(${route(`request: { body: { ${content} } }`)}); export const c = OpenApi?.createRoute(${route(`request: { body: { ${content} } }`)});`,
      errors: [
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
        { messageId: 'missingRequired' },
      ],
    },
    {
      name: 'import されていない createRoute もエラーになる',
      filename,
      code: `export const a = createRoute(${route(`request: { body: { ${content} } }`)});`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: 'app.openapi の引数へ直接書いた createRoute でも二重報告されず 1 件だけエラーになる',
      filename,
      code: `${imports} app.openapi(createRoute(${route(`request: { body: { ${content} } }`)}), (c) => c.json({}));`,
      errors: [{ messageId: 'missingRequired' }],
    },
    {
      name: 'app.openapi に直接渡したルート設定オブジェクトで required を省略するとエラーになる',
      filename,
      code: `app.openapi(${route(`request: { body: { ${content} } }`)}, (c) => c.json({})); app.openapi(${route(`request: { body: { required: false, ${content} } }`)} satisfies object, handler);`,
      errors: [{ messageId: 'missingRequired' }, { messageId: 'missingRequired' }],
    },
    {
      name: "app['openapi'] に直接渡したルート設定オブジェクトで動的な request / body を使うとエラーになる",
      filename,
      code: `app['openapi'](${route('request: invoiceRequest')}, handler); app?.openapi(${route('request: { body: jsonBody }')}, handler);`,
      errors: [{ messageId: 'dynamicRequest' }, { messageId: 'dynamicRequest' }],
    },
  ],
});

describe('no-optional-openapi-body messages', () => {
  it('missingRequired が keelMutationRoute への移行先と自動付与される検証を案内する', () => {
    const message = noOptionalOpenapiBodyRule.meta.messages.missingRequired;
    expect(message).toContain('@keel/runtime/http');
    expect(message).toContain('keelMutationRoute');
    expect(message).toContain('createKeelApp');
    expect(message).toContain('request.body');
    expect(message).toContain('application/json');
    expect(message).toContain('required: true');
    expect(message).toContain('Zod');
  });

  it('dynamicRequest が読み取り向け（keelPublicRoute / keelRoute）と更新向け（keelMutationRoute）の両方を案内する', () => {
    const message = noOptionalOpenapiBodyRule.meta.messages.dynamicRequest;
    expect(message).toContain('@keel/runtime/http');
    expect(message).toContain('keelPublicRoute');
    expect(message).toContain('keelRoute');
    expect(message).toContain('keelMutationRoute');
    expect(message).toContain('createKeelApp');
    expect(message).toContain('request.body');
    expect(message).toContain('application/json');
    expect(message).toContain('required: true');
    expect(message).toContain('Zod');
  });
});
