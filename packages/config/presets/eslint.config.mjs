import keelPlugin from '@keel/eslint-plugin';
import { defineConfig } from 'eslint/config';
import functional from 'eslint-plugin-functional';
import playwright from 'eslint-plugin-playwright';
import tseslint from 'typescript-eslint';

const resultOnlySyntax = [
  {
    selector: 'FunctionDeclaration[generator=true], FunctionExpression[generator=true]',
    message: 'ジェネレータ関数は使わず、Result は andThen / map でつないでください。',
  },
  {
    selector: 'YieldExpression',
    message: 'yield は使わず、Result は andThen / map でつないでください。',
  },
];

const typeSafetySyntax = [
  {
    selector: 'TSEnumDeclaration',
    message:
      "enum はランタイムコードを生成し値と型の対応が崩れやすいため禁止です。z.enum([...]) か文字列リテラルのユニオン型 (type Role = 'admin' | 'viewer') を使ってください。",
  },
  {
    selector: 'TSModuleDeclaration',
    message:
      'namespace / module / declare global は宣言マージやグローバル名前空間の汚染を招くため禁止です。ES Modules の import / export で公開範囲を明示してください。',
  },
  {
    selector:
      "CallExpression[callee.object.name='z']:matches([callee.property.name='any'], [callee.property.value='any'])",
    message: 'z.any() は型検証を無効化するため禁止です。具体的なスキーマか z.unknown() を使ってください。',
  },
  {
    selector:
      "CallExpression:matches([callee.property.name='passthrough'], [callee.property.value='passthrough'])",
    message: '.passthrough() は未知のキーを素通しするため禁止です。.strict() を使ってください。',
  },
];

const brandedPropertySyntax = {
  selector:
    'TSPropertySignature TSStringKeyword, TSPropertySignature TSNumberKeyword, TSPropertySignature TSBigIntKeyword',
  message:
    'プロパティにプリミティブ型を直接使わず、zod の .brand() でブランド化した型を使ってください。',
};

const safeTryImportPath = {
  name: 'neverthrow',
  importNames: ['safeTry'],
  message: 'safeTry は使わず、Result は andThen / map でつないでください。',
};

const unsafeUnwrapProperties = [
  {
    property: '_unsafeUnwrap',
    message: 'Result を無理に取り出さず、map / andThen / match で扱ってください。',
  },
  {
    property: '_unsafeUnwrapErr',
    message: 'Result を無理に取り出さず、map / andThen / match で扱ってください。',
  },
];

const sourceExtensions = '{ts,tsx,mts,cts,js,mjs,cjs}';
const testExtensions = '{test,spec}.{ts,tsx,mts,cts}';
const typeExtensions = 'type.{ts,tsx,mts,cts}';

const e2eFiles = [`e2e/**/*.${sourceExtensions}`];
const e2eTestFiles = [`e2e/**/*.${testExtensions}`];
const e2eTypeFiles = [`e2e/**/*.${typeExtensions}`];
const e2eFixtureFiles = ['e2e/fixtures.{ts,tsx,mts,cts}'];

const appFiles = [`apps/**/*.${sourceExtensions}`];
const appTestFiles = [`apps/**/*.${testExtensions}`];
const appTypeFiles = [`apps/**/*.${typeExtensions}`];
const qaExemptAppFiles = [
  `apps/api/src/__qa/**/*.${sourceExtensions}`,
  `apps/**/qa-main.${sourceExtensions}`,
  `apps/**/qa-auth*.${sourceExtensions}`,
  `apps/**/qa-auth/**/*.${sourceExtensions}`,
];
const qaExemptAppTypeFiles = [
  `apps/api/src/__qa/**/*.${typeExtensions}`,
  `apps/**/qa-auth*.${typeExtensions}`,
  `apps/**/qa-auth/**/*.${typeExtensions}`,
];

