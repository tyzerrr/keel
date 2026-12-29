import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const keelEslint = new ESLint({
  cwd: repositoryRoot,
  overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
});

const lintApp = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) => messages);
};

const lintKeel = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await keelEslint.lintText(code, {
    filePath: resolve(repositoryRoot, filePath),
  });
  return results.flatMap(({ messages }) => messages);
};

const matchingMessages = (
  messages: readonly Linter.LintMessage[],
  ruleId: string,
  substring: string,
): readonly Linter.LintMessage[] =>
  messages.filter((message) => message.ruleId === ruleId && message.message.includes(substring));

describe('項目 1: z.coerce の全ファイル禁止', () => {
  const COERCE_FRAGMENT = 'z.coerce は空文字や null を黙って 0 に変換するため禁止です';

  it.each([
    ['ドット記法', 'export const Port = z.coerce.number();\n'],
    ['ブラケット記法', "export const Port = z['coerce'].number();\n"],
    ['別名 import', "import { z as zod } from 'zod';\nexport const Port = zod.coerce.number();\n"],
    [
      '名前空間 import',
      "import * as zod from 'zod';\nexport const Port = zod.z.coerce.number();\n",
    ],
    ['分割代入', 'const { coerce } = z;\nexport const Port = coerce.number();\n'],
    ['関数引数の分割代入', 'export const make = ({ coerce }: typeof z) => coerce.number();\n'],
    ['ネスト分割代入', 'const { z: { coerce: c } } = zod;\nexport const Port = c.number();\n'],
    [
      'zod からの直接 import',
      "import { coerce } from 'zod';\nexport const Port = coerce.number();\n",
    ],
    [
      'zod からの別名 import',
      "import { coerce as c } from 'zod';\nexport const Port = c.number();\n",
    ],
    ['テンプレートリテラルブラケット記法', 'export const Port = z[`coerce`].number();\n'],
    ['zod からの再 export', "export { coerce } from 'zod';\n"],
    ['zod からの別名再 export', "export { coerce as num } from 'zod';\n"],
  ])('アプリ側の非ルート・テストを含む全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/main.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/features/clients/api.ts',
      'packages/shared/src/index.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身のソース・テストファイルでも z.coerce を禁止する', async () => {
    const code = 'export const Port = z.coerce.number();\n';
    for (const filePath of [
      'packages/runtime/src/sample.ts',
      'packages/runtime/src/sample.test.ts',
    ]) {
      const hits = matchingMessages(
        await lintKeel(code, filePath),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'newIntegerQueryParamSchema の利用',
      "import { newIntegerQueryParamSchema } from '@keel/runtime';\nexport const Port = newIntegerQueryParamSchema({ min: 1, max: 65_535 });\n",
    ],
    ['通常の z.number()', 'export const Port = z.number().int().min(1);\n'],
    [
      'coerce という名前の変数・オブジェクトプロパティ',
      'export const coerce = 1;\nexport const obj = { coerce };\n',
    ],
    ['zod からの z 再 export', "export { z } from 'zod';\n"],
    ['別モジュールからの coerce 再 export', "export { coerce } from './semver.ts';\n"],
    ['テンプレートリテラルで別プロパティを参照', 'export const Name = z[`string`]();\n'],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/main.ts'),
        'no-restricted-syntax',
        COERCE_FRAGMENT,
      ),
    ).toEqual([]);
  });

  it('apps/web では web でそのまま使える z.string().regex(...) 代替案を案内し、そのコードはエラー 0 件になる', async () => {
    const filePath = 'apps/web/src/features/clients/api.ts';
    const hits = matchingMessages(
      await lintApp('export const Port = z.coerce.number();\n', filePath),
      'no-restricted-syntax',
      COERCE_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toContain('z.string().regex(');

    const guidedCode =
      "import { z } from 'zod';\nconst PortSchema = z.string().regex(/^-?\\d+$/).transform(Number).pipe(z.number().int().safe());\nconst parsePort = (raw: unknown) => PortSchema.safeParse(raw);\nvoid parsePort;\n";
    expect(await lintApp(guidedCode, filePath)).toEqual([]);
  });
});

