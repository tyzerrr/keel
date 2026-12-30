import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import tsParser, { parse } from '@typescript-eslint/parser';
import { AST_TOKEN_TYPES, TSESLint } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import * as allowPattern from './allow-pattern.ts';
import * as ast from './ast.ts';
import * as dbHandle from './db-handle.ts';
import * as e2eSpec from './e2e-spec.ts';
import * as expression from './expression.ts';
import * as fakeTimers from './fake-timers.ts';
import * as fileTarget from './file-target.ts';
import * as globalObject from './global-object.ts';
import plugin, {
  configs,
  JS_SOURCE_EXTENSIONS,
  JSX_EXTENSION_GLOB,
  JSX_EXTENSIONS,
  rules,
  SOURCE_EXTENSION_GLOB,
  SOURCE_EXTENSIONS,
  TS_EXTENSION_GLOB,
  TS_SOURCE_EXTENSIONS,
} from './index.ts';
import * as invocation from './invocation.ts';
import * as origin from './origin.ts';
import * as reactName from './react-name.ts';

const currentDir = dirname(fileURLToPath(import.meta.url));
const rulesDir = join(currentDir, 'rules');

const listRuleFiles = (): readonly string[] =>
  readdirSync(rulesDir)
    .filter(
      (entry) =>
        entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.type.ts'),
    )
    .map((entry) => entry.replace(/\.ts$/, ''))
    .sort();

const SUPERSEDED_HELPER_NAMES: readonly string[] = [
  'climbExpressionWrappers',
  'unwrapCallee',
  'unwrapCalleeWrapper',
  'unwrapParentChain',
  'unwrapParentWrappers',
  'unwrapSatisfies',
  'unwrapTypeExpression',
  'unwrapTypeOnly',
  'unwrapTypeOnlyExpression',
  'unwrapTypeWrapper',
  'readDestructuredKeyForBinding',
  'readDestructuredKeyForIdentifier',
  'readDestructuredKeyName',
  'readPatternKeyName',
  'readPropertyKey',
  'readPropertyStaticKey',
  'resolveStaticStringValue',
  'INDIRECT_CALL_METHODS',
  'MAX_ALIAS_DEPTH',
  'ALLOW_SEGMENT',
  'SAFE_ALLOW_FILE_PATTERN',
  'matchesAllowFile',
  'matchesAllowPattern',
  'GLOBAL_OBJECTS',
  'isGlobalBuiltin',
  'isGlobalObjectExpr',
  'isModuleObject',
  'isModuleObjectDefinition',
  'isRequireOf',
  'isRequireOfNeverthrow',
  'isRequireOfPathModule',
  'readImportSource',
  'readRequireSource',
  'DECLARATION_FILE_PATTERN',
  'findNearestFunction',
  'isFunctionBoundary',
  'isFunctionNode',
  'readLastName',
  'COMPONENT_NAME_PATTERN',
  'COMPONENT_WRAPPERS',
  'CREATE_ELEMENT_CALLEES',
  'ELEMENT_FACTORIES',
  'HOOK_NAME_PATTERN',
  'UPPERCASE_INITIAL_PATTERN',
  'isVitestTimerObject',
  'readCallBaseName',
  'readEnclosingContainers',
  'readTimerEventOwner',
  'readVitestMethodName',
];

const SHARED_HELPER_NAMES: ReadonlySet<string> = new Set([
  ...[
    allowPattern,
    ast,
    dbHandle,
    e2eSpec,
    expression,
    fakeTimers,
    fileTarget,
    globalObject,
    invocation,
    origin,
    reactName,
  ].flatMap((module) => Object.keys(module)),
  ...SUPERSEDED_HELPER_NAMES,
]);

const SHARED_FILE_TARGET_PATTERN =
  /test\|spec|(?<![A-Za-z0-9_-])\\\.d\\\.|__qa|apps\\\/(?:api|web)\\\/src/;

