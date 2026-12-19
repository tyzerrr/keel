const LLM_SDKS =
  '(^|node_modules/)(@anthropic-ai/|@ai-sdk/|@langchain/|@mistralai/|(openai|@google/genai|@google/generative-ai|ai|langchain|ollama|cohere-ai)(/|$))';

const NODE_OR_DRIZZLE = '(^node:|(^|node_modules/)drizzle-orm(/|$))';

const BROWSER_SUBPATHS = '^packages/runtime/src/(http-error\\.type|pagination\\.browser)\\.ts$';

const packageTarget = (names) => `(^packages/(${names})/|(^|node_modules/)@keel/(${names})(/|$))`;

const layerRule = (from, forbiddenPackages) => ({
  name: 'no-upward-package-deps',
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
      name: 'runtime-browser-subpaths-no-node-or-drizzle',
      severity: 'error',
      comment: 'PKG-02: browser subpaths of @keel/runtime must not depend on node built-ins',
      from: { path: BROWSER_SUBPATHS },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'runtime-browser-subpaths-no-node-or-drizzle',
      severity: 'error',
      comment:
        'PKG-02: browser subpaths of @keel/runtime must not depend on node built-ins or drizzle-orm',
      from: { path: BROWSER_SUBPATHS },
      to: { path: NODE_OR_DRIZZLE },
    },
    {
      name: 'runtime-browser-subpaths-no-node-or-drizzle',
      severity: 'error',
      comment:
        'PKG-02: modules reachable from browser subpaths of @keel/runtime must not use node built-ins or drizzle-orm',
      from: { path: BROWSER_SUBPATHS },
      to: { path: NODE_OR_DRIZZLE, reachable: true },
    },
    layerRule('^packages/runtime/src/', 'eslint-plugin|config|ui|e2e|cli'),
    layerRule('^packages/eslint-plugin/src/', 'runtime|config|ui|e2e|cli'),
    layerRule('^packages/config/', 'runtime|ui|e2e|cli'),
    layerRule('^packages/ui/src/', 'eslint-plugin|config|e2e|cli'),
    layerRule('^packages/e2e/src/', 'eslint-plugin|config|ui|cli'),
    layerRule('^packages/cli/src/', 'eslint-plugin|config|ui|e2e'),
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
