const REPOSITORIES = 'apps/api/src/adapter/infrastructure/db/repositories';

export const ARCHIVE_IMPORT_ALLOWED_PATHS: readonly string[] = [
  `${REPOSITORIES}/client-archive-repository.ts`,
  `${REPOSITORIES}/invoice-line-archive-repository.ts`,
  `${REPOSITORIES}/client-archive-repository.test.ts`,
  `${REPOSITORIES}/client-repository.test.ts`,
  'apps/api/src/usecase/interactors/list-clients.test.ts',
  'e2e/clients.spec.ts',
];

export const ARCHIVE_IMPORT_FORBIDDEN_PATHS: readonly string[] = [
  `${REPOSITORIES}/client-repository.ts`,
  `${REPOSITORIES}/archive-repository.ts`,
  `${REPOSITORIES}/client-archive-repository.type.ts`,
  `${REPOSITORIES}/client-archive-repository.mts`,
  `${REPOSITORIES}/client-archive-repository-helper.ts`,
  `${REPOSITORIES}/clients/client-archive-repository.ts`,
  'apps/api/src/adapter/infrastructure/db/client-archive-repository.ts',
  'apps/api/src/adapter/infrastructure/db/client.ts',
  'apps/api/src/adapter/infrastructure/db/client.type.ts',
  'apps/api/src/usecase/repositories/client-archive-repository.ts',
  'apps/api/src/usecase/interactors/list-clients.ts',
  'apps/api/src/usecase/interfaces/client-repository.type.ts',
  'apps/api/src/usecase/services/client-service.ts',
  'apps/api/src/adapter/presentation/routes/clients.ts',
  'apps/api/src/adapter/di/container.ts',
  'apps/api/src/app.ts',
  'apps/api/src/main.ts',
  'apps/api/src/qa-main.ts',
  'apps/api/src/__qa/seed.ts',
  'apps/worker/src/adapter/infrastructure/db/repositories/client-archive-repository.ts',
  'apps/web/src/features/clients/api.ts',
  'apps/web/src/shared/qa-auth.ts',
  'packages/shared/src/index.ts',
  'packages/shared/src/index.type.ts',
  'e2e/fixtures.ts',
  'e2e/helper.ts',
];
