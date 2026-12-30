import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const ROUTE_MESSAGE =
  '@hono/zod-openapi の createRoute や旧ルート構築 API を直接使わず、@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute を使ってください。';

const ROUTE_PATH = 'apps/api/src/adapter/presentation/routes/clients.ts';

const GUARDED_PATHS: readonly string[] = [
  ROUTE_PATH,
  'apps/api/src/adapter/presentation/routes/clients.type.ts',
  'apps/api/src/app.ts',
  'apps/api/src/adapter/infrastructure/db/client.ts',
  'apps/api/src/adapter/infrastructure/db/client.type.ts',
  'apps/api/src/qa-main.ts',
  'apps/api/src/__qa/qa-app.ts',
];

const UNGUARDED_PATHS: readonly string[] = [
  'apps/api/src/app.test.ts',
  'apps/api/src/adapter/presentation/routes/clients.test.ts',
  'apps/api/src/__qa/qa-app.test.ts',
];

const eslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const countHits = async (
  code: string,
  filePath: string,
  ruleId: string,
  fragment: string,
): Promise<number> => {
  const results = await eslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results
    .flatMap(({ messages }) => messages)
    .filter((message) => message.ruleId === ruleId && message.message.includes(fragment)).length;
};

const listRuleMessages = async (
  code: string,
  filePath: string,
  ruleId: string,
): Promise<readonly string[]> => {
  const results = await eslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results
    .flatMap(({ messages }) => messages)
    .filter((message) => message.ruleId === ruleId)
    .map(({ message }) => message);
};

const RETIRED_API_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['createRoute', /\bcreateRoute\b/],
  ['app.openapi', /\bapp\.openapi\b/],
  ['KeelApp', /\bKeelApp\b/],
  ['KeelContext', /\bKeelContext\b/],
  ['newKeelContext', /\bnewKeelContext\b/],
  ['requireRole', /\brequireRole\b/],
  ['publicRoute', /\bpublicRoute\b/],
];

const countRouteImportHits = (code: string, filePath: string): Promise<number> =>
  countHits(code, filePath, 'no-restricted-imports', ROUTE_MESSAGE);

const listHits = (
  paths: readonly string[],
  count: (filePath: string) => Promise<number>,
): Promise<readonly (readonly [string, number])[]> =>
  Promise.all(
    paths.map(
      async (filePath): Promise<readonly [string, number]> => [filePath, await count(filePath)],
    ),
  );

const newExpectedHits = (paths: readonly string[], hits: number) =>
  paths.map((filePath) => [filePath, hits]);

const CREATE_ROUTE_IMPORT =
  "import { createRoute } from '@hono/zod-openapi';\nexport const f = createRoute;\n";