describe('項目 2: z.preprocess の全ファイル禁止', () => {
  const PREPROCESS_FRAGMENT = 'z.preprocess は任意の前処理で型検証を迂回できるため禁止です';

  it.each([
    ['ドット記法', 'export const S = z.preprocess((v) => Number(v), z.number());\n'],
    ['ブラケット記法', "export const S = z['preprocess']((v) => Number(v), z.number());\n"],
    [
      '別名 import',
      "import { z as zod } from 'zod';\nexport const S = zod.preprocess((v) => v, z.string());\n",
    ],
    [
      '名前空間 import',
      "import * as zod from 'zod';\nexport const S = zod.z.preprocess((v) => v, z.string());\n",
    ],
    ['分割代入', 'const { preprocess } = z;\nexport const S = preprocess((v) => v, z.string());\n'],
    [
      '関数引数の分割代入',
      'export const make = ({ preprocess }: typeof z) => preprocess((v) => v, z.string());\n',
    ],
    [
      'zod からの直接 import',
      "import { preprocess } from 'zod';\nexport const S = preprocess((v) => v, z.string());\n",
    ],
    [
      'zod からの別名 import',
      "import { preprocess as p } from 'zod';\nexport const S = p((v) => v, z.string());\n",
    ],
    [
      'z.ZodEffects.createWithPreprocess',
      'export const S = z.ZodEffects.createWithPreprocess((v) => Number(v), z.number());\n',
    ],
    [
      'ZodEffects.createWithPreprocess',
      "import { ZodEffects } from 'zod';\nexport const S = ZodEffects.createWithPreprocess((v) => Number(v), z.number());\n",
    ],
    ['zod からの再 export', "export { preprocess } from 'zod';\n"],
    ['zod からの別名再 export', "export { preprocess as normalize } from 'zod';\n"],
    [
      'テンプレートリテラルブラケット記法',
      'export const S = z[`preprocess`]((v) => Number(v), z.number());\n',
    ],
  ])('アプリ側の全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/domain/client/client.type.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/features/clients/api.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        PREPROCESS_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身のソース・テストファイルでも z.preprocess を禁止する', async () => {
    const code = 'export const S = z.preprocess((v) => v, z.string());\n';
    for (const filePath of [
      'packages/runtime/src/sample.ts',
      'packages/runtime/src/sample.test.ts',
    ]) {
      const hits = matchingMessages(
        await lintKeel(code, filePath),
        'no-restricted-syntax',
        PREPROCESS_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['default と pipe', "export const Q = z.string().default('').pipe(z.string().trim());\n"],
    [
      'preprocess という名前の変数・プロパティ',
      'export const preprocess = 1;\nexport const obj = { preprocess };\n',
    ],
    [
      'z.ZodEffects 型参照',
      "import { z } from 'zod';\nexport const S: z.ZodEffects<z.ZodString> = z.string().refine((v) => v !== 'x');\n",
    ],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/domain/client/client.type.ts'),
        'no-restricted-syntax',
        PREPROCESS_FRAGMENT,
      ),
    ).toEqual([]);
  });

  it('apps/web の型ファイルでは web で使える z.string().regex(...) 代替案を案内し、そのコードはエラー 0 件になる', async () => {
    const filePath = 'apps/web/src/features/clients/client-form.type.ts';
    const hits = matchingMessages(
      await lintApp('export const S = z.preprocess(Number, z.number());\n', filePath),
      'no-restricted-syntax',
      PREPROCESS_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toContain('z.string().regex(');

    const guidedCode =
      "import { z } from 'zod';\nexport const CountSchema = z.string().regex(/^-?\\d+$/).transform(Number).pipe(z.number().int().safe());\n";
    expect(await lintApp(guidedCode, filePath)).toEqual([]);
  });
});

describe('項目 12: QueryClient の型専用 import のみ許可', () => {
  const QUERY_CLIENT_RULE = 'no-restricted-imports';
  const QUERY_CLIENT_FRAGMENT = '型注釈だけなら import type { QueryClient }';

  it.each([
    [
      '@tanstack/react-query の値 import',
      "import { QueryClient } from '@tanstack/react-query';\nexport const c = new QueryClient();\n",
    ],
    [
      '@tanstack/react-query の別名値 import',
      "import { QueryClient as Q } from '@tanstack/react-query';\nexport const c = new Q();\n",
    ],
    [
      '@tanstack/react-query の名前空間 import',
      "import * as rq from '@tanstack/react-query';\nexport const c = new rq.QueryClient();\n",
    ],
    [
      '@tanstack/query-core の値 import',
      "import { QueryClient } from '@tanstack/query-core';\nexport const c = new QueryClient();\n",
    ],
    [
      '@tanstack/query-core の別名値 import',
      "import { QueryClient as Q } from '@tanstack/query-core';\nexport const c = new Q();\n",
    ],
  ])(
    'QueryClient の値 import (%s) は引き続き禁止し、import type を案内する',
    async (_label, code) => {
      const hits = matchingMessages(
        await lintApp(code, 'apps/web/src/features/clients/components/client-query-cache.ts'),
        QUERY_CLIENT_RULE,
        QUERY_CLIENT_FRAGMENT,
      );
      expect(hits.length).toBeGreaterThan(0);
    },
  );

  it.each([
    [
      'import type (@tanstack/react-query)',
      "import type { QueryClient } from '@tanstack/react-query';\nexport type C = QueryClient;\n",
    ],
    [
      'inline type import (@tanstack/react-query)',
      "import { type QueryClient, useQueryClient } from '@tanstack/react-query';\nexport type C = QueryClient;\nexport const q = useQueryClient;\n",
    ],
    [
      'import type (@tanstack/query-core)',
      "import type { QueryClient } from '@tanstack/query-core';\nexport type C = QueryClient;\n",
    ],
    [
      'inline type import (@tanstack/query-core)',
      "import { type QueryClient } from '@tanstack/query-core';\nexport type C = QueryClient;\n",
    ],
  ])('QueryClient の型専用 import (%s) は許可する', async (_label, code) => {
    const hits = (
      await lintApp(code, 'apps/web/src/features/clients/components/client-query-cache.ts')
    ).filter((message) => message.ruleId === QUERY_CLIENT_RULE);
    expect(hits).toEqual([]);
  });

  it.each([
    [
      'e2e での @playwright/test 型 import',
      'e2e/clients.spec.ts',
      "import type { Page } from '@playwright/test';\nexport type P = Page;\n",
    ],
    [
      'api での OpenAPIHono 型 import',
      'apps/api/src/adapter/presentation/routes/clients.ts',
      "import type { OpenAPIHono } from '@hono/zod-openapi';\nexport type A = OpenAPIHono;\n",
    ],
    [
      'web での @keel/runtime/http 型 import',
      'apps/web/src/features/clients/api.ts',
      "import type { KeelApp } from '@keel/runtime/http';\nexport type A = KeelApp;\n",
    ],
    [
      'neverthrow の safeTry 型 import',
      'apps/api/src/app.ts',
      "import type { safeTry } from 'neverthrow';\nexport type S = typeof safeTry;\n",
    ],
    [
      'web での MutationObserver 型 import',
      'apps/web/src/features/clients/api.ts',
      "import type { MutationObserver } from '@tanstack/query-core';\nexport type M = MutationObserver;\n",
    ],
    [
      'web での useMutation 型 import',
      'apps/web/src/features/clients/api.ts',
      "import type { useMutation } from '@tanstack/react-query';\nexport type M = typeof useMutation;\n",
    ],
    [
      'web での inline mutationOptions 型 import',
      'apps/web/src/features/clients/api.ts',
      "import { type mutationOptions } from '@tanstack/react-query';\nexport type M = typeof mutationOptions;\n",
    ],
    [
      'web での MutationObserver 型再 export',
      'apps/web/src/features/clients/api.ts',
      "export type { MutationObserver } from '@tanstack/query-core';\n",
    ],
  ])('ほかの禁止項目 (%s) は型 import も禁止のまま維持する', async (_label, filePath, code) => {
    const hits = (await lintApp(code, filePath)).filter(
      (message) => message.ruleId === QUERY_CLIENT_RULE,
    );
    expect(hits.length).toBeGreaterThan(0);
  });
});

describe('項目 3: node:module / module からの createRequire import 禁止', () => {
  const IMPORT_RULE = 'no-restricted-imports';
  const CREATE_REQUIRE_FRAGMENT =
    'createRequire は CommonJS の require を迂回導入できるため禁止です';

  it.each([
    [
      'node:module からの直接 import',
      "import { createRequire } from 'node:module';\nexport const r = createRequire(import.meta.url);\n",
    ],
    [
      'node:module からの別名 import',
      "import { createRequire as makeReq } from 'node:module';\nexport const r = makeReq(import.meta.url);\n",
    ],
    [
      'module からの直接 import',
      "import { createRequire } from 'module';\nexport const r = createRequire(import.meta.url);\n",
    ],
    [
      'node:module の名前空間 import',
      "import * as mod from 'node:module';\nexport const r = mod.createRequire(import.meta.url);\n",
    ],
    [
      'node:module の default import',
      "import mod from 'node:module';\nexport const r = mod.createRequire(import.meta.url);\n",
    ],
    [
      'module の default import',
      "import mod from 'module';\nexport const r = mod.createRequire(import.meta.url);\n",
    ],
    [
      'node:module からの Module 名前付き import',
      "import { Module } from 'node:module';\nexport const r = Module.createRequire(import.meta.url);\n",
    ],
    [
      'module からの Module 別名 import',
      "import { Module as M } from 'module';\nexport const r = M.createRequire(import.meta.url);\n",
    ],
    [
      'node:module からの _load import',
      "import { _load } from 'node:module';\nexport const fn = _load;\n",
    ],
  ])('アプリ・keel の全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of ['apps/api/src/main.ts', 'apps/api/src/app.test.ts']) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        IMPORT_RULE,
        CREATE_REQUIRE_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
    const keelHits = matchingMessages(
      await lintKeel(code, 'packages/cli/src/sample.ts'),
      IMPORT_RULE,
      CREATE_REQUIRE_FRAGMENT,
    );
    expect(keelHits).toHaveLength(1);
  });

  it('node:module の builtinModules / isBuiltin など他の名前付き import は許可する', async () => {
    const code =
      "import { builtinModules, isBuiltin } from 'node:module';\nexport const m = { builtinModules, isBuiltin };\n";
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/cli/src/sample.ts'),
        IMPORT_RULE,
        CREATE_REQUIRE_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 4: テスト以外での動的 import() 禁止', () => {
  const DYNAMIC_IMPORT_FRAGMENT =
    '動的 import() は依存関係やガードレールの静的解析をすり抜けるため禁止です';

  it.each([
    ['静的文字列の動的 import', "export const load = () => import('zod');\n"],
    ['変数を渡す動的 import', 'export const load = (p: string) => import(p);\n'],
    [
      'テンプレートリテラルの動的 import',
      'export const load = () => import(`drizzle-orm/pglite`);\n',
    ],
    ['文字列連結の動的 import', "export const load = () => import('drizzle-orm/' + 'pglite');\n"],
    [
      'db/client.ts 以外での drizzle-orm/pglite 動的 import',
      "export const load = () => import('drizzle-orm/pglite');\n",
    ],
  ])('アプリの本番ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      'apps/web/src/features/clients/api.ts',
      'packages/shared/src/index.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        DYNAMIC_IMPORT_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 本体の本番ファイルでは動的 import() を禁止し、テストファイルでは許可する', async () => {
    const code = "export const load = () => import('./other.ts');\n";
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.ts'),
        'no-restricted-syntax',
        DYNAMIC_IMPORT_FRAGMENT,
      ),
    ).toHaveLength(1);
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.test.ts'),
        'no-restricted-syntax',
        DYNAMIC_IMPORT_FRAGMENT,
      ),
    ).toEqual([]);
  });

  it('アプリのテストファイルでは動的 import() を許可する', async () => {
    const code = "export const load = () => import('./other.ts');\n";
    for (const filePath of ['apps/api/src/app.test.ts', 'apps/web/src/app.spec.tsx']) {
      expect(
        matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          DYNAMIC_IMPORT_FRAGMENT,
        ),
      ).toEqual([]);
    }
  });

  it('apps/api/src/adapter/infrastructure/db/client.ts ではリテラルの drizzle-orm/pglite のみ許可する', async () => {
    const clientPath = 'apps/api/src/adapter/infrastructure/db/client.ts';
    const allowedCode = "export const load = () => import('drizzle-orm/pglite');\n";
    expect(
      matchingMessages(
        await lintApp(allowedCode, clientPath),
        'no-restricted-syntax',
        DYNAMIC_IMPORT_FRAGMENT,
      ),
    ).toEqual([]);

    for (const forbiddenCode of [
      "export const load = () => import('drizzle-orm/node-postgres');\n",
      'export const load = () => import(`drizzle-orm/pglite`);\n',
      'export const load = (mod: string) => import(mod);\n',
      "export const load = () => import('drizzle-orm/' + 'pglite');\n",
      "export const load = () => import('drizzle-orm/pglite' satisfies string);\n",
    ]) {
      expect(
        matchingMessages(
          await lintApp(forbiddenCode, clientPath),
          'no-restricted-syntax',
          DYNAMIC_IMPORT_FRAGMENT,
        ),
      ).toHaveLength(1);
    }
  });
});

