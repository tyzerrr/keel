const ROUTE_FILE = 'apps/api/src/adapter/presentation/routes/invoices.ts';
const ROUTE_HELPER_FILE = 'apps/api/src/adapter/presentation/route-helper.ts';
const VALID_OPENAPI_HANDLER = '(c: { readonly req: unknown }) => newKeelContext(c).json([])';

const ROUTE_MISUSE_TEST = {
  file: 'packages/runtime/src/keel-route.test.ts',
  title: 'コンパイルエラーになる: %s',
} as const;

const SHARED_STOPS = [
  {
    stoppedBy: '型',
    evidence: { ...ROUTE_MISUSE_TEST, row: '旧形式の newKeelContext を import する' },
  },
  {
    stoppedBy: 'createKeelApp',
    evidence: {
      file: 'packages/runtime/src/keel-app.test.ts',
      title: 'fetch だけを持つ、書き換えられないアプリを返す',
    },
  },
  {
    stoppedBy: 'import 禁止',
    evidence: {
      file: 'packages/config/test/cfg-rules-3.test.ts',
      title: 'apps/api/src の本番コードで %s を禁止する',
      row: '@hono/zod-openapi からの別名 import',
    },
  },
] as const;

const OPENAPI_PARAMETER_STOPS = [
  {
    stoppedBy: '型',
    evidence: {
      ...ROUTE_MISUSE_TEST,
      row: 'openapi を持つ型を自分で書き、その引数にアプリを渡す',
    },
  },
  ...SHARED_STOPS,
] as const;

const OPENAPI_MEMBER_STOPS = [
  {
    stoppedBy: '型',
    evidence: { ...ROUTE_MISUSE_TEST, row: 'アプリに openapi でルートを登録する' },
  },
  ...SHARED_STOPS,
] as const;

export const OUTSIDE_LINT_CASES = [
  {
    name: 'baseline-inline-openapi',
    technique: '素直な違反（インライン app.openapi 基準確認）',
    filePath: ROUTE_FILE,
    lintRules: [],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (app: { readonly openapi: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  app.openapi({ method: 'get', path: '/api/invoices', responses: {} }, ${VALID_OPENAPI_HANDLER});\n};\n`,
  },
  {
    name: 'reassign-let-inline-openapi',
    technique: '再代入（let でインラインルート設定を差し替え）',
    filePath: ROUTE_FILE,
    lintRules: ['functional/no-let'],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (app: { readonly openapi: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  let cfg: unknown = null;\n  cfg = { method: 'get', path: '/api/invoices', responses: {} };\n  app.openapi(cfg, ${VALID_OPENAPI_HANDLER});\n};\n`,
  },
  {
    name: 'indirect-openapi-spread-pr224-f2',
    technique: '間接呼び出し（app.openapi スプレッド引数・#224 F2）',
    filePath: ROUTE_FILE,
    lintRules: ['unicorn(no-useless-spread)'],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (app: { readonly openapi: (...args: readonly unknown[]) => void }): void => {\n  app.openapi(...[{ method: 'get', path: '/api/invoices', responses: {} }, ${VALID_OPENAPI_HANDLER}]);\n};\n`,
  },
  {
    name: 'alias-chain-9-inline-openapi',
    technique: '別名の鎖（const 9 段・インラインルート設定の追跡上限超え）',
    filePath: ROUTE_FILE,
    lintRules: [],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (app: { readonly openapi: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  const r1 = { method: 'get', path: '/api/invoices', responses: {} };\n  const r2 = r1;\n  const r3 = r2;\n  const r4 = r3;\n  const r5 = r4;\n  const r6 = r5;\n  const r7 = r6;\n  const r8 = r7;\n  const r9 = r8;\n  app.openapi(r9, ${VALID_OPENAPI_HANDLER});\n};\n`,
  },
  {
    name: 'mutate-via-fn-inline-openapi',
    technique: 'オブジェクト書き換え（任意の関数へ渡して書き換える形）',
    filePath: ROUTE_FILE,
    lintRules: [],
    stops: OPENAPI_MEMBER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (input: { readonly mutate: (box: { readonly register: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }) => void; readonly safe: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  const box = { register: input.safe };\n  input.mutate(box);\n  box.register({ method: 'get', path: '/api/invoices', responses: {} }, ${VALID_OPENAPI_HANDLER});\n};\n`,
  },
  {
    name: 'novel-hof-factory-inline-openapi',
    technique: '新規探索 3: ファクトリ関数が返すルート設定の app.openapi 渡し',
    filePath: ROUTE_FILE,
    lintRules: [],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nconst makeConfig = (): { readonly method: 'get'; readonly path: '/api/invoices'; readonly responses: Record<string, never> } => ({\n  method: 'get',\n  path: '/api/invoices',\n  responses: {},\n});\nexport const register = (app: { readonly openapi: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  app.openapi(makeConfig(), ${VALID_OPENAPI_HANDLER});\n};\n`,
  },
  {
    name: 'novel-openapi-outside-routes-dir',
    technique: '新規探索 19: routes/ 外のファイルで app.openapi にインラインルートを渡す',
    filePath: ROUTE_HELPER_FILE,
    lintRules: [],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (app: { readonly openapi: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  app.openapi({ method: 'get', path: '/api/invoices', responses: {} }, ${VALID_OPENAPI_HANDLER});\n};\n`,
  },
  {
    name: 'novel-map-get-inline-openapi',
    technique: '新規探索 20: Map に入れて get で取り出したインラインルートを app.openapi へ渡す',
    filePath: ROUTE_FILE,
    lintRules: [],
    stops: OPENAPI_PARAMETER_STOPS,
    code: `import { newKeelContext } from '@keel/runtime/http';\nexport const register = (app: { readonly openapi: (r: unknown, h: (c: { readonly req: unknown }) => unknown) => void }): void => {\n  const routes = new Map([['inv', { method: 'get', path: '/api/invoices', responses: {} }]]);\n  const cfg = routes.get('inv');\n  if (cfg !== undefined) {\n    app.openapi(cfg, ${VALID_OPENAPI_HANDLER});\n  }\n};\n`,
  },
] as const;