describe('api-route-definition: @hono/zod-openapi の createRoute 等旧ルート構築 API の値 import の禁止', () => {
  it.each([
    ['createRoute', CREATE_ROUTE_IMPORT],
    [
      '別名 import',
      "import { createRoute as defineRoute } from '@hono/zod-openapi';\nexport const f = defineRoute;\n",
    ],
    [
      '文字列名の import',
      "import { 'createRoute' as defineRoute } from '@hono/zod-openapi';\nexport const f = defineRoute;\n",
    ],
    [
      'z と並べた import',
      "import { createRoute, z } from '@hono/zod-openapi';\nexport const f = [createRoute, z];\n",
    ],
    [
      'RouteConfig の値 import',
      "import { RouteConfig } from '@hono/zod-openapi';\nexport const f = RouteConfig;\n",
    ],
    [
      'RouteHandler の値 import',
      "import { RouteHandler } from '@hono/zod-openapi';\nexport const f = RouteHandler;\n",
    ],
    [
      'RouteHook の値 import',
      "import { RouteHook } from '@hono/zod-openapi';\nexport const f = RouteHook;\n",
    ],
    [
      'RouteConfigToEnv の値 import',
      "import { RouteConfigToEnv } from '@hono/zod-openapi';\nexport const f = RouteConfigToEnv;\n",
    ],
    [
      'RouteConfigToTypedResponse の値 import',
      "import { RouteConfigToTypedResponse } from '@hono/zod-openapi';\nexport const f = RouteConfigToTypedResponse;\n",
    ],
    [
      'extendZodWithOpenApi の値 import',
      "import { extendZodWithOpenApi } from '@hono/zod-openapi';\nexport const f = extendZodWithOpenApi;\n",
    ],
    [
      '名前空間 import',
      "import * as openapi from '@hono/zod-openapi';\nexport const f = openapi.createRoute;\n",
    ],
    ['再 export', "export { createRoute } from '@hono/zod-openapi';\n"],
    ['別名の再 export', "export { createRoute as defineRoute } from '@hono/zod-openapi';\n"],
    ['すべての再 export', "export * from '@hono/zod-openapi';\n"],
    [
      'サブパス @hono/zod-openapi/sub',
      "import { createRoute } from '@hono/zod-openapi/sub';\nexport const f = createRoute;\n",
    ],
  ])('apps/api/src の本番コードで禁止する: %s', async (_label, code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) => countRouteImportHits(code, filePath)),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 1));
  });

  it.each([
    "import oa = require('@hono/zod-openapi');\nexport const f = oa.createRoute;\n",
    "import oa = require('@hono/zod-openapi/sub');\nexport const f = oa.createRoute;\n",
  ])('require による値 import 代入も禁止する: %s', async (code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) =>
        countHits(code, filePath, 'no-restricted-syntax', ROUTE_MESSAGE),
      ),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 1));
  });

  it('型だけの import 代入は誤検知しない', async () => {
    const code = "import type oa = require('@hono/zod-openapi');\nexport type F = typeof oa;\n";
    expect(
      await listHits(GUARDED_PATHS, (filePath) =>
        countHits(code, filePath, 'no-restricted-syntax', ROUTE_MESSAGE),
      ),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 0));
  });

  it('createRoute と extendZodWithOpenApi を並べた import は名前ごとに指摘する', async () => {
    expect(
      await countRouteImportHits(
        "import { createRoute, extendZodWithOpenApi } from '@hono/zod-openapi';\nexport const f = [createRoute, extendZodWithOpenApi];\n",
        ROUTE_PATH,
      ),
    ).toBe(2);
  });

  it.each([
    ['@hono/zod-openapi の z', "import { z } from '@hono/zod-openapi';\nexport const s = z;\n"],
    [
      '型だけの RouteConfig import',
      "import type { RouteConfig } from '@hono/zod-openapi';\nexport type C = RouteConfig;\n",
    ],
    [
      '型だけの RouteHandler import',
      "import type { RouteHandler } from '@hono/zod-openapi';\nexport type H = RouteHandler;\n",
    ],
    [
      'keelPublicRoute / keelRoute / keelMutationRoute の import',
      "import { keelMutationRoute, keelPublicRoute, keelRoute } from '@keel/runtime/http';\nexport const r = [keelPublicRoute, keelRoute, keelMutationRoute];\n",
    ],
    [
      '別モジュールの同名関数',
      "import { createRoute } from './local.ts';\nexport const f = createRoute;\n",
    ],
  ])('誤検知しない: %s', async (_label, code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) => countRouteImportHits(code, filePath)),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 0));
  });

  it('テストファイルでは許可する', async () => {
    expect(
      await listHits(UNGUARDED_PATHS, (filePath) =>
        countRouteImportHits(CREATE_ROUTE_IMPORT, filePath),
      ),
    ).toEqual(newExpectedHits(UNGUARDED_PATHS, 0));
  });
});

const GUIDANCE_CASES: readonly (readonly [
  string,
  string,
  string,
  readonly (readonly [string, RegExp])[],
])[] = [
  [
    'app.get の直接ルート登録',
    "export const register = (app: unknown, handler: unknown) => app.get('/x', handler);\n",
    'no-restricted-syntax',
    [
      ['keelPublicRoute', /\bkeelPublicRoute\b/],
      ['keelRoute', /\bkeelRoute\b/],
      ['keelMutationRoute', /\bkeelMutationRoute\b/],
      ['createKeelApp', /\bcreateKeelApp\b/],
    ],
  ],
  [
    'const { get } = app の分割代入による直接ルート登録',
    'export const register = (app: unknown) => { const { get } = app; return get; };\n',
    'no-restricted-syntax',
    [
      ['keelPublicRoute', /\bkeelPublicRoute\b/],
      ['keelRoute', /\bkeelRoute\b/],
      ['keelMutationRoute', /\bkeelMutationRoute\b/],
      ['createKeelApp', /\bcreateKeelApp\b/],
    ],
  ],
  [
    '@hono/zod-openapi の OpenAPIHono import',
    "import { OpenAPIHono } from '@hono/zod-openapi';\nexport const a = OpenAPIHono;\n",
    'no-restricted-imports',
    [['createKeelApp', /\bcreateKeelApp\b/]],
  ],
  [
    'hono の直接 import',
    "import { Hono } from 'hono';\nexport const h = Hono;\n",
    'no-restricted-imports',
    [
      ['createKeelApp', /\bcreateKeelApp\b/],
      ['keelPublicRoute', /\bkeelPublicRoute\b/],
      ['keelRoute', /\bkeelRoute\b/],
      ['keelMutationRoute', /\bkeelMutationRoute\b/],
    ],
  ],
];

describe('アプリ向けプリセットの HTTP / ルート関連禁止メッセージが現行の公開 API を案内する', () => {
  it.each(GUIDANCE_CASES)(
    '%s の報告が廃止済み API を含まず現行 API を案内する',
    async (_label, code, ruleId, expectedPatterns) => {
      const messages = await listRuleMessages(code, ROUTE_PATH, ruleId);
      expect(messages.length).toBeGreaterThanOrEqual(1);
      for (const message of messages) {
        const retiredMatches = RETIRED_API_PATTERNS.filter(([, pattern]) =>
          pattern.test(message),
        ).map(([name]) => name);
        expect(retiredMatches).toEqual([]);
        const missingExpected = expectedPatterns
          .filter(([, pattern]) => !pattern.test(message))
          .map(([name]) => name);
        expect(missingExpected).toEqual([]);
      }
    },
  );
});