describe('項目 6: テスト以外での Partial<> と Zod .partial() の禁止', () => {
  const PARTIAL_TYPE_FRAGMENT =
    'Partial<T> は空オブジェクトや不正な部分状態を許してしまうため禁止です';
  const ZOD_PARTIAL_FRAGMENT =
    'Zod の .partial() は全フィールドを省略可能にして空オブジェクトを許すため禁止です';

  it.each([
    ['Partial<T>', 'export type Patch = Partial<{ readonly a: string }>;\n'],
    [
      'ネストした Partial<T>',
      'export type Input = { readonly patch: Partial<Record<string, number>> };\n',
    ],
    [
      '名前空間経由の Partial<T>',
      'export type Patch = globalThis.Partial<{ readonly a: string }>;\n',
    ],
    [
      'interface extends Partial<T>',
      'export interface ClientPatch extends Partial<ClientFields> { readonly version: Version }\n',
    ],
    [
      'interface extends globalThis.Partial<T>',
      'export interface ClientPatch extends globalThis.Partial<ClientFields> { readonly version: Version }\n',
    ],
  ])('本番ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/domain/client/client.type.ts',
      'apps/web/src/features/clients/clients.type.ts',
    ]) {
      expect(
        matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          PARTIAL_TYPE_FRAGMENT,
        ),
      ).toHaveLength(1);
    }
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.type.ts'),
        'no-restricted-syntax',
        PARTIAL_TYPE_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['ドット記法の .partial()', 'export const PatchSchema = BaseSchema.partial();\n'],
    ['ブラケット記法の ["partial"]()', "export const PatchSchema = BaseSchema['partial']();\n"],
    [
      'z.object(...).partial()',
      'export const PatchSchema = z.object({ a: z.string() }).partial();\n',
    ],
    ['ドット記法の .deepPartial()', 'export const PatchSchema = BaseSchema.deepPartial();\n'],
    [
      'ブラケット記法の ["deepPartial"]()',
      "export const PatchSchema = BaseSchema['deepPartial']();\n",
    ],
    [
      'テンプレートリテラルの [`partial`]()',
      'export const PatchSchema = BaseSchema[`partial`]();\n',
    ],
    [
      'テンプレートリテラルの [`deepPartial`]()',
      'export const PatchSchema = BaseSchema[`deepPartial`]();\n',
    ],
  ])('本番ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of ['apps/api/src/domain/client/client.type.ts', 'apps/api/src/app.ts']) {
      expect(
        matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          ZOD_PARTIAL_FRAGMENT,
        ),
      ).toHaveLength(1);
    }
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.type.ts'),
        'no-restricted-syntax',
        ZOD_PARTIAL_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it('テストファイルでは Partial<T> と .partial() を許可する', async () => {
    const code =
      'export type Patch = Partial<{ readonly a: string }>;\nexport const S = BaseSchema.partial();\n';
    for (const filePath of ['apps/api/src/app.test.ts', 'apps/web/src/app.spec.tsx']) {
      expect(
        matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          PARTIAL_TYPE_FRAGMENT,
        ),
      ).toEqual([]);
      expect(
        matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          ZOD_PARTIAL_FRAGMENT,
        ),
      ).toEqual([]);
    }
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.test.ts'),
        'no-restricted-syntax',
        PARTIAL_TYPE_FRAGMENT,
      ),
    ).toEqual([]);
  });

  it('明示的な Pick や必須プロパティ定義は許可する', async () => {
    const code = [
      "export type Patch = Pick<{ readonly a: string; readonly b: number }, 'a'>;",
      "export interface ClientPatch extends Pick<ClientFields, 'a'> { readonly version: Version }",
      'export const S = z.object({ a: z.string() }).strict();',
    ].join('\n');
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/domain/client/client.type.ts'),
        'no-restricted-syntax',
        PARTIAL_TYPE_FRAGMENT,
      ),
    ).toEqual([]);
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/domain/client/client.type.ts'),
        'no-restricted-syntax',
        ZOD_PARTIAL_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 7: テスト以外での実行時の型の言い逃れ禁止', () => {
  const REFLECT_PROXY_FRAGMENT = 'Reflect / Proxy は型検査や静的ガードレールを迂回するため禁止です';
  const OBJECT_MUTATION_FRAGMENT =
    'Object.defineProperty / defineProperties / setPrototypeOf / assign は型や不変条件を壊すため禁止です';
  const TYPEOF_MEMBER_FRAGMENT =
    "typeof <メンバーアクセス> === 'function' による実行時のダックタイピングは禁止です";
  const INSTANCEOF_FUNCTION_FRAGMENT = 'instanceof Function による実行時の型判定は禁止です';

  it.each([
    ['Reflect.get', 'export const v = Reflect.get(obj, "a");\n', 'no-restricted-globals'],
    ['Reflect.apply', 'export const v = Reflect.apply(fn, obj, []);\n', 'no-restricted-globals'],
    ['new Proxy', 'export const p = new Proxy({}, {});\n', 'no-restricted-globals'],
    [
      'globalThis.Reflect',
      'export const v = globalThis.Reflect.get(obj, "a");\n',
      'no-restricted-properties',
    ],
    [
      'globalThis.Proxy',
      'export const p = new globalThis.Proxy({}, {});\n',
      'no-restricted-properties',
    ],
    [
      'window.Reflect',
      'export const v = window.Reflect.get(obj, "a");\n',
      'no-restricted-properties',
    ],
    ['self.Proxy', 'export const p = new self.Proxy({}, {});\n', 'no-restricted-properties'],
    [
      'global.Reflect',
      'export const v = global.Reflect.get(obj, "a");\n',
      'no-restricted-properties',
    ],
    ['global.Proxy', 'export const p = new global.Proxy({}, {});\n', 'no-restricted-properties'],
    [
      'globalThis["Reflect"]',
      "export const v = globalThis['Reflect'].get(obj, 'a');\n",
      'no-restricted-syntax',
    ],
    [
      'globalThis["Proxy"]',
      "export const p = new globalThis['Proxy']({}, {});\n",
      'no-restricted-syntax',
    ],
    [
      'globalThis からの分割代入 (Reflect)',
      'const { Reflect: R } = globalThis;\nexport const v = R.get(obj, "a");\n',
      'no-restricted-syntax',
    ],
    [
      'globalThis からの分割代入 (Proxy)',
      'const { Proxy: P } = globalThis;\nexport const p = new P({}, {});\n',
      'no-restricted-syntax',
    ],
  ])('本番ファイルで %s を禁止する', async (_label, code, ruleId) => {
    expect(
      matchingMessages(await lintApp(code, 'apps/api/src/app.ts'), ruleId, REFLECT_PROXY_FRAGMENT),
    ).toHaveLength(1);
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.ts'),
        ruleId,
        REFLECT_PROXY_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['Object.defineProperty', "Object.defineProperty(obj, 'a', { value: 1 });\n"],
    ['Object.defineProperties', 'Object.defineProperties(obj, { a: { value: 1 } });\n'],
    ['Object.setPrototypeOf', 'Object.setPrototypeOf(obj, null);\n'],
    ['Object.assign', 'export const merged = Object.assign({}, a, b);\n'],
    ['Object["assign"]', "export const merged = Object['assign']({}, a);\n"],
    [
      'globalThis.Object.defineProperty',
      "globalThis.Object.defineProperty(obj, 'a', { value: 1 });\n",
    ],
    ['globalThis.Object["setPrototypeOf"]', "globalThis.Object['setPrototypeOf'](obj, null);\n"],
    ['Object からの分割代入', 'const { assign } = Object;\nexport const merged = assign({}, a);\n'],
    [
      'globalThis.Object からの分割代入',
      'const { defineProperty: def } = globalThis.Object;\ndef(obj, "a", { value: 1 });\n',
    ],
  ])('本番ファイルで %s を禁止する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/app.ts'),
        'no-restricted-syntax',
        OBJECT_MUTATION_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    [
      '代入式での Object 分割代入 ({ assign } = Object)',
      'let assign: typeof Object.assign;\n({ assign } = Object);\nexport const merged = assign({}, a);\n',
    ],
    [
      '引数デフォルトでの Object 分割代入',
      'export const merge = (a: object, { assign } = Object): unknown => assign({}, a);\n',
    ],
  ])('本番ファイルで %s を no-restricted-properties で禁止する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/app.ts'),
        'no-restricted-properties',
        OBJECT_MUTATION_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['typeof x.m === "function"', "export const ok = typeof x.m === 'function';\n"],
    ['typeof x.m !== "function"', "export const ok = typeof x.m !== 'function';\n"],
    ['typeof x["m"] === "function"', "export const ok = typeof x['m'] === 'function';\n"],
    ['typeof x?.m === "function"', "export const ok = typeof x?.m === 'function';\n"],
    ['左右逆 "function" === typeof x.m', "export const ok = 'function' === typeof x.m;\n"],
    ['左右逆 "function" !== typeof x.m', "export const ok = 'function' !== typeof x.m;\n"],
    [
      'switch (typeof x.m) の case "function"',
      "export const f = (x: { readonly m: unknown }): boolean => { switch (typeof x.m) { case 'function': return true; default: return false; } };\n",
    ],
    [
      'switch (typeof x?.m) の case "function"',
      "export const f = (x?: { readonly m: unknown }): boolean => { switch (typeof x?.m) { case 'function': return true; default: return false; } };\n",
    ],
  ])('本番ファイルで %s を禁止する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/app.ts'),
        'no-restricted-syntax',
        TYPEOF_MEMBER_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['instanceof Function', 'export const ok = x instanceof Function;\n'],
    ['メンバーの instanceof Function', 'export const ok = x.m instanceof Function;\n'],
    ['instanceof globalThis.Function', 'export const ok = x instanceof globalThis.Function;\n'],
    [
      'instanceof globalThis["Function"]',
      "export const ok = x instanceof globalThis['Function'];\n",
    ],
  ])('本番ファイルで %s を禁止する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/app.ts'),
        'no-restricted-syntax',
        INSTANCEOF_FUNCTION_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['単純識別子の typeof fn === "function"', "export const ok = typeof fn === 'function';\n"],
    ['単純識別子の "function" !== typeof fn', "export const ok = 'function' !== typeof fn;\n"],
    ['typeof x.m === "string"', "export const ok = typeof x.m === 'string';\n"],
    ['instanceof Error', 'export const ok = err instanceof Error;\n'],
    ['スプレッド構文によるオブジェクト合成', 'export const merged = { ...a, ...b };\n'],
    [
      'switch (typeof m) の case "function"',
      "export const f = (m: unknown): boolean => { switch (typeof m) { case 'function': return true; default: return false; } };\n",
    ],
    [
      'switch (typeof x.m) の case "string"',
      "export const f = (x: { readonly m: unknown }): boolean => { switch (typeof x.m) { case 'string': return true; default: return false; } };\n",
    ],
    [
      'Object からの安全な分割代入 (const { entries } = Object)',
      'const { entries } = Object;\nexport const list = entries(a);\n',
    ],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    const messages = await lintApp(code, 'apps/api/src/app.ts');
    for (const fragment of [
      REFLECT_PROXY_FRAGMENT,
      OBJECT_MUTATION_FRAGMENT,
      TYPEOF_MEMBER_FRAGMENT,
      INSTANCEOF_FUNCTION_FRAGMENT,
    ]) {
      expect(messages.filter((m) => m.message.includes(fragment))).toEqual([]);
    }
  });

  it('テストファイルでは Reflect / Proxy / Object.assign / typeof x.m / instanceof Function を許可する', async () => {
    const code = [
      "export const v = Reflect.get(obj, 'a');",
      'export const p = new Proxy({}, {});',
      'export const m = Object.assign({}, a);',
      "export const t = typeof x.m === 'function';",
      'export const f = x instanceof Function;',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'apps/api/src/app.test.ts');
    for (const fragment of [
      REFLECT_PROXY_FRAGMENT,
      OBJECT_MUTATION_FRAGMENT,
      TYPEOF_MEMBER_FRAGMENT,
      INSTANCEOF_FUNCTION_FRAGMENT,
    ]) {
      expect(messages.filter((m) => m.message.includes(fragment))).toEqual([]);
    }
  });
});