const apiSourceFiles = [`apps/api/src/**/*.${sourceExtensions}`];
const apiRouteTypeFiles = [`apps/api/src/adapter/presentation/routes/**/*.${typeExtensions}`];
const apiRouteQaExemptTypeFiles = [
  `apps/api/src/adapter/presentation/routes/**/qa-auth*.${typeExtensions}`,
  `apps/api/src/adapter/presentation/routes/**/qa-auth/**/*.${typeExtensions}`,
];

const webFiles = [`apps/web/**/*.${sourceExtensions}`];
const webTestFiles = [`apps/web/**/*.${testExtensions}`];
const webApiClientFiles = ['apps/web/src/shared/api-client.ts'];
const webFetchAllowedFiles = [...webApiClientFiles, ...webTestFiles];

const webSourceFiles = [`apps/web/src/**/*.${sourceExtensions}`];
const webSourceTestFiles = [`apps/web/src/**/*.{test,spec}.${sourceExtensions}`];
const webSourceTypeFiles = [`apps/web/src/**/*.${typeExtensions}`];
const webSourceQaExemptFiles = [
  `apps/web/src/**/qa-main.${sourceExtensions}`,
  `apps/web/src/**/qa-auth*.${sourceExtensions}`,
  `apps/web/src/**/qa-auth/**/*.${sourceExtensions}`,
];
const webSourceQaExemptTypeFiles = [
  `apps/web/src/**/qa-auth*.${typeExtensions}`,
  `apps/web/src/**/qa-auth/**/*.${typeExtensions}`,
];
const webSourceApiClientFiles = [`apps/web/src/shared/api-client.${sourceExtensions}`];

const playwrightRules = {
  'playwright/no-skipped-test': 'error',
  'playwright/no-focused-test': 'error',
  'playwright/no-conditional-expect': 'error',
  'playwright/no-conditional-in-test': 'error',
  'playwright/expect-expect': ['error', { assertFunctionNames: ['expect', 'expectResponse'] }],
  'playwright/no-wait-for-timeout': 'error',
  'playwright/no-force-option': 'error',
  'playwright/valid-expect': 'error',
  'playwright/prefer-web-first-assertions': 'error',
  'playwright/missing-playwright-await': 'error',
  'playwright/no-networkidle': 'error',
  'playwright/no-page-pause': 'error',
};

const e2eEscapeHatches = [
  ['test', 'fail', 'test.fail は失敗を成功扱いにするため禁止です。不具合は修正してください。'],
  ['test', 'fixme', 'test.fixme はテストを無効化するため禁止です。'],
  ['test', 'skip', 'test.skip はテストを無効化するため禁止です。'],
  ['expect', 'soft', 'expect.soft は失敗を握りつぶすため禁止です。expect を使ってください。'],
  ['page', 'route', 'page.route による通信の差し替えは禁止です。実 API に対して検証してください。'],
  ['context', 'route', 'context.route による通信の差し替えは禁止です。実 API に対して検証してください。'],
  [
    'browser',
    'newContext',
    'browser.newContext は QA セッションを迂回するため禁止です。fixtures の newSession を使ってください。',
  ],
  ['testInfo', 'skip', 'testInfo.skip はテストを無効化するため禁止です。'],
  ['testInfo', 'fail', 'testInfo.fail は失敗を成功扱いにするため禁止です。'],
];

const e2eRestrictedProperties = e2eEscapeHatches.map(([object, property, message]) => ({
  object,
  property,
  message,
}));

const expectResponseCall =
  ":matches(CallExpression[callee.type='Identifier'][callee.name='expectResponse'], CallExpression[callee.type='MemberExpression']:matches([callee.property.name='expectResponse'], [callee.property.value='expectResponse']))";
const expectResponseRule = `${expectResponseCall} > ObjectExpression`;
const expectResponseMessage =
  'expectResponse には method / route / status / code / count を静的なリテラルで直接記述したオブジェクトリテラルを渡してください。';