const ALLOWED_LAYOUT_PATTERNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'api-directory-structure',
    new Set(['/^__qa\\/.+/', '/^(app|index|main|qa-main|openapi-print)\\.(test|spec)\\.ts$/']),
  ],
]);

const DECLARATION_KEYWORDS: ReadonlySet<string> = new Set(['const', 'let', 'function']);

const listReinventedHelpers = (
  source: string,
  allowedPatterns: ReadonlySet<string> = new Set(),
): readonly string[] => {
  const tokens =
    parse(source, { ecmaVersion: 2023, sourceType: 'module', tokens: true }).tokens ?? [];
  return tokens.flatMap((token, index) => {
    if (token.type === AST_TOKEN_TYPES.RegularExpression) {
      return !allowedPatterns.has(token.value) && SHARED_FILE_TARGET_PATTERN.test(token.value)
        ? [token.value]
        : [];
    }
    const isDeclaredName = DECLARATION_KEYWORDS.has(tokens[index - 1]?.value ?? '');
    return isDeclaredName && SHARED_HELPER_NAMES.has(token.value) ? [token.value] : [];
  });
};

const UNMIGRATED_RULES: readonly string[] = [
  'no-cloned-tx-context',
  'no-duplicate-keel-database',
  'no-naive-timestamp',
  'no-optional-openapi-body',
  'no-swallowed-result',
  'require-idempotency-header-in-mutating-fetch',
  'require-idempotency-key-in-app-mutation',
  'require-idempotency-store-in-app',
  'require-idempotency-unique-index',
  'require-keel-base-columns',
  'require-keel-database-client-in-repository',
  'require-read-transaction-for-paginated-read',
  'require-transaction-for-multi-write',
];

describe('共通基盤の再実装を防ぐラチェット', () => {
  it('共通の補助関数や対象ファイルの判定を自前で持つルールは、未移行の一覧と一致する', () => {
    const reinventingRules = listRuleFiles().filter(
      (name) =>
        listReinventedHelpers(
          readFileSync(join(rulesDir, `${name}.ts`), 'utf8'),
          ALLOWED_LAYOUT_PATTERNS.get(name),
        ).length > 0,
    );

    expect(reinventingRules).toEqual(UNMIGRATED_RULES);
  });

  it.each([
    ['const unwrapExpression = (node) => node;', ['unwrapExpression']],
    ['function traceOrigins() {}', ['traceOrigins']],
    ['export const create = () => { const readPatternKeyName = 1; };', ['readPatternKeyName']],
    ['const FILES = /\\.(?:test|spec)\\.ts$/;', ['/\\.(?:test|spec)\\.ts$/']],
    ['const FILES = /(?:^|\\/)apps\\/api\\/src\\/a/;', ['/(?:^|\\/)apps\\/api\\/src\\/a/']],
    ['const FILES = /(?:^|\\/)__qa\\//;', ['/(?:^|\\/)__qa\\//']],
    ['const FILES = /\\.(?:type|test|spec)\\.ts$/;', ['/\\.(?:type|test|spec)\\.ts$/']],
    ['const FILES = /\\.(test|spec)\\.ts$/;', ['/\\.(test|spec)\\.ts$/']],
    ['const FILES = /\\.d\\.[cm]?ts$/;', ['/\\.d\\.[cm]?ts$/']],
  ])('%s は再実装として検出される', (source, expected) => {
    expect(listReinventedHelpers(source)).toEqual(expected);
  });

  it('許可した配置の正規表現は、すべて対象のルールに実在する', () => {
    for (const [name, patterns] of ALLOWED_LAYOUT_PATTERNS) {
      expect(listReinventedHelpers(readFileSync(join(rulesDir, `${name}.ts`), 'utf8'))).toEqual([
        ...patterns,
      ]);
    }
  });

  it('許可した正規表現だけを除き、ほかの正規表現と補助関数の再実装は検出する', () => {
    expect(
      listReinventedHelpers(
        'const LAYOUT = /^__qa\\/.+/; const QA = /(?:^|\\/)__qa\\//; const traceOrigins = 1;',
        new Set(['/^__qa\\/.+/']),
      ),
    ).toEqual(['/(?:^|\\/)__qa\\//', 'traceOrigins']);
  });

  it('import した共通関数の利用や無関係な宣言は検出されない', () => {
    expect(
      listReinventedHelpers(
        "import { unwrapExpression } from '../expression.ts'; const target = unwrapExpression(node); const SEED = /seeds?/; const VITE_ENV = /^vite-env\\.d\\.ts$/;",
      ),
    ).toEqual([]);
  });
});