describe('項目 8: 型だけの import の統一 (@typescript-eslint/consistent-type-imports)', () => {
  const RULE_ID = '@typescript-eslint/consistent-type-imports';

  it.each([
    ['型のみを値 import', "import { Foo } from './foo.type.ts';\nexport type Bar = Foo;\n"],
    [
      '値と型の混在で型に type 修飾子がない',
      "import { makeFoo, Foo } from './foo.ts';\nexport const run = (): Foo => makeFoo();\n",
    ],
    ['default import を型だけに使う', "import Foo from './foo.type.ts';\nexport type Bar = Foo;\n"],
  ])('全ファイル（テスト含む）で %s を禁止する', async (_label, code) => {
    for (const filePath of ['apps/api/src/app.ts', 'apps/api/src/app.test.ts']) {
      const hits = (await lintApp(code, filePath)).filter((m) => m.ruleId === RULE_ID);
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
    const keelHits = (await lintKeel(code, 'packages/runtime/src/sample.ts')).filter(
      (m) => m.ruleId === RULE_ID,
    );
    expect(keelHits).toHaveLength(1);
  });

  it('自動修正は import type { X } from 形式で出力する', async () => {
    const fixer = new ESLint({
      cwd: '/repo',
      fix: true,
      overrideConfigFile: true,
      overrideConfig: newKeelEslintConfig(),
    });
    const [result] = await fixer.lintText(
      "import { Foo } from './foo.type.ts';\nexport type Bar = Foo;\n",
      { filePath: '/repo/apps/api/src/app.ts' },
    );
    expect(result?.output).toBe(
      "import type { Foo } from './foo.type.ts';\nexport type Bar = Foo;\n",
    );
  });

  it.each([
    ['import type { Foo }', "import type { Foo } from './foo.type.ts';\nexport type Bar = Foo;\n"],
    [
      '混在 import の inline type',
      "import { makeFoo, type Foo } from './foo.ts';\nexport const run = (): Foo => makeFoo();\n",
    ],
    [
      '値として参照される import',
      "import { makeFoo } from './foo.ts';\nexport const x = makeFoo();\n",
    ],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    const hits = (await lintApp(code, 'apps/api/src/app.ts')).filter((m) => m.ruleId === RULE_ID);
    expect(hits).toEqual([]);
  });
});

describe('項目 9: アプリでの Hono 直接利用の封じ込め', () => {
  const HONO_ROUTE_FRAGMENT = 'Hono の app.get などで直接ルートを登録せず';
  const NEW_HONO_FRAGMENT = 'Hono / OpenAPIHono を直接 new せず';

  it.each([
    ['app.all', "app.all('/x', (c) => c.json({}));\n"],
    ['app.on', "app.on('GET', '/x', (c) => c.json({}));\n"],
    ['api.options', "api.options('/x', (c) => c.json({}));\n"],
    ['router.head', "router.head('/x', (c) => c.json({}));\n"],
    ['ブラケット記法 app["all"]', "app['all']('/x', (c) => c.json({}));\n"],
    ['ブラケット記法 api["on"]', "api['on']('GET', '/x', (c) => c.json({}));\n"],
    ['分割代入 const { all } = app', "const { all } = app;\nall('/x', (c) => c.json({}));\n"],
    [
      '分割代入 const { on: reg } = router',
      "const { on: reg } = router;\nreg('GET', '/x', (c) => c.json({}));\n",
    ],
  ])('アプリで生の Hono ルート登録 (%s) を禁止する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/adapter/presentation/routes/clients.ts'),
        'no-restricted-syntax',
        HONO_ROUTE_FRAGMENT,
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['new Hono()', 'export const a = new Hono();\n'],
    ['new OpenAPIHono()', 'export const a = new OpenAPIHono();\n'],
    ['名前空間経由の new mod.Hono()', 'export const a = new mod.Hono();\n'],
    ['ブラケット経由の new mod["OpenAPIHono"]()', "export const a = new mod['OpenAPIHono']();\n"],
  ])('アプリで %s を禁止する', async (_label, code) => {
    for (const filePath of ['apps/api/src/app.ts', 'apps/worker/src/index.ts']) {
      expect(
        matchingMessages(await lintApp(code, filePath), 'no-restricted-syntax', NEW_HONO_FRAGMENT),
      ).toHaveLength(1);
    }
  });

  it.each([
    ['app.openapi', 'app.openapi(route, handler);\n'],
    ['headers.get', "export const v = headers.get('content-type');\n"],
    ['Promise.all', 'export const p = Promise.all([]);\n'],
    ['process.on', "process.on('SIGINT', () => {});\n"],
    ['repo.delete', 'export const r = repo.delete(ctx, id);\n'],
    ['createKeelApp', 'export const a = createKeelApp({ idempotencyStore });\n'],
  ])('正当な書き方 (%s) は誤検知しない', async (_label, code) => {
    const messages = await lintApp(code, 'apps/api/src/app.ts');
    expect(messages.filter((m) => m.message.includes(HONO_ROUTE_FRAGMENT))).toEqual([]);
    expect(messages.filter((m) => m.message.includes(NEW_HONO_FRAGMENT))).toEqual([]);
  });

  it('keel 本体 (runtime/http.ts 相当) はアプリ専用ルールの対象外である', async () => {
    const code = 'export const a = new OpenAPIHono();\n';
    expect(
      matchingMessages(
        await lintKeel(code, 'packages/runtime/src/sample.ts'),
        'no-restricted-syntax',
        NEW_HONO_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 10: apps/api での素の DB ドライバ import 禁止 (ESLint)', () => {
  const IMPORT_RULE = 'no-restricted-imports';
  const RAW_DB_DRIVER_FRAGMENT =
    'pg / pg-pool / @electric-sql/pglite / postgres の直接 import は禁止です';

  it.each([
    ['pg', "import { Pool } from 'pg';\nexport const p = Pool;\n"],
    [
      'pg サブパス',
      "import type { PoolConfig } from 'pg/lib/index.js';\nexport type C = PoolConfig;\n",
    ],
    ['pg-pool', "import Pool from 'pg-pool';\nexport const p = Pool;\n"],
    [
      '@electric-sql/pglite',
      "import { PGlite } from '@electric-sql/pglite';\nexport const p = PGlite;\n",
    ],
    [
      '@electric-sql/pglite 型 import',
      "import type { PGlite } from '@electric-sql/pglite';\nexport type P = PGlite;\n",
    ],
    ['postgres', "import postgres from 'postgres';\nexport const p = postgres;\n"],
  ])('apps/api の許可対象外ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      'apps/api/src/adapter/presentation/routes/clients.ts',
      'apps/api/src/adapter/di/container.ts',
      'apps/api/src/usecase/services/billing-service.ts',
      'apps/api/src/qa-main.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        IMPORT_RULE,
        RAW_DB_DRIVER_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      expect(hits[0]?.message).toContain('createScopedRepo');
    }
  });

  it.each([
    ['db/client.ts', 'apps/api/src/adapter/infrastructure/db/client.ts'],
    ['db/client.type.ts', 'apps/api/src/adapter/infrastructure/db/client.type.ts'],
    ['__qa 配下', 'apps/api/src/__qa/seed.ts'],
    [
      'テストファイル',
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.test.ts',
    ],
  ])('許可対象 (%s) では素の DB ドライバの import を許可する', async (_label, filePath) => {
    const code = [
      "import { Pool } from 'pg';",
      "import type { PGlite } from '@electric-sql/pglite';",
      'export type P = PGlite;',
      'export const p = Pool;',
      '',
    ].join('\n');
    expect(
      matchingMessages(await lintApp(code, filePath), IMPORT_RULE, RAW_DB_DRIVER_FRAGMENT),
    ).toEqual([]);
  });

  it('db/client.type.ts と __qa 配下でも他の api 禁止ルール (hono 直 import 等) は維持する', async () => {
    const honoCode = "import { Hono } from 'hono';\nexport const h = Hono;\n";
    for (const filePath of [
      'apps/api/src/adapter/infrastructure/db/client.type.ts',
      'apps/api/src/__qa/seed.ts',
    ]) {
      const hits = (await lintApp(honoCode, filePath)).filter((m) => m.ruleId === IMPORT_RULE);
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });
});
