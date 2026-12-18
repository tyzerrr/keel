function createDepCruiserConfig() {
  return {
    forbidden: [
      {
        name: 'no-circular',
        severity: 'error',
        comment: 'Circular dependencies are forbidden',
        from: {},
        to: { circular: true },
      },
      {
        name: 'api-routes-no-direct-repository',
        severity: 'error',
        comment: 'API routes must call service, never repository directly',
        from: { path: '^apps/api/src/features/[^/]+/routes\\.ts$' },
        to: { path: '^apps/api/src/features/[^/]+/repository\\.ts$' },
      },
      {
        name: 'api-no-cross-feature-repository',
        severity: 'error',
        comment: 'Cross-feature access in API must go through service.ts, never repository.ts',
        from: { path: '^apps/api/src/features/([^/]+)/' },
        to: {
          path: '^apps/api/src/features/[^/]+/repository\\.ts$',
          pathNot: '^apps/api/src/features/$1/',
        },
      },
      {
        name: 'web-no-cross-feature-imports',
        severity: 'error',
        comment: 'Web features cannot import internals of other web features',
        from: { path: '^apps/web/src/features/([^/]+)/' },
        to: {
          path: '^apps/web/src/features/',
          pathNot: '^apps/web/src/features/$1/',
        },
      },
      {
        name: 'shared-must-not-import-apps',
        severity: 'error',
        comment: 'Shared package cannot depend on apps',
        from: { path: '^packages/shared/' },
        to: { path: '^apps/' },
      },
    ],
    options: {
      exclude: {
        path: '(^|/)dist/|routeTree\\.gen\\.ts$',
      },
      doNotFollow: {
        path: '(node_modules|^\\.\\.)',
      },
      preserveSymlinks: true,
      tsPreCompilationDeps: true,
      combinedDependencies: true,
    },
  };
}

module.exports = { createDepCruiserConfig };