const e2eSyntax = [
  ...e2eEscapeHatches.map(([object, property, message]) => ({
    selector: `MemberExpression[computed=true][object.name='${object}'][property.value='${property}']`,
    message,
  })),
  ...e2eEscapeHatches.map(([object, property, message]) => ({
    selector: `VariableDeclarator[init.name='${object}'] > ObjectPattern > Property:matches([key.name='${property}'], [key.value='${property}'])`,
    message,
  })),
  {
    selector: `${expectResponseCall}[arguments.0.type!='ObjectExpression']`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > SpreadElement`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property[computed=true]`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property:matches([key.name=/^(method|route|status|code)$/], [key.value=/^(method|route|status|code)$/])[value.type!='Literal']`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property:matches([key.name='count'], [key.value='count'])[value.type!='ObjectExpression']`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property:matches([key.name='count'], [key.value='count']) > ObjectExpression > :matches(SpreadElement, Property[computed=true], Property[value.type!='Literal'])`,
    message: expectResponseMessage,
  },
  {
    selector: 'Literal[value=/127\\.0\\.0\\.1|localhost:\\d+/i]',
    message:
      'ホストやポートをハードコードせず、Playwright の baseURL からの相対パスを使ってください。',
  },
  {
    selector: 'TemplateElement[value.raw=/127\\.0\\.0\\.1|localhost:\\d+/i]',
    message:
      'ホストやポートをハードコードせず、Playwright の baseURL からの相対パスを使ってください。',
  },
];

const appRestrictedProperties = [
  {
    property: 'KEEL_ENV',
    message:
      'アプリコードで KEEL_ENV を参照して QA 時だけ挙動を変えることは禁止です。依存の差し替えは qa-main で行ってください。',
  },
  {
    object: 'navigator',
    property: 'webdriver',
    message: 'navigator.webdriver で自動テストを検知して挙動を変えることは禁止です。',
  },
];

const queryHookPattern =
  '/^(useQuery|useSuspenseQuery|useInfiniteQuery|useSuspenseInfiniteQuery|useMutation|queryOptions|infiniteQueryOptions|mutationOptions)$/';

const appSyntax = [
  {
    selector: `CallExpression:matches([callee.type='Identifier'][callee.name=${queryHookPattern}], [callee.type='MemberExpression']:matches([callee.property.name=${queryHookPattern}], [callee.property.value=${queryHookPattern}])) > ObjectExpression > Property:matches([key.name='retry'], [key.value='retry'])`,
    message:
      'useQuery / useMutation で retry を個別に上書きせず、@keel/ui の createKeelQueryClient の既定のリトライ方針に従ってください。',
  },
  {
    selector: "ObjectPattern > Property:matches([key.name='KEEL_ENV'], [key.value='KEEL_ENV'])",
    message: 'KEEL_ENV を分割代入で取り出して QA 時だけ挙動を変えることは禁止です。',
  },
  {
    selector: "MemberExpression[computed=true][property.value='KEEL_ENV']",
    message: 'KEEL_ENV をブラケット記法で参照して QA 時だけ挙動を変えることは禁止です。',
  },
  {
    selector:
      "MemberExpression:matches([computed=true][property.value='webdriver'], [property.name='webdriver'][object.property.name='navigator'])",
    message: 'navigator.webdriver で自動テストを検知して挙動を変えることは禁止です。',
  },
  {
    selector:
      "VariableDeclarator[init.name='navigator'] > ObjectPattern > Property[key.name='webdriver']",
    message: 'navigator.webdriver で自動テストを検知して挙動を変えることは禁止です。',
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left:matches([object.name='console'], [object.property.name='console'], [object.property.value='console'])",
    message: 'console を上書きしてエラー検知を握りつぶすことは禁止です。',
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left:matches([property.name='onerror'], [property.value='onerror'])",
    message: 'onerror を上書きしてエラー検知を握りつぶすことは禁止です。',
  },
  {
    selector: "AssignmentExpression > Identifier.left[name='onerror']",
    message: 'onerror を上書きしてエラー検知を握りつぶすことは禁止です。',
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.object.name=/^(app|api|router)$/]:matches([callee.property.name=/^(get|post|put|patch|delete)$/], [callee.property.value=/^(get|post|put|patch|delete)$/])",
    message:
      'Hono の app.get などで直接ルートを登録せず、createRoute と app.openapi で OpenAPI に登録してください。',
  },
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'dangerouslySetInnerHTML は XSS の原因になるため禁止です。文字列は JSX の子要素として描画してください。',
  },
  {
    selector:
      "Property:matches([key.name='dangerouslySetInnerHTML'], [key.value='dangerouslySetInnerHTML'])",
    message: 'dangerouslySetInnerHTML は XSS の原因になるため禁止です。文字列は JSX の子要素として描画してください。',
  },
  {
    selector:
      'AssignmentExpression > MemberExpression.left:matches([property.name=/^(innerHTML|outerHTML)$/], [property.value=/^(innerHTML|outerHTML)$/])',
    message: 'innerHTML / outerHTML への代入は XSS の原因になるため禁止です。textContent か JSX を使ってください。',
  },
  {
    selector:
      "CallExpression[callee.object.name='Object'][callee.property.name='assign'] > ObjectExpression > Property:matches([key.name=/^(innerHTML|outerHTML)$/], [key.value=/^(innerHTML|outerHTML)$/])",
    message: 'innerHTML / outerHTML への代入は XSS の原因になるため禁止です。textContent か JSX を使ってください。',
  },
  {
    selector:
      "MemberExpression:matches([property.name='insertAdjacentHTML'], [property.value='insertAdjacentHTML'])",
    message: 'insertAdjacentHTML は XSS の原因になるため禁止です。JSX で描画してください。',
  },
  {
    selector:
      "CallExpression:matches([callee.object.name='document'], [callee.object.property.name=/^(document|ownerDocument|contentDocument)$/], [callee.object.property.value=/^(document|ownerDocument|contentDocument)$/]):matches([callee.property.name=/^(write|writeln)$/], [callee.property.value=/^(write|writeln)$/])",
    message: 'document.write / document.writeln は XSS の原因になるため禁止です。JSX で描画してください。',
  },
  {
    selector: 'Literal[value=/^[\\s\\u0000-\\u001f]*javascript:/i]',
    message: 'javascript: URL は XSS の原因になるため禁止です。イベントハンドラかルーターのリンクを使ってください。',
  },
  {
    selector: 'TemplateElement[value.raw=/^[\\s\\u0000-\\u001f]*javascript:/i]',
    message: 'javascript: URL は XSS の原因になるため禁止です。イベントハンドラかルーターのリンクを使ってください。',
  },
];

const queryClientMessage =
  'QueryClient を直接生成せず、@keel/ui の createKeelQueryClient を使ってください。';
const queryClientPaths = ['@tanstack/react-query', '@tanstack/query-core'].map((name) => ({
  name,
  importNames: ['QueryClient'],
  message: queryClientMessage,
}));
const honoImportMessage =
  'apps/api では hono を直接 import せず、@keel/runtime/http の KeelContext / newKeelContext / createKeelApp / requireRole / publicRoute を使ってください。';
const apiRestrictedImports = [
  'error',
  {
    paths: [
      safeTryImportPath,
      ...queryClientPaths,
      {
        name: '@hono/zod-openapi',
        importNames: ['OpenAPIHono'],
        message:
          'OpenAPIHono を直接生成せず、@keel/runtime/http の createKeelApp / KeelApp を使ってください。',
      },
    ],
    patterns: [{ regex: '^hono(/|$)', message: honoImportMessage }],
  },
];
const mutationMessage =
  'useMutation / mutationOptions / MutationObserver を直接使わず、@keel/ui の useAppMutation を使ってください。';

const webRuntimeMessage =
  '@keel/runtime のルート・/http・/table はサーバー専用 (drizzle-orm / pg / hono を含む) です。web ではブラウザで安全な @keel/runtime/auth-context・@keel/runtime/http-error・@keel/runtime/pagination だけを使ってください。';

const newWebRestrictedImports = (keelUiPaths) => [
  'error',
  {
    paths: [
      safeTryImportPath,
      {
        name: '@tanstack/react-query',
        importNames: ['QueryClient'],
        message: queryClientMessage,
      },
      {
        name: '@tanstack/react-query',
        importNames: ['useMutation', 'mutationOptions'],
        message: mutationMessage,
      },
      {
        name: '@tanstack/query-core',
        importNames: ['QueryClient'],
        message: queryClientMessage,
      },
      {
        name: '@tanstack/query-core',
        importNames: ['MutationObserver'],
        message: mutationMessage,
      },
      ...['@keel/runtime', '@keel/runtime/http', '@keel/runtime/table'].map((name) => ({
        name,
        message: webRuntimeMessage,
      })),
      ...keelUiPaths,
    ],
    patterns: [
      {
        group: ['node:*'],
        message: 'web はブラウザで動くため Node.js の組み込みモジュールを import できません。',
      },
      {
        regex: '^(drizzle-orm|pg|hono)(/|$)|^@hono/',
        message:
          'web からサーバー専用パッケージ (drizzle-orm / pg / hono) を import できません。API は features/*/api.ts 経由で呼んでください。',
      },
    ],
  },
];

const webApiInternalImportPath = {
  name: '@keel/ui',
  importNames: ['newNetworkError', 'parseApiError', 'parseApiResponse'],
  message:
    'API エラーやレスポンスを画面側で組み立てず、shared/api-client.ts が返す Result を使ってください。',
};

const webFetchGlobals = [
  {
    name: 'fetch',
    message: 'fetch を直接呼ばず、shared/api-client.ts と features/*/api.ts を経由してください。',
  },
  {
    name: 'XMLHttpRequest',
    message:
      'XMLHttpRequest を直接使わず、shared/api-client.ts と features/*/api.ts を経由してください。',
  },
];

const webFetchProperties = [
  ...['window', 'globalThis', 'self'].flatMap((object) => [
    {
      object,
      property: 'fetch',
      message: 'fetch を直接呼ばず、shared/api-client.ts と features/*/api.ts を経由してください。',
    },
    {
      object,
      property: 'XMLHttpRequest',
      message:
        'XMLHttpRequest を直接使わず、shared/api-client.ts と features/*/api.ts を経由してください。',
    },
  ]),
  {
    object: 'navigator',
    property: 'sendBeacon',
    message:
      'navigator.sendBeacon を直接使わず、shared/api-client.ts と features/*/api.ts を経由してください。',
  },
];

const qaLiteralPattern = '/(^|[^a-z0-9_-])(x-keel-|keel_qa_|tenant-[a-z]($|[^a-z0-9_-]))/i';

const appQaLiteralSyntax = [
  {
    selector: `Literal[value=${qaLiteralPattern}]`,
    message:
      'QA 用のヘッダ・Cookie・テナント固定値は __qa / qa-main / 認証アダプタ以外で使用しないでください。',
  },
  {
    selector: `TemplateElement[value.raw=${qaLiteralPattern}]`,
    message:
      'QA 用のヘッダ・Cookie・テナント固定値は __qa / qa-main / 認証アダプタ以外で使用しないでください。',
  },
];

const webTestIdMessage =
  'data-testid は Feature Map と E2E の静的解析のため、ドット区切りの文字列リテラル（例: data-testid="shell.nav-home"）で直接書いてください。操作系 UI は @keel/ui コンポーネントの testId prop を使ってください。';
const webTestIdAttribute = 'JSXAttribute[name.name=/^data-testid$/i]';

const typeWrapperSelector =
  ':matches(TSAsExpression, TSSatisfiesExpression, TSTypeAssertion, TSNonNullExpression)';
const wrappedObjectPaths = (prefix) => [
  `${prefix} > ObjectExpression`,
  `${prefix} > ${typeWrapperSelector} > ObjectExpression`,
  `${prefix} > ${typeWrapperSelector} > ${typeWrapperSelector} > ObjectExpression`,
];
const webTestIdSpreadProperty = 'Property[key.value=/^data-testid$/i]';
const webTestIdSpreadDepth0 = wrappedObjectPaths('JSXSpreadAttribute');
const webTestIdSpreadDepth1 = webTestIdSpreadDepth0.flatMap((path) =>
  wrappedObjectPaths(`${path} > SpreadElement`),
);
const webTestIdSpreadDepth2 = webTestIdSpreadDepth1.flatMap((path) =>
  wrappedObjectPaths(`${path} > SpreadElement`),
);
const webTestIdSpreadSelector = [
  ...webTestIdSpreadDepth0,
  ...webTestIdSpreadDepth1,
  ...webTestIdSpreadDepth2,
]
  .map((path) => `${path} > ${webTestIdSpreadProperty}`)
  .join(', ');

const webTestIdSyntax = [
  {
    selector: `${webTestIdAttribute}[value.type!='Literal']`,
    message: webTestIdMessage,
  },
  {
    selector: `${webTestIdAttribute} > Literal[value!=/^[^\\s.]+(?:\\.[^\\s.]+)+$/]`,
    message: webTestIdMessage,
  },
  {
    selector: webTestIdSpreadSelector,
    message: webTestIdMessage,
  },
];

const newApiErrorKindProperty = (kindPattern) =>
  `Property:matches([computed=false][key.name='kind'], [key.value='kind']):matches([value.value=${kindPattern}], [value.expression.value=${kindPattern}], [value.type='TemplateLiteral'][value.expressions.length=0][value.quasis.0.value.cooked=${kindPattern}], [value.expression.type='TemplateLiteral'][value.expression.expressions.length=0][value.expression.quasis.0.value.cooked=${kindPattern}])`;
const apiErrorFieldPattern = '/^(status|code|message|cause|fieldErrors|retryable)$/';
const webApiErrorMessage =
  '画面側で ApiError を手組みしないでください。shared/api-client.ts が返す Result を使い、前提条件が揃わないクエリは skipToken で無効化してください。';

const webApiErrorSyntax = [
  {
    selector: `ObjectExpression:has(> ${newApiErrorKindProperty('/^NetworkError$/')})`,
    message: webApiErrorMessage,
  },
  {
    selector: `ObjectExpression:has(> ${newApiErrorKindProperty('/^(UnexpectedResponse|ApiError)$/')}):has(> :matches(SpreadElement, Property[computed=false][key.name=${apiErrorFieldPattern}], Property[key.value=${apiErrorFieldPattern}]))`,
    message: webApiErrorMessage,
  },
];

const zCoerceMessage =
  'z.coerce は空文字や null を黙って 0 に変換するため、ルートの型ファイルでは禁止です。クエリパラメータの整数は @keel/runtime の newIntegerQueryParamSchema を使ってください。';
const zCoerceSyntax = [
  {
    selector:
      "MemberExpression:matches([computed=false][property.name='coerce'], [computed=true][property.value='coerce'])",
    message: zCoerceMessage,
  },
  {
    selector:
      "VariableDeclarator > ObjectPattern > Property:matches([key.name='coerce'], [key.value='coerce'])",
    message: zCoerceMessage,
  },
  {
    selector: "ImportDeclaration[source.value=/^zod/] > ImportSpecifier[imported.name='coerce']",
    message: zCoerceMessage,
  },
];

const newRestrictedSyntax = (...groups) => ['error', ...resultOnlySyntax, ...typeSafetySyntax, ...groups.flat()];

const newAppRestrictedSyntaxConfigs = ({
  files,
  typeFiles,
  qaExemptFiles,
  qaExemptTypeFiles,
  ignores,
  syntax,
}) => [
  {
    files,
    ignores: [...ignores, ...qaExemptFiles],
    rules: {
      'no-restricted-syntax': newRestrictedSyntax(appSyntax, appQaLiteralSyntax, syntax),
    },
  },
  {
    files: qaExemptFiles,
    ignores,
    rules: {
      'no-restricted-syntax': newRestrictedSyntax(appSyntax, syntax),
    },
  },
  {
    files: typeFiles,
    ignores: [...ignores, ...qaExemptTypeFiles],
    rules: {
      'no-restricted-syntax': newRestrictedSyntax(appSyntax, appQaLiteralSyntax, [
        brandedPropertySyntax,
      ], syntax),
    },
  },
  {
    files: qaExemptTypeFiles,
    ignores,
    rules: {
      'no-restricted-syntax': newRestrictedSyntax(appSyntax, [brandedPropertySyntax], syntax),
    },
  },
];

const defaultIgnores = [
  '**/node_modules/**',
  '**/dist/**',
  '**/routeTree.gen.ts',
  '**/playwright-report/**',
  '**/test-results/**',
  '*.config.*',
  'apps/*/*.config.*',
  'packages/*/*.config.*',
  '**/docs/**',
];

export const newKeelEslintConfig = (extraIgnores = []) =>
  defineConfig(
    {
      ignores: [...defaultIgnores, ...extraIgnores],
    },
    keelPlugin.configs.strict,
    {
      files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
      languageOptions: {
        parser: tseslint.parser,
        sourceType: 'module',
      },
      plugins: {
        '@typescript-eslint': tseslint.plugin,
        functional,
      },
      rules: {
        'functional/no-classes': 'error',
        'functional/no-this-expressions': 'error',
        'functional/no-throw-statements': 'error',
        'functional/no-try-statements': 'error',
        'functional/no-promise-reject': 'error',
        '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
        '@typescript-eslint/no-non-null-assertion': 'error',
        '@typescript-eslint/method-signature-style': ['error', 'property'],
        '@typescript-eslint/no-empty-object-type': 'error',
        '@typescript-eslint/no-wrapper-object-types': 'error',
        '@typescript-eslint/no-unsafe-function-type': 'error',
        'prefer-const': 'error',
        'no-restricted-syntax': ['error', ...resultOnlySyntax, ...typeSafetySyntax],
        'no-restricted-imports': ['error', { paths: [safeTryImportPath] }],
        'no-restricted-properties': ['error', ...unsafeUnwrapProperties],
      },
    },
    {
      files: ['**/*.tsx'],
      languageOptions: {
        parserOptions: {
          ecmaFeatures: { jsx: true },
        },
      },
    },
    {
      files: ['**/*.type.{ts,tsx,mts,cts}'],
      rules: {
        'no-restricted-syntax': ['error', ...resultOnlySyntax, ...typeSafetySyntax, brandedPropertySyntax],
      },
    },
    {
      files: ['**/*.{test,spec}.{ts,tsx,mts,cts}'],
      rules: {
        'functional/no-throw-statements': 'off',
        'no-restricted-properties': 'off',
      },
    },
    {
      files: e2eFiles,
      plugins: { playwright },
      rules: {
        ...playwrightRules,
        'no-restricted-imports': [
          'error',
          {
            paths: [
              safeTryImportPath,
              {
                name: '@playwright/test',
                message:
                  '@playwright/test を直接 import せず、e2e/fixtures.ts が公開する test / expect を使ってください。',
              },
            ],
            patterns: [
              {
                group: ['@playwright/test/*'],
                message:
                  '@playwright/test を直接 import せず、e2e/fixtures.ts が公開する test / expect を使ってください。',
              },
            ],
          },
        ],
        'no-restricted-properties': ['error', ...unsafeUnwrapProperties, ...e2eRestrictedProperties],
        'no-restricted-syntax': newRestrictedSyntax(e2eSyntax),
      },
    },
    {
      files: e2eTestFiles,
      rules: {
        'no-restricted-properties': ['error', ...e2eRestrictedProperties],
      },
    },
    {
      files: e2eTypeFiles,
      rules: {
        'no-restricted-syntax': newRestrictedSyntax(e2eSyntax, [brandedPropertySyntax]),
      },
    },
    {
      files: e2eFixtureFiles,
      rules: {
        'no-restricted-imports': ['error', { paths: [safeTryImportPath] }],
      },
    },
    {
      files: appFiles,
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [safeTryImportPath, ...queryClientPaths],
          },
        ],
        'no-restricted-properties': ['error', ...unsafeUnwrapProperties, ...appRestrictedProperties],
      },
    },
    {
      files: apiSourceFiles,
      rules: {
        'no-restricted-imports': apiRestrictedImports,
      },
    },
    newAppRestrictedSyntaxConfigs({
      files: appFiles,
      typeFiles: appTypeFiles,
      qaExemptFiles: qaExemptAppFiles,
      qaExemptTypeFiles: qaExemptAppTypeFiles,
      ignores: [],
      syntax: [],
    }),
    {
      files: apiRouteTypeFiles,
      ignores: qaExemptAppTypeFiles,
      rules: {
        'no-restricted-syntax': newRestrictedSyntax(
          appSyntax,
          appQaLiteralSyntax,
          [brandedPropertySyntax],
          zCoerceSyntax,
        ),
      },
    },
    {
      files: apiRouteQaExemptTypeFiles,
      rules: {
        'no-restricted-syntax': newRestrictedSyntax(appSyntax, [brandedPropertySyntax], zCoerceSyntax),
      },
    },
    newAppRestrictedSyntaxConfigs({
      files: webSourceFiles,
      typeFiles: webSourceTypeFiles,
      qaExemptFiles: webSourceQaExemptFiles,
      qaExemptTypeFiles: webSourceQaExemptTypeFiles,
      ignores: [...webSourceTestFiles, ...webSourceApiClientFiles],
      syntax: [...webTestIdSyntax, ...webApiErrorSyntax],
    }),
    {
      files: webSourceApiClientFiles,
      ignores: webSourceTestFiles,
      rules: {
        'no-restricted-syntax': newRestrictedSyntax(appSyntax, appQaLiteralSyntax, webTestIdSyntax),
      },
    },
    {
      files: appTestFiles,
      rules: {
        'no-restricted-properties': ['error', ...appRestrictedProperties],
      },
    },
    {
      files: webFiles,
      ignores: webFetchAllowedFiles,
      rules: {
        'no-restricted-imports': newWebRestrictedImports([webApiInternalImportPath]),
        'no-restricted-properties': [
          'error',
          ...unsafeUnwrapProperties,
          ...appRestrictedProperties,
          ...webFetchProperties,
        ],
      },
    },
    {
      files: webFetchAllowedFiles,
      rules: {
        'no-restricted-imports': newWebRestrictedImports([]),
      },
    },
    {
      files: webFiles,
      ignores: webFetchAllowedFiles,
      rules: {
        'no-restricted-globals': ['error', ...webFetchGlobals],
      },
    },
    {
      files: ['apps/api/src/adapter/infrastructure/db/client.ts'],
      rules: {
        '@keel/no-raw-db': [
          'error',
          { allow: ['apps/api/src/adapter/infrastructure/db/client.ts'] },
        ],
      },
    },
    {
      files: [`apps/api/src/__qa/**/*.${sourceExtensions}`],
      rules: {
        '@keel/no-raw-db': 'off',
      },
    },
  );

export default newKeelEslintConfig();
