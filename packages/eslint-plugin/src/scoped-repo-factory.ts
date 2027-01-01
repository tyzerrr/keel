export const SCOPED_REPO_FACTORIES = [
  { source: '@keel/runtime', factory: 'createScopedReader' },
  { source: '@keel/runtime', factory: 'createScopedRepo' },
  { source: '@keel/runtime/archive', factory: 'createScopedArchiveReader' },
] as const;