describe('@keel/eslint-plugin', () => {
  it('meta にパッケージ名とバージョンを持つ', () => {
    expect(plugin.meta).toEqual({
      name: '@keel/eslint-plugin',
      version: '0.1.0',
    });
  });

  it('src/rules 配下のすべてのルールモジュールが plugin.rules に登録されている', () => {
    const ruleModuleNames = listRuleFiles();
    const registeredRuleNames = Object.keys(plugin.rules).sort();

    expect(registeredRuleNames).toEqual(ruleModuleNames);
    expect(Object.keys(rules).sort()).toEqual(ruleModuleNames);
  });

  it('登録されたすべてのルールが少なくとも 1 つのプリセットに含まれている', () => {
    const recommendedKeys = new Set(Object.keys(configs.recommended.rules));
    const strictKeys = new Set(Object.keys(configs.strict.rules));

    for (const ruleName of Object.keys(plugin.rules)) {
      const fullName = `@keel/${ruleName}`;
      expect(recommendedKeys.has(fullName) || strictKeys.has(fullName)).toBe(true);
      expect(strictKeys.has(fullName)).toBe(true);
    }

    expect(recommendedKeys.size).toBe(49);
    expect(strictKeys.size).toBe(76);
  });

  it('recommended と strict は files 配列を共有せず、片方の変更が他方へ波及しない', () => {
    expect(configs.recommended.files).toEqual(configs.strict.files);
    expect(configs.recommended.files).not.toBe(configs.strict.files);
    expect(configs.recommended.linterOptions.reportUnusedDisableDirectives).toBe('error');
    expect(configs.strict.linterOptions.reportUnusedDisableDirectives).toBe('error');
  });

  it('プリセットのすべてのルールが error で有効化されている', () => {
    const severities = [
      ...Object.values(configs.recommended.rules),
      ...Object.values(configs.strict.rules),
    ];

    expect(severities).toHaveLength(125);
    for (const severity of severities) {
      expect(severity).toBe('error');
    }
  });

  it('プリセットではインラインの eslint-disable でルールを無効化できない', () => {
    const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
    const messages = linter.verify(
      '/* eslint-disable */\nexport const x: number = 1;\n',
      [configs.recommended],
      { filename: '/repo/apps/api/src/a.ts' },
    );

    expect(
      messages.some((message) => message.ruleId === '@keel/no-comments' && message.severity === 2),
    ).toBe(true);
  });

  it.each([
    ['a.ts', 'export const x: number = 1;\n'],
    ['a.tsx', 'export const View = (p: { n: number }) => <span>{p.n}</span>;\n'],
    ['a.mts', 'export const x: number = 1;\n'],
    ['a.cts', 'export const x: number = 1;\n'],
    ['a.js', 'export const x = 1;\n'],
    ['a.mjs', 'export const x = 1;\n'],
    ['a.cjs', 'module.exports = { x: 1 };\n'],
  ])('外部のパーサ設定なしで strict プリセット単体が %s を解析できる', (fileName, code) => {
    const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
    const messages = linter.verify(code, [configs.strict], {
      filename: `/repo/apps/api/src/domain/${fileName}`,
    });

    expect(messages).toEqual([]);
  });

  it('recommended プリセットを Linter に渡すとアプリ向けルール違反が報告される', () => {
    const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
    const messages = linter.verify(
      [
        '// stale comment',
        "import { db } from '../../db/client.js';",
        'db.delete(invoices);',
        "const col = timestamp('created_at');",
        "import { Button } from '@keel/ui';",
        "createFileRoute('/invoices')({});",
        'export const View = ({ d }: { d: Date }) => <button>{d.toLocaleDateString()}</button>;',
        'export const Save = ({ dynamicId }: { dynamicId: string }) => <Button testId={dynamicId}>Save</Button>;',
        'export const isInvoice = (x: unknown): x is object => typeof x === "object";',
        "export * from './invoice.js';",
        'export const readInvoice = (raw: unknown) => InvoiceSchema.parse(raw);',
        'export const port = (raw: { unwrapOr: (n: number) => number }) => raw.unwrapOr(3000);',
        "export const listRoute = createRoute({ method: 'get', path: apiPath, middleware: [requireRole(ROLES)] });",
        'export const isConflict = (error: { status: number }) => error.status === 409;',
        'export const List = ({ items }: { items: number[] }) => { items.push(1); return null; };',
        'const ThemeContext = createContext(null);',
        'export const Theme = ({ a }: { a: number }) => <ThemeContext value={{ a }} />;',
        'export const Reload = ({ qc }: { qc: QueryClient }) => { void qc.invalidateQueries(); return null; };',
      ].join('\n'),
      [
        {
          files: ['**/*.{ts,tsx}'],
          languageOptions: {
            parser: tsParser,
            ecmaVersion: 2023,
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
          },
        },
        configs.recommended,
      ],
      { filename: '/repo/apps/web/src/features/invoice/View.tsx' },
    );

    const ruleIds = new Set(messages.map((message) => message.ruleId));

    expect(ruleIds.has('@keel/no-comments')).toBe(true);
    expect(ruleIds.has('@keel/no-raw-db')).toBe(true);
    expect(ruleIds.has('@keel/no-physical-delete')).toBe(true);
    expect(ruleIds.has('@keel/no-naive-timestamp')).toBe(true);
    expect(ruleIds.has('@keel/no-raw-form-elements')).toBe(true);
    expect(ruleIds.has('@keel/no-raw-date-format')).toBe(true);
    expect(ruleIds.has('@keel/static-testid')).toBe(true);
    expect(ruleIds.has('@keel/static-route-metadata')).toBe(true);
    expect(ruleIds.has('@keel/no-handwritten-type-guards')).toBe(true);
    expect(ruleIds.has('@keel/no-export-all')).toBe(true);
    expect(ruleIds.has('@keel/no-zod-parse')).toBe(true);
    expect(ruleIds.has('@keel/no-swallowed-result')).toBe(true);
    expect(ruleIds.has('@keel/static-api-route')).toBe(true);
    expect(ruleIds.has('@keel/web-directory-structure')).toBe(true);
    expect(ruleIds.has('@keel/no-http-status-branching')).toBe(true);
    expect(ruleIds.has('@keel/no-react-data-mutation')).toBe(true);
    expect(ruleIds.has('@keel/no-unstable-context-value')).toBe(true);
    expect(ruleIds.has('@keel/no-query-cache-call-in-render')).toBe(true);
    expect(ruleIds.has('@keel/no-js-import-extension')).toBe(true);

    const apiStructureMessages = linter.verify('export const x = 1;\n', [configs.recommended], {
      filename: '/repo/apps/api/src/features/invoice/service.ts',
    });
    expect(
      apiStructureMessages.some((message) => message.ruleId === '@keel/api-directory-structure'),
    ).toBe(true);

    const ormRepoMessages = linter.verify(
      'export const createDrizzleClientRepository = () => ({});\n',
      [configs.recommended],
      {
        filename:
          '/repo/apps/api/src/adapter/infrastructure/db/repositories/drizzle-client-repository.ts',
      },
    );
    expect(
      ormRepoMessages.filter((message) => message.ruleId === '@keel/no-orm-name-in-db-repository'),
    ).toHaveLength(2);

    const qaEntrypointMessages = linter.verify(
      'export const start = () => 1;\n',
      [configs.recommended],
      { filename: '/repo/apps/api/src/qa-main.ts' },
    );
    expect(
      qaEntrypointMessages.some((message) => message.ruleId === '@keel/require-keel-env-guard'),
    ).toBe(true);

    const instanceofMessages = linter.verify(
      "import { ResultAsync } from 'neverthrow';\nexport const check = (v: unknown) => v instanceof ResultAsync;\n",
      [configs.recommended],
      { filename: '/repo/packages/runtime/src/qa-seed.ts' },
    );
    expect(
      instanceofMessages.some((message) => message.ruleId === '@keel/no-neverthrow-instanceof'),
    ).toBe(true);
  });

  it('strict プリセットを ESLint クラスに渡すと型分離と命名規約の違反も報告される', async () => {
    const eslint = new TSESLint.FlatESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ['**/*.{ts,tsx}'],
          languageOptions: {
            parser: tsParser,
            ecmaVersion: 2023,
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
          },
        },
        configs.strict,
      ],
    });

    const serviceResults = await eslint.lintText(
      'export type InvoiceId = string;\nexport const toInvoice = (id: InvoiceId) => ({ id });\nexport const parseInvoiceId = (raw: string) => raw;\nexport const closeInvoice = (dryRun: boolean) => dryRun;\nexport const stampInvoice = () => Date.now();\nexport default 1;\n',
      { filePath: '/repo/apps/api/src/features/invoice/service.ts' },
    );
    const serviceRuleIds = new Set(
      serviceResults.flatMap((result) => result.messages.map((message) => message.ruleId)),
    );

    expect(serviceRuleIds.has('@keel/types-in-type-files')).toBe(true);
    expect(serviceRuleIds.has('@keel/no-to-prefix-functions')).toBe(true);
    expect(serviceRuleIds.has('@keel/parse-returns-result')).toBe(true);
    expect(serviceRuleIds.has('@keel/no-boolean-positional-params')).toBe(true);
    expect(serviceRuleIds.has('@keel/no-ambient-inputs')).toBe(true);
    expect(serviceRuleIds.has('@keel/no-default-export')).toBe(true);
    expect(configs.recommended.rules).not.toHaveProperty('@keel/no-default-export');

    const typeFileResults = await eslint.lintText('export const helper = () => 1;\n', {
      filePath: '/repo/apps/api/src/features/invoice/service.type.ts',
    });
    const typeFileRuleIds = new Set(
      typeFileResults.flatMap((result) => result.messages.map((message) => message.ruleId)),
    );

    expect(typeFileRuleIds.has('@keel/no-functions-in-type-files')).toBe(true);

    const testFileResults = await eslint.lintText(
      "it('a', () => { expect(value).toBeTruthy(); expect(parseInvoice(raw).isErr()).toBe(true); });\n",
      { filePath: '/repo/apps/api/src/features/invoice/service.test.ts' },
    );
    const testFileMessages = testFileResults.flatMap((result) =>
      result.messages.filter((message) => message.ruleId === '@keel/no-weak-result-assertion'),
    );

    expect(testFileMessages).toHaveLength(2);
    expect(configs.recommended.rules).not.toHaveProperty('@keel/no-weak-result-assertion');

    const webEffectResults = await eslint.lintText(
      "import { fetchInvoices } from '../api';\nexport const load = () => fetchInvoices();\n",
      { filePath: '/repo/apps/web/src/features/invoices/components/InvoiceList.tsx' },
    );
    const webEffectRuleIds = new Set(
      webEffectResults.flatMap((result) => result.messages.map((message) => message.ruleId)),
    );

    expect(webEffectRuleIds.has('@keel/no-api-call-outside-query')).toBe(true);
    expect(configs.recommended.rules).not.toHaveProperty('@keel/no-api-call-outside-query');

    const webApiResults = await eslint.lintText(
      "import { ResultAsync } from 'neverthrow';\nexport const fetchInvoices = (): ResultAsync<Invoice, Error> => apiClient.get();\n",
      { filePath: '/repo/apps/web/src/features/invoices/api.ts' },
    );
    const webApiRuleIds = new Set(
      webApiResults.flatMap((result) => result.messages.map((message) => message.ruleId)),
    );

    expect(webApiRuleIds.has('@keel/no-untyped-web-api')).toBe(true);
    expect(configs.recommended.rules).not.toHaveProperty('@keel/no-untyped-web-api');
  });

  it.each([
    [
      'recommended',
      'require-keel-context',
      '/repo/apps/api/src/adapter/presentation/invoice/routes.ts',
      "import { OpenAPIHono } from '@hono/zod-openapi'; const app = new OpenAPIHono(); app.openapi(listRoute, (c) => c.json([]));",
    ],
    [
      'recommended',
      'no-zod-trim-after-check',
      '/repo/apps/api/src/domain/invoice.ts',
      "import { z } from 'zod'; export const Name = z.string().min(1).trim();",
    ],
    [
      'recommended',
      'no-unescaped-like-pattern',
      '/repo/apps/api/src/adapter/infrastructure/invoice-repository.ts',
      "import { like } from 'drizzle-orm'; export const run = (q: string) => like(col, `%${q}%`);",
    ],
    [
      'strict',
      'no-non-strict-zod-object',
      '/repo/apps/api/src/domain/invoice.type.ts',
      "import { z } from 'zod'; export const InvoiceSchema = z.object({ id: z.string() });",
    ],
    [
      'strict',
      'no-promise-in-usecase',
      '/repo/apps/api/src/usecase/interactors/create-invoice.ts',
      'export const execute = async () => 1;',
    ],
    [
      'recommended',
      'require-keel-base-columns',
      '/repo/apps/api/src/adapter/infrastructure/db/schema.ts',
      "import { pgTable, text } from 'drizzle-orm/pg-core'; export const invoices = pgTable('invoices', { title: text('title') });",
    ],
    [
      'recommended',
      'no-optional-openapi-body',
      '/repo/apps/api/src/adapter/presentation/routes/invoices.ts',
      "import { createRoute } from '@hono/zod-openapi'; export const a = createRoute({ method: 'post', path: '/api/invoices', request: { body: { content: { 'application/json': { schema: CreateInvoiceSchema } } } }, responses: {} });",
    ],
    [
      'recommended',
      'require-route-auth-middleware',
      '/repo/apps/api/src/adapter/presentation/routes/invoices.ts',
      "import { createRoute } from '@hono/zod-openapi'; export const listRoute = createRoute({ method: 'get', path: '/api/invoices', responses: {} });",
    ],
    [
      'recommended',
      'no-late-wildcard-middleware',
      '/repo/apps/api/src/app.ts',
      "export const createApp = () => { const app = createHono(); registerInvoiceRoutes(app); app.use('*', authMiddleware); return app; };",
    ],
    [
      'strict',
      'no-ambiguous-http-error-assertion',
      '/repo/apps/api/src/features/invoices/routes.test.ts',
      "import { expect, it } from 'vitest'; it('409 only', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); });",
    ],
    [
      'recommended',
      'static-seed-scenarios',
      '/repo/apps/api/src/__qa/seed.ts',
      "import { defineSeedScenarios } from '@keel/runtime'; const register = defineSeedScenarios; export const registry = register(handlers);",
    ],
    [
      'recommended',
      'no-unparameterized-sql',
      '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts',
      "export const run = () => db.execute('SELECT * FROM invoices');",
    ],
    [
      'recommended',
      'no-handwritten-ddl-in-tests',
      '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.test.ts',
      "export const setup = () => client.exec('CREATE TABLE invoices (id uuid primary key)');",
    ],
    [
      'recommended',
      'require-idempotency-key',
      '/repo/apps/api/src/adapter/presentation/routes/invoices.ts',
      "import { createRoute } from '@hono/zod-openapi'; import { requireRole } from '@keel/runtime/http'; export const createInvoice = createRoute({ method: 'post', path: '/api/invoices', middleware: [requireRole(['admin'])], responses: {} });",
    ],
    [
      'recommended',
      'require-transaction-for-multi-write',
      '/repo/apps/api/src/usecase/interactors/invoice-interactor.ts',
      'export const run = (container, ctx, input) => container.invoiceRepo.insert(ctx, input).andThen(() => container.itemRepo.insert(ctx, input));',
    ],
    [
      'recommended',
      'no-cloned-tx-context',
      '/repo/apps/api/src/usecase/interactors/invoice-interactor.ts',
      'export const run = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.invoiceRepo.insert({ ...txCtx }, input));',
    ],
    [
      'recommended',
      'no-transaction-outside-usecase',
      '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts',
      'export const run = (db, ctx) => db.readWriteTransaction(ctx, (txCtx) => txCtx);',
    ],
    [
      'recommended',
      'require-idempotency-unique-index',
      '/repo/apps/api/src/adapter/infrastructure/db/schema.ts',
      "import { keelIdempotencyColumns } from '@keel/runtime/table'; import { pgTable } from 'drizzle-orm/pg-core'; export const t = pgTable('t', { ...keelIdempotencyColumns() });",
    ],
    [
      'recommended',
      'require-keel-database-client-in-repository',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      "import type { ScopedRepoDb } from '@keel/runtime'; export type Db = ScopedRepoDb;",
    ],
    [
      'recommended',
      'no-duplicate-keel-database',
      '/repo/apps/api/src/adapter/di/container.ts',
      "import { createKeelDatabase } from '@keel/runtime'; export const make = (rawDb) => ({ a: createKeelDatabase(rawDb), b: createKeelDatabase(rawDb) });",
    ],
    [
      'recommended',
      'require-read-transaction-for-paginated-read',
      '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      'export const listClients = (container, ctx, query) => container.clientRepository.list(ctx, query).andThen(() => container.clientRepository.count(ctx, query));',
    ],
    [
      'recommended',
      'no-parallel-queries-in-transaction',
      '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      "import { ResultAsync } from 'neverthrow'; export const run = (container, ctx, a, b) => container.db.readOnlyTransaction(ctx, (txCtx) => ResultAsync.combine([a, b]));",
    ],
    [
      'strict',
      'require-idempotency-store-in-app',
      '/repo/apps/api/src/app.ts',
      "import { createKeelApp } from '@keel/runtime/http'; export const createApp = () => createKeelApp({});",
    ],
    [
      'strict',
      'no-real-time-wait-in-tests',
      '/repo/apps/api/src/app.test.ts',
      'await new Promise((resolve) => setTimeout(resolve, 50));',
    ],
    [
      'strict',
      'no-blind-async-wait-in-tests',
      '/repo/apps/api/src/app.test.ts',
      'await Promise.resolve();',
    ],
    [
      'recommended',
      'require-idempotency-header-in-mutating-fetch',
      '/repo/apps/web/src/features/clients/api.ts',
      "import { apiFetch } from '../../shared/api-client.ts'; export const create = () => apiFetch('/api/clients', Schema, { method: 'POST' });",
    ],
    [
      'recommended',
      'require-idempotency-key-in-app-mutation',
      '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      "import { useAppMutation } from '@keel/ui'; export const useMut = () => useAppMutation({ mutationFn: (p) => createClient(p) });",
    ],
    [
      'recommended',
      'no-reexport-guarded-api',
      '/repo/packages/shared/src/index.ts',
      "export { createRoute } from '@hono/zod-openapi';",
    ],
    [
      'recommended',
      'require-relative-import-extension',
      '/repo/packages/ui/src/invoice.ts',
      "import { a } from './a.type';",
    ],
    [
      'strict',
      'no-same-type-positional-params',
      '/repo/packages/runtime/src/cookie.ts',
      'export const writeCookie = (name: string, value: string) => name;',
    ],
    [
      'strict',
      'no-repeated-empty-count-in-e2e',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { expect, test } from '../fixtures.ts'; test('t', async ({ page }) => { await expect(page.getByTestId('clients.table.row')).toHaveCount(0); await expect(page.getByTestId('clients.table.row')).toHaveCount(0); });",
    ],
    [
      'strict',
      'no-implicit-partial-search-in-e2e',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { expect, test } from '../fixtures.ts'; test('t', async ({ page }) => { await page.getByTestId('clients.search-input').fill('甲商事'); await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝'); });",
    ],
    [
      'strict',
      'require-count-before-read-all-in-e2e',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { expect, test } from '../fixtures.ts'; test('t', async ({ page }) => { await page.getByTestId('clients.table.row').allTextContents(); });",
    ],
    [
      'recommended',
      'static-qa-test-title',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { test } from '../fixtures.ts'; test('取引先を登録できる', async () => {});",
    ],
    [
      'recommended',
      'require-qa-reset-in-qa-spec',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { test } from '../fixtures.ts'; test('[QA-clients.list-H01][A1] t', async ({ page }) => { await page.goto('/clients/'); });",
    ],
    [
      'strict',
      'no-inconsistent-idempotency-key-in-e2e',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { test } from '../fixtures.ts'; test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => { const key = qa.newIdempotencyKey(); await qa.apiRequest('POST', path, { idempotencyKey: key }); });",
    ],
    [
      'strict',
      'require-state-check-after-idempotent-write-in-e2e',
      '/repo/e2e/qa/clients.list.qa.spec.ts',
      "import { test } from '../fixtures.ts'; test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => { await qa.apiRequest('POST', path, { data }); });",
    ],
    [
      'strict',
      'no-raw-route-registration',
      '/repo/apps/api/src/app.ts',
      "import { createKeelApp } from '@keel/runtime/http'; createKeelApp({ reportInternalError }).get('/api/x', handler);",
    ],
    [
      'strict',
      'no-stateful-regexp-test',
      '/repo/packages/runtime/src/invoice.ts',
      'export const isInvoiceNumber = (text: string): boolean => /^INV-/g.test(text);',
    ],
    [
      'strict',
      'no-dynamic-env-lookup',
      '/repo/packages/cli/src/runner.ts',
      'export const readEnv = (env: NodeJS.ProcessEnv, key: string) => env[key];',
    ],
    [
      'strict',
      'no-wide-record-lookup',
      '/repo/packages/cli/src/cli.ts',
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' }; export const read = (status: string) => LABELS[status];",
    ],
  ])('%s プリセット単体で %s の違反が報告される', (presetName, ruleName, filename, code) => {
    const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
    const preset = presetName === 'recommended' ? configs.recommended : configs.strict;
    const messages = linter.verify(code, [preset], { filename });

    expect(messages.some((message) => message.ruleId === `@keel/${ruleName}`)).toBe(true);
    if (presetName === 'strict') {
      expect(configs.recommended.rules).not.toHaveProperty(`@keel/${ruleName}`);
    }
  });

  it('対象拡張子の一覧と glob 定数を単一の定義元として公開している', () => {
    expect(TS_SOURCE_EXTENSIONS).toEqual(['ts', 'tsx', 'mts', 'cts']);
    expect(JS_SOURCE_EXTENSIONS).toEqual(['js', 'jsx', 'mjs', 'cjs']);
    expect(SOURCE_EXTENSIONS).toEqual(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']);
    expect(JSX_EXTENSIONS).toEqual(['tsx', 'jsx']);
    expect(TS_EXTENSION_GLOB).toBe('{ts,tsx,mts,cts}');
    expect(JSX_EXTENSION_GLOB).toBe('{tsx,jsx}');
    expect(SOURCE_EXTENSION_GLOB).toBe('{ts,tsx,mts,cts,js,jsx,mjs,cjs}');
    expect(configs.recommended.files).toEqual([`**/*.${SOURCE_EXTENSION_GLOB}`]);
    expect(configs.strict.files).toEqual([`**/*.${SOURCE_EXTENSION_GLOB}`]);
  });
});
