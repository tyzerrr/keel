const { builtinModules } = require('node:module');
const runtimeEntryEnvironments = require('./packages/runtime/entry-environments.json');
const runtimePackage = require('./packages/runtime/package.json');

const LLM_SDKS =
  '(^|node_modules/)(@anthropic-ai/|@ai-sdk/|@langchain/|@mistralai/|(openai|@google/genai|@google/generative-ai|ai|langchain|ollama|cohere-ai)(/|$))';

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const NODE_BUILTINS = `^(node:)?(${builtinModules
  .filter((name) => !name.startsWith('node:'))
  .map(escapeRegExp)
  .join('|')})(/|$)`;

const NODE_OR_SERVER_PACKAGE = `(^node:|${NODE_BUILTINS}|(^|node_modules/)(drizzle-orm|hono|@hono/[^/]+)(/|$))`;

const browserSubpaths = Object.entries(runtimePackage.exports ?? {})
  .filter(([key]) => runtimeEntryEnvironments.browser.includes(key))
  .map(([key, entry]) => ({
    specifier: key.replace(/^\.\//, ''),
    target: typeof entry === 'string' ? entry : entry.import,
  }))
  .filter(({ target }) => typeof target === 'string' && target.startsWith('./dist/'))
  .map(({ specifier, target }) => ({
    specifier,
    file: target.replace(/^\.\/dist\//, '').replace(/\.js$/, ''),
  }));

const oneOf = (names) => `(${names.map(escapeRegExp).join('|')})`;

const BROWSER_SUBPATHS = `^packages/runtime/src/${oneOf(browserSubpaths.map(({ file }) => file))}\\.ts$`;

const RUNTIME_ANY = '(^|/)(@keel|packages)/runtime(/|$)';

const RUNTIME_BROWSER_IMPORT = `(^|/)@keel/runtime/${oneOf(browserSubpaths.map(({ specifier }) => specifier))}$`;

const RUNTIME_TESTING =
  '(^|/)(@keel/runtime/testing$|(@keel|packages)/runtime/(dist|src)/testing\\.)';

const RUNTIME_ARCHIVE =
  '(^packages/runtime/src/archive\\.ts$|(^|/)@keel/runtime/(archive$|dist/archive\\.(js|d\\.ts)$))';

const packageTarget = (names) => `(^packages/(${names})/|(^|node_modules/)@keel/(${names})(/|$))`;

const layerRule = (name, from, forbiddenPackages) => ({
  name: `no-upward-package-deps-${name}`,
  severity: 'error',
  comment: 'packages must not import from packages above them in the layer order',
  from: { path: from },
  to: { path: packageTarget(forbiddenPackages) },
});

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'FN-07: circular dependencies are forbidden',
      from: {},
      to: { circular: true },
    },
    {
      name: 'cli-no-llm-sdks',
      severity: 'error',
      comment: 'CLI-01: packages/cli must never depend on LLM SDKs',
      from: { path: '^packages/cli/' },
      to: { path: LLM_SDKS },
    },
    {
      name: 'runtime-browser-subpaths-no-core',
      severity: 'error',
      comment:
        'PKG-02: @keel/runtime のブラウザ安全サブパスは Node.js 組み込みモジュール・drizzle-orm・hono に依存できません。サーバー専用の処理は @keel/runtime/http か @keel/runtime/table に置いてください',
      from: { path: BROWSER_SUBPATHS },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'runtime-browser-subpaths-no-node-or-drizzle',
      severity: 'error',
      comment:
        'PKG-02: @keel/runtime のブラウザ安全サブパスは Node.js 組み込みモジュール・drizzle-orm・hono に依存できません。サーバー専用の処理は @keel/runtime/http か @keel/runtime/table に置いてください',
      from: { path: BROWSER_SUBPATHS },
      to: { path: NODE_OR_SERVER_PACKAGE },
    },
    {
      name: 'runtime-browser-subpaths-no-transitive-node-or-drizzle',
      severity: 'error',
      comment:
        'PKG-02: @keel/runtime のブラウザ安全サブパスは推移的にも Node.js 組み込みモジュール・drizzle-orm・hono に依存できません。サーバー専用の処理は @keel/runtime/http か @keel/runtime/table に置いてください',
      from: { path: BROWSER_SUBPATHS },
      to: { path: NODE_OR_SERVER_PACKAGE, reachable: true },
    },
    {
      name: 'runtime-testing-only-in-tests',
      severity: 'error',
      comment:
        '@keel/runtime/testing is a fake database for tests; production code must not import it',
      from: { path: '^packages/[^/]+/src/', pathNot: '\\.(test|spec)\\.[cm]?[jt]sx?$' },
      to: { path: RUNTIME_TESTING },
    },
    {
      name: 'ui-runtime-browser-subpaths-only',
      severity: 'error',
      comment: `@keel/ui はブラウザで動く部品です。@keel/runtime からは、ブラウザから使えるサブパス（${browserSubpaths.map(({ specifier }) => `/${specifier}`).join('・')}）だけを import してください。それ以外の入口は、サーバー専用か未分類です。ブラウザで動く入口を足したときは packages/runtime/entry-environments.json の browser に分類してください`,
      from: { path: '^packages/ui/src/' },
      to: { path: RUNTIME_ANY, pathNot: RUNTIME_BROWSER_IMPORT },
    },
    {
      name: 'runtime-archive-entry-only-from-tests',
      severity: 'error',
      comment:
        'createScopedArchiveReader は @keel/runtime/archive だけから出します。packages/runtime/src のほかのファイルから archive.ts を import・再 export できません（パッケージ名 @keel/runtime/archive で書いても同じです）。有効な行だけを読む処理は scoped-repo.ts の createScopedReader を使ってください',
      from: { path: '^packages/runtime/src/', pathNot: '\\.(test|spec)\\.[cm]?[jt]sx?$' },
      to: { path: RUNTIME_ARCHIVE },
    },
    {
      name: 'cli-github-write-only-from-repo-setup',
      severity: 'error',
      comment:
        'GitHub への書き込み（writeGitHub）は、適用できない理由（blocked）を確かめる repo-setup.ts からだけ呼べます。ほかのファイルから GitHub の設定を変えたいときは、runRepoSetup を呼んでください',
      from: {
        path: '^packages/cli/src/',
        pathNot: '^packages/cli/src/repo-setup\\.ts$|\\.(test|spec)\\.[cm]?[jt]sx?$',
      },
      to: { path: '^packages/cli/src/repo-github-write\\.ts$' },
    },
    {
      name: 'package-testing-dir-only-in-tests',
      severity: 'error',
      comment:
        'packages/*/src/testing/** is test-only helper code; production code must not import it',
      from: {
        path: '^packages/',
        pathNot: '^packages/[^/]+/src/testing/|\\.(test|spec)\\.[cm]?[jt]sx?$',
      },
      to: { path: '^packages/[^/]+/src/testing/' },
    },
    layerRule('runtime', '^packages/runtime/src/', 'eslint-plugin|config|ui|e2e|cli'),
    layerRule('eslint-plugin', '^packages/eslint-plugin/src/', 'runtime|config|ui|e2e|cli'),
    layerRule('config', '^packages/config/', 'runtime|ui|e2e|cli'),
    layerRule('ui', '^packages/ui/src/', 'eslint-plugin|config|e2e|cli'),
    layerRule('e2e', '^packages/e2e/src/', 'eslint-plugin|config|ui|cli'),
    layerRule('cli', '^packages/cli/src/', 'eslint-plugin|config|ui|e2e'),
  ],
  options: {
    exclude: {
      path: '^(apps|packages)/[^/]+/dist/|routeTree\\.gen\\.ts$',
    },
    doNotFollow: {
      path: 'node_modules',
    },
    preserveSymlinks: true,
    tsPreCompilationDeps: true,
    combinedDependencies: true,
  },
};
