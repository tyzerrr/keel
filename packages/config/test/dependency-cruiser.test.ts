import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { describe, expect, it, onTestFinished } from 'vitest';

const presetPath = fileURLToPath(new URL('../presets/dependency-cruiser.cjs', import.meta.url));
const depcruiseBin = fileURLToPath(new URL('../node_modules/.bin/depcruise', import.meta.url));
const lsLintPath = fileURLToPath(new URL('../presets/ls-lint.yaml', import.meta.url));

function createFixtureProject(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'keel-depcruise-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(root, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  return root;
}

async function runCruise(root: string, targets: readonly string[]): Promise<string[]> {
  const config = await extractDepcruiseConfig(presetPath);
  const result = await cruise([...targets], {
    ...config.options,
    baseDir: root,
    ruleSet: { forbidden: config.forbidden },
    validate: true,
  });

  expect(typeof result.output).not.toBe('string');
  if (typeof result.output === 'string') {
    return [];
  }
  return result.output.summary.violations.map((v) => v.rule.name);
}

describe('dependency-cruiser preset loading', () => {
  it('exports a plain configuration object that depcruise --config can load and clone', async () => {
    const config = await extractDepcruiseConfig(presetPath);
    expect(config.forbidden?.length).toBeGreaterThan(0);
    expect(() => structuredClone(config)).not.toThrow();
  });

  it('is accepted by the depcruise CLI and reports violations through it', () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/domain/client/client.ts':
        "import { db } from '../../adapter/infrastructure/db/client.js';\nexport const leaked = db;\n",
    });

    const result = spawnSync(
      depcruiseBin,
      ['--config', presetPath, '--output-type', 'json', 'apps'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );

    expect(result.stderr).not.toContain('ERROR');
    expect(result.stdout).toContain('api-domain-no-outer-layers');
  });
});

describe('dependency-cruiser preset (Backend Clean Architecture)', () => {
  it('passes for a valid Clean Architecture layout', async () => {
    const root = createFixtureProject({
      'apps/api/src/domain/client/client.ts': 'export interface Client { id: string; }\n',
      'apps/api/src/usecase/interfaces/repositories/client-repository.ts':
        "import type { Client } from '../../../domain/client/client.js';\nexport interface IClientRepository { findAll(): Promise<Client[]>; }\n",
      'apps/api/src/usecase/interfaces/services/external-client-service.ts':
        'export interface IExternalClientService { sync(): Promise<void>; }\n',
      'apps/api/src/usecase/interfaces/container.ts':
        "import type { IClientRepository } from './repositories/client-repository.js';\nimport type { IExternalClientService } from './services/external-client-service.js';\nexport interface IContainer { clientRepository: IClientRepository; externalClientService: IExternalClientService; }\n",
      'apps/api/src/usecase/repositories/external-client-repository.ts':
        'export async function fetchExternal(): Promise<void> {}\n',
      'apps/api/src/usecase/services/external-client-service.ts':
        "import type { IExternalClientService } from '../interfaces/services/external-client-service.js';\nimport { fetchExternal } from '../repositories/external-client-repository.js';\nexport function createExternalClientService(): IExternalClientService { return { sync: fetchExternal }; }\n",
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import type { IContainer } from '../interfaces/container.js';\nexport function createClientInteractor(container: IContainer) { return { list: () => container.clientRepository.findAll() }; }\n",
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        "import type { IClientRepository } from '../../../../usecase/interfaces/repositories/client-repository.js';\nimport { db } from '../client.js';\nexport function createClientRepository(): IClientRepository { void db; return { findAll: async () => [] }; }\n",
      'apps/api/src/adapter/presentation/routes/clients.ts':
        "import type { createClientInteractor } from '../../../usecase/interactors/client-interactor.js';\nexport function registerClientRoutes(interactor: ReturnType<typeof createClientInteractor>) { return interactor; }\n",
      'apps/api/src/adapter/di/container.ts':
        "import type { IContainer } from '../../usecase/interfaces/container.js';\nimport { createExternalClientService } from '../../usecase/services/external-client-service.js';\nimport { createClientRepository } from '../infrastructure/db/repositories/client-repository.js';\nexport function createContainer(): IContainer { return { clientRepository: createClientRepository(), externalClientService: createExternalClientService() }; }\n",
      'apps/api/src/app.ts':
        "import { createContainer } from './adapter/di/container.js';\nimport { registerClientRoutes } from './adapter/presentation/routes/clients.js';\nimport { createClientInteractor } from './usecase/interactors/client-interactor.js';\nexport const app = registerClientRoutes(createClientInteractor(createContainer()));\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toEqual([]);
  });

  it('rejects domain importing adapter or usecase', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/domain/client/client.ts':
        "import { db } from '../../adapter/infrastructure/db/client.js';\nexport const leaked = db;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-domain-no-outer-layers');
  });

  it.each([
    ['api-domain-no-outer-layers', 'apps/api/src/domain/client/client.ts', '../..'],
    [
      'api-usecase-interfaces-only-domain',
      'apps/api/src/usecase/interfaces/client-port.ts',
      '../..',
    ],
    [
      'api-usecase-interactors-only-domain-and-interfaces',
      'apps/api/src/usecase/interactors/client-interactor.ts',
      '../..',
    ],
    [
      'api-usecase-services-no-adapter-or-interactors',
      'apps/api/src/usecase/services/client-service.ts',
      '../..',
    ],
    [
      'api-usecase-repositories-no-adapter-or-upper',
      'apps/api/src/usecase/repositories/client-repository.ts',
      '../..',
    ],
  ])(
    'rejects %s importing main.ts, qa-main.ts, main.type.ts, or qa-main.type.ts',
    async (expectedRule, sourcePath, relToSrc) => {
      const root = createFixtureProject({
        'apps/api/src/main.ts': 'export const main = 1;\n',
        'apps/api/src/qa-main.ts': 'export const qaMain = 1;\n',
        'apps/api/src/main.type.ts': 'export type MainType = { readonly id: string };\n',
        'apps/api/src/qa-main.type.ts': 'export type QaMainType = { readonly id: string };\n',
        [sourcePath]: [
          `import { main } from '${relToSrc}/main.js';`,
          `import { qaMain } from '${relToSrc}/qa-main.js';`,
          `import type { MainType } from '${relToSrc}/main.type.js';`,
          `import type { QaMainType } from '${relToSrc}/qa-main.type.js';`,
          'export type Leaked = readonly [MainType, QaMainType];',
          'export const leaked = [main, qaMain];',
          '',
        ].join('\n'),
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations.filter((rule) => rule === expectedRule)).toHaveLength(4);
    },
  );

  it('rejects domain and usecase core importing HTTP frameworks or ORM libraries', async () => {
    const root = createFixtureProject({
      'node_modules/drizzle-orm/package.json': '{"name":"drizzle-orm","main":"index.js"}\n',
      'node_modules/drizzle-orm/index.js': 'module.exports = {};\n',
      'apps/api/src/domain/client/client.ts':
        "import { Hono } from 'hono';\nexport const leaked = Hono;\n",
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import { sql } from 'drizzle-orm';\nexport const leaked = sql;\n",
      'apps/api/src/usecase/interfaces/client-port.ts':
        "import { Pool } from 'pg';\nexport const leaked = Pool;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations.filter((name) => name === 'api-core-no-framework-or-orm')).toHaveLength(3);
  });

  it('rejects core importing a framework whose entry point lives under dist/', async () => {
    const root = createFixtureProject({
      'node_modules/hono/package.json': '{"name":"hono","main":"dist/cjs/index.js"}\n',
      'node_modules/hono/dist/cjs/index.js': 'module.exports = {};\n',
      'apps/api/src/domain/client/client.ts':
        "import { Hono } from 'hono';\nexport const leaked = Hono;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-core-no-framework-or-orm');
  });

  it('ignores project build output under dist/', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/dist/domain/client/client.js':
        "import { db } from '../../../src/adapter/infrastructure/db/client.js';\nexport const leaked = db;\n",
      'packages/shared/dist/index.js':
        "import { db } from '../../../apps/api/src/adapter/infrastructure/db/client.js';\nexport const leaked = db;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toEqual([]);
  });

  it('rejects usecase/interfaces importing interactors', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
      'apps/api/src/usecase/interfaces/container.ts':
        "import { interactor } from '../interactors/client-interactor.js';\nexport const bad = interactor;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-interfaces-only-domain');
  });

  it('rejects interactor importing concrete infrastructure or services directly', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        'export const repo = {};\n',
      'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import { repo } from '../../adapter/infrastructure/db/repositories/client-repository.js';\nimport { svc } from '../services/external-service.js';\nexport const bad = [repo, svc];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-interactors-only-domain-and-interfaces');
  });

  it('rejects interactor importing another interactor', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/interactors/invoice-interactor.ts':
        'export const invoiceInteractor = {};\n',
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import { invoiceInteractor } from './invoice-interactor.js';\nexport const bad = invoiceInteractor;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-interactors-only-domain-and-interfaces');
  });

  it('rejects usecase/services importing adapter', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/usecase/services/external-service.ts':
        "import { db } from '../../adapter/infrastructure/db/client.js';\nexport const bad = db;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-services-no-adapter-or-interactors');
  });

  it('rejects usecase/repositories importing services', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
      'apps/api/src/usecase/repositories/external-repository.ts':
        "import { svc } from '../services/external-service.js';\nexport const bad = svc;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-repositories-no-adapter-or-upper');
  });

  it('rejects presentation importing infrastructure or di directly', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        'export const repo = {};\n',
      'apps/api/src/adapter/di/container.ts': 'export const container = {};\n',
      'apps/api/src/adapter/presentation/routes/clients.ts':
        "import { container } from '../../di/container.js';\nimport { repo } from '../../infrastructure/db/repositories/client-repository.js';\nexport const bad = [repo, container];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-presentation-no-infrastructure-or-di');
  });

  it('rejects infrastructure importing presentation or interactors', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        "import { interactor } from '../../../../usecase/interactors/client-interactor.js';\nexport const bad = interactor;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-infrastructure-no-presentation-di-or-interactors');
  });

  it('rejects presentation, infrastructure and di importing __qa', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/presentation/routes/clients.ts':
        "import { reset } from '../../../__qa/reset.js';\nexport const bad = reset;\n",
      'apps/api/src/adapter/infrastructure/db/client.ts':
        "import { reset } from '../../../__qa/reset.js';\nexport const bad = reset;\n",
      'apps/api/src/adapter/di/container.ts':
        "import { reset } from '../../__qa/reset.js';\nexport const bad = reset;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-presentation-no-infrastructure-or-di');
    expect(violations).toContain('api-infrastructure-no-presentation-di-or-interactors');
    expect(violations).toContain('api-di-no-presentation-or-qa');
  });

  it('rejects importing a __qa directory nested below the top level of apps/api/src', async () => {
    const root = createFixtureProject({
      'apps/api/src/domain/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/presentation/routes/clients.ts':
        "import { reset } from '../../../domain/__qa/reset.js';\nexport const bad = reset;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-qa-top-level-only');
  });

  it('allows importing the top-level apps/api/src/__qa directory from app entrypoints', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/app.ts':
        "import { reset } from './__qa/reset.js';\nexport const app = reset;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).not.toContain('api-qa-top-level-only');
  });

  it('rejects apps/api/src/main.ts importing __qa or qa-auth modules directly', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/infrastructure/auth/qa-auth-adapter.ts': 'export const qaAuth = {};\n',
      'apps/api/src/main.ts':
        "import { reset } from './__qa/reset.js';\nimport { qaAuth } from './adapter/infrastructure/auth/qa-auth-adapter.js';\nexport const main = [reset, qaAuth];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations.filter((name) => name === 'api-main-no-qa-imports')).toHaveLength(2);
  });

  it('rejects apps/api/src/main.ts reaching __qa transitively through app.ts', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/app.ts':
        "import { reset } from './__qa/reset.js';\nexport const app = reset;\n",
      'apps/api/src/main.ts': "import { app } from './app.js';\nexport const main = app;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-main-no-qa-imports');
  });

  it('allows apps/api/src/qa-main.ts to reach __qa and qa-auth modules', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/infrastructure/auth/qa-auth-adapter.ts': 'export const qaAuth = {};\n',
      'apps/api/src/app.ts': 'export const app = {};\n',
      'apps/api/src/main.ts': "import { app } from './app.js';\nexport const main = app;\n",
      'apps/api/src/qa-main.ts':
        "import { reset } from './__qa/reset.js';\nimport { qaAuth } from './adapter/infrastructure/auth/qa-auth-adapter.js';\nimport { app } from './app.js';\nexport const qaMain = [reset, qaAuth, app];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).not.toContain('api-main-no-qa-imports');
  });

  it('rejects di importing presentation', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/presentation/routes/clients.ts': 'export const routes = {};\n',
      'apps/api/src/adapter/di/container.ts':
        "import { routes } from '../presentation/routes/clients.js';\nexport const bad = routes;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-di-no-presentation-or-qa');
  });

  it('rejects circular dependencies', async () => {
    const root = createFixtureProject({
      'apps/api/src/domain/a.ts': "import { b } from './b.js';\nexport const a = () => b;\n",
      'apps/api/src/domain/b.ts': "import { a } from './a.js';\nexport const b = () => a;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('no-circular');
  });
});

describe('dependency-cruiser preset (Frontend Feature-based Architecture)', () => {
  it('passes for valid routes -> features -> shared flow', async () => {
    const root = createFixtureProject({
      'apps/web/src/shared/api-client.ts': 'export const apiFetch = () => {};\n',
      'apps/web/src/features/clients/api.ts':
        "import { apiFetch } from '../../shared/api-client.js';\nexport const listClients = () => apiFetch();\n",
      'apps/web/src/features/clients/pages/ClientsPage.tsx':
        "import { listClients } from '../api.js';\nexport const ClientsPage = () => listClients();\n",
      'apps/web/src/features/clients/index.ts':
        "export { ClientsPage } from './pages/ClientsPage.js';\n",
      'apps/web/src/routes/__root.tsx':
        "import { apiFetch } from '../shared/api-client.js';\nexport const Root = () => apiFetch();\n",
      'apps/web/src/routes/clients/index.tsx':
        "import { ClientsPage } from '../../features/clients/index.js';\nexport const Route = ClientsPage;\n",
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toEqual([]);
  });

  it('rejects cross-feature imports and direct api-client imports from non-root routes', async () => {
    const root = createFixtureProject({
      'apps/web/src/shared/api-client.ts': 'export const apiFetch = () => {};\n',
      'apps/web/src/features/clients/api.ts': 'export const listClients = () => {};\n',
      'apps/web/src/features/invoices/api.ts':
        "import { listClients } from '../clients/api.js';\nexport const bad = listClients;\n",
      'apps/web/src/routes/invoices/index.tsx':
        "import { apiFetch } from '../../shared/api-client.js';\nexport const badRoute = apiFetch;\n",
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toContain('web-no-cross-feature-imports');
    expect(violations).toContain('web-routes-no-direct-api-client');
  });

  it('rejects shared importing features and features importing routes', async () => {
    const root = createFixtureProject({
      'apps/web/src/routes/index.tsx': 'export const Home = () => {};\n',
      'apps/web/src/features/clients/api.ts':
        "import { Home } from '../../routes/index.js';\nexport const badFeature = Home;\n",
      'apps/web/src/shared/nav.ts':
        "import { badFeature } from '../features/clients/api.js';\nexport const badShared = badFeature;\n",
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toContain('web-features-no-routes');
    expect(violations).toContain('web-shared-no-features-or-routes');
  });
});

const keelRuntimePackage = {
  'node_modules/@keel/runtime/package.json': JSON.stringify({
    name: '@keel/runtime',
    type: 'module',
    main: './dist/index.js',
    exports: {
      '.': './dist/index.js',
      './auth-context': './dist/auth-context.type.js',
      './http-error': './dist/http-error.type.js',
      './pagination': './dist/pagination.browser.js',
    },
  }),
  'node_modules/@keel/runtime/dist/index.js': 'export const createScopedRepo = () => {};\n',
  'node_modules/@keel/runtime/dist/auth-context.type.js': 'export {};\n',
  'node_modules/@keel/runtime/dist/http-error.type.js': 'export {};\n',
  'node_modules/@keel/runtime/dist/pagination.browser.js': 'export const paginate = () => {};\n',
};

describe('dependency-cruiser preset (Web browser boundary)', () => {
  it.each([
    [
      'web-no-server-runtime-or-packages',
      "import { createScopedRepo } from '@keel/runtime';\nexport const bad = createScopedRepo;\n",
    ],
    [
      'web-no-node-builtins',
      "import { DatabaseSync } from 'node:sqlite';\nexport const bad = DatabaseSync;\n",
    ],
    [
      'web-no-node-builtins',
      "import { readFileSync } from 'fs';\nexport const bad = readFileSync;\n",
    ],
    [
      'web-no-server-runtime-or-packages',
      "import { drizzle } from 'drizzle-orm/node-postgres';\nexport const bad = drizzle;\n",
    ],
    [
      'web-no-server-runtime-or-packages',
      "import { Hono } from 'hono';\nexport const bad = Hono;\n",
    ],
    [
      'web-no-server-runtime-or-packages',
      "import { zValidator } from '@hono/zod-validator';\nexport const bad = zValidator;\n",
    ],
  ])('fires %s for apps/web importing: %s', async (ruleName, source) => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/web/src/features/clients/api.ts': source,
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toContain(ruleName);
  });

  it('allows @keel/runtime browser subpaths and a local shared/path.ts in apps/web', async () => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/web/src/shared/path.ts': 'export const join = (a: string, b: string) => `${a}/${b}`;\n',
      'apps/web/src/shared/events.ts': 'export const emit = () => {};\n',
      'apps/web/src/features/clients/api.ts': [
        "import type { AuthContext } from '@keel/runtime/auth-context';",
        "import type { HttpError } from '@keel/runtime/http-error';",
        "import { paginate } from '@keel/runtime/pagination';",
        "import { join } from '../../shared/path.js';",
        "import { emit } from '../../shared/events.js';",
        'export type Ctx = readonly [AuthContext, HttpError];',
        'export const ok = [paginate, join, emit];',
        '',
      ].join('\n'),
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toEqual([]);
  });

  it('allows Node-executed apps/web config files to import Node.js built-ins when cruising apps', async () => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/web/vite.config.ts': [
        "import { resolve } from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        "export default { root: resolve(fileURLToPath(new URL('.', import.meta.url))) };",
        '',
      ].join('\n'),
      'apps/web/vitest.config.ts': [
        "import { dirname } from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        'export default { root: dirname(fileURLToPath(import.meta.url)) };',
        '',
      ].join('\n'),
      'apps/web/src/main.tsx': 'export const main = () => null;\n',
    });

    const violations = await runCruise(root, ['apps']);
    expect(violations).toEqual([]);
  });

  it('still fires web-no-node-builtins for apps/web/src when cruising apps', async () => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/web/vite.config.ts': "import { resolve } from 'node:path';\nexport default resolve;\n",
      'apps/web/src/main.tsx':
        "import { readFileSync } from 'node:fs';\nexport const bad = readFileSync;\n",
    });

    const violations = await runCruise(root, ['apps']);
    expect(violations).toEqual(['web-no-node-builtins']);
  });

  it('keeps allowing apps/api to import Node.js built-ins and the @keel/runtime root', async () => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/api/src/adapter/infrastructure/db/client.ts': [
        "import { readFileSync } from 'node:fs';",
        "import { createScopedRepo } from '@keel/runtime';",
        'export const ok = [readFileSync, createScopedRepo];',
        '',
      ].join('\n'),
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toEqual([]);
  });
});

describe('dependency-cruiser preset (Monorepo Boundary)', () => {
  it('rejects shared package importing apps and apps importing each other', async () => {
    const root = createFixtureProject({
      'apps/api/src/app.ts': 'export const app = 1;\n',
      'apps/web/src/features/clients/api.ts':
        "import { app } from '../../../../api/src/app.js';\nexport const bad = app;\n",
      'packages/shared/src/bad.ts':
        "import { app } from '../../../apps/api/src/app.js';\nexport const bad = app;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toContain('shared-must-not-import-apps');
    expect(violations).toContain('no-cross-app-imports');
  });

  it('allows imports within the same app', async () => {
    const root = createFixtureProject({
      'apps/api/src/app.ts': "import { x } from './lib.js';\nexport const app = x;\n",
      'apps/api/src/lib.ts': 'export const x = 1;\n',
    });

    const violations = await runCruise(root, ['apps']);
    expect(violations).not.toContain('no-cross-app-imports');
  });
});

const lsLintDerivedExtensions: readonly (readonly [string, string])[] = [
  ['.type.ts', '.ts'],
  ['.test.ts', '.ts'],
  ['.*.ts', '.ts'],
  ['.*.*.ts', '.ts'],
  ['.mts', '.ts'],
  ['.*.mts', '.ts'],
  ['.cts', '.ts'],
  ['.*.cts', '.ts'],
  ['.type.tsx', '.tsx'],
  ['.test.tsx', '.tsx'],
  ['.*.tsx', '.tsx'],
  ['.*.*.tsx', '.tsx'],
];
const lsLintSourceExtensions: readonly string[] = [
  '.ts',
  '.tsx',
  ...lsLintDerivedExtensions.map(([ext]) => ext),
];

function readLsLintSections(): Readonly<Record<string, Readonly<Record<string, string>>>> {
  const sections = readFileSync(lsLintPath, 'utf8')
    .split(/^ignore:/m)[0]
    ?.split(/^ {2}(?=\S)/m)
    .slice(1);
  return Object.fromEntries(
    (sections ?? []).map((section) => {
      const [header = '', ...lines] = section.split('\n');
      const entries = lines
        .map((line) => /^ {4}(\S+): (.+)$/.exec(line))
        .flatMap((match): [string, string][] =>
          match?.[1] && match[2] ? [[match[1], match[2]]] : [],
        );
      return [header.replace(/:$/, ''), Object.fromEntries(entries)];
    }),
  );
}

describe('ls-lint preset', () => {
  it('enforces kebab-case directory names in every linted source root', () => {
    const sections = Object.values(readLsLintSections());
    expect(sections.length).toBeGreaterThan(0);
    for (const rules of sections) {
      expect(rules['.dir']).toMatch(/^kebab-case/);
    }
  });

  it('only allows the __qa directory as a non-kebab-case exception in apps/api/src', () => {
    expect(readLsLintSections()['apps/api/src']?.['.dir']).toBe('kebab-case | regex:__qa');
  });

  it('defines the full set of source extension keys in every source root', () => {
    for (const [root, rules] of Object.entries(readLsLintSections())) {
      expect({ root, keys: Object.keys(rules).sort() }).toEqual({
        root,
        keys: ['.dir', ...lsLintSourceExtensions].sort(),
      });
    }
  });

  it('applies the base extension rule to every compound and module extension in every source root', () => {
    for (const [root, rules] of Object.entries(readLsLintSections())) {
      for (const [ext, base] of lsLintDerivedExtensions) {
        expect({ root, ext, rule: rules[ext] }).toEqual({ root, ext, rule: rules[base] });
      }
    }
  });
});

const ruleFixtures: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'no-circular': {
    'apps/api/src/domain/a.ts': "import { b } from './b.js';\nexport const a = () => b;\n",
    'apps/api/src/domain/b.ts': "import { a } from './a.js';\nexport const b = () => a;\n",
  },
  'api-domain-no-outer-layers': {
    'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
    'apps/api/src/domain/client/client.ts':
      "import { db } from '../../adapter/infrastructure/db/client.js';\nexport const bad = db;\n",
  },
  'api-core-no-framework-or-orm': {
    'apps/api/src/domain/client/client.ts':
      "import { Hono } from 'hono';\nexport const bad = Hono;\n",
  },
  'api-usecase-interfaces-only-domain': {
    'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
    'apps/api/src/usecase/interfaces/container.ts':
      "import { interactor } from '../interactors/client-interactor.js';\nexport const bad = interactor;\n",
  },
  'api-usecase-interactors-only-domain-and-interfaces': {
    'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
    'apps/api/src/usecase/interactors/client-interactor.ts':
      "import { svc } from '../services/external-service.js';\nexport const bad = svc;\n",
  },
  'api-usecase-services-no-adapter-or-interactors': {
    'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
    'apps/api/src/usecase/services/external-service.ts':
      "import { db } from '../../adapter/infrastructure/db/client.js';\nexport const bad = db;\n",
  },
  'api-usecase-repositories-no-adapter-or-upper': {
    'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
    'apps/api/src/usecase/repositories/external-repository.ts':
      "import { svc } from '../services/external-service.js';\nexport const bad = svc;\n",
  },
  'api-presentation-no-infrastructure-or-di': {
    'apps/api/src/adapter/di/container.ts': 'export const container = {};\n',
    'apps/api/src/adapter/presentation/routes/clients.ts':
      "import { container } from '../../di/container.js';\nexport const bad = container;\n",
  },
  'api-infrastructure-no-presentation-di-or-interactors': {
    'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
    'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
      "import { interactor } from '../../../../usecase/interactors/client-interactor.js';\nexport const bad = interactor;\n",
  },
  'api-di-no-presentation-or-qa': {
    'apps/api/src/adapter/presentation/routes/clients.ts': 'export const routes = {};\n',
    'apps/api/src/adapter/di/container.ts':
      "import { routes } from '../presentation/routes/clients.js';\nexport const bad = routes;\n",
  },
  'api-qa-top-level-only': {
    'apps/api/src/domain/__qa/reset.ts': 'export const reset = {};\n',
    'apps/api/src/adapter/presentation/routes/clients.ts':
      "import { reset } from '../../../domain/__qa/reset.js';\nexport const bad = reset;\n",
  },
  'api-main-no-qa-imports': {
    'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
    'apps/api/src/main.ts':
      "import { reset } from './__qa/reset.js';\nexport const main = reset;\n",
  },
  'web-no-cross-feature-imports': {
    'apps/web/src/features/clients/api.ts': 'export const listClients = () => {};\n',
    'apps/web/src/features/invoices/api.ts':
      "import { listClients } from '../clients/api.js';\nexport const bad = listClients;\n",
  },
  'web-features-no-routes': {
    'apps/web/src/routes/index.tsx': 'export const Home = () => {};\n',
    'apps/web/src/features/clients/api.ts':
      "import { Home } from '../../routes/index.js';\nexport const bad = Home;\n",
  },
  'web-shared-no-features-or-routes': {
    'apps/web/src/features/clients/api.ts': 'export const listClients = () => {};\n',
    'apps/web/src/shared/nav.ts':
      "import { listClients } from '../features/clients/api.js';\nexport const bad = listClients;\n",
  },
  'web-routes-no-direct-api-client': {
    'apps/web/src/shared/api-client.ts': 'export const apiFetch = () => {};\n',
    'apps/web/src/routes/invoices/index.tsx':
      "import { apiFetch } from '../../shared/api-client.js';\nexport const bad = apiFetch;\n",
  },
  'web-no-node-builtins': {
    'apps/web/src/shared/storage.ts':
      "import { readFileSync } from 'node:fs';\nexport const bad = readFileSync;\n",
  },
  'web-no-server-runtime-or-packages': {
    'apps/web/src/shared/db.ts': "import { Pool } from 'pg';\nexport const bad = Pool;\n",
  },
  'shared-must-not-import-apps': {
    'apps/api/src/app.ts': 'export const app = 1;\n',
    'packages/shared/src/bad.ts':
      "import { app } from '../../../apps/api/src/app.js';\nexport const bad = app;\n",
  },
  'no-cross-app-imports': {
    'apps/api/src/app.ts': 'export const app = 1;\n',
    'apps/web/src/features/clients/api.ts':
      "import { app } from '../../../../api/src/app.js';\nexport const bad = app;\n",
  },
};

describe('dependency-cruiser preset (rule coverage)', () => {
  it('has a violation fixture for every forbidden rule', async () => {
    const config = await extractDepcruiseConfig(presetPath);
    const ruleNames = (config.forbidden ?? []).map((rule) => rule.name);
    expect(Object.keys(ruleFixtures).sort()).toEqual([...ruleNames].sort());
  });

  it.each(Object.entries(ruleFixtures))(
    'fires %s for its violation fixture',
    async (ruleName, files) => {
      const root = createFixtureProject(files);
      const targets = [...new Set(Object.keys(files).map((path) => path.split('/')[0] ?? path))];
      const violations = await runCruise(root, targets);
      expect(violations).toContain(ruleName);
    },
  );

  const appQaIsolationCases: readonly {
    readonly label: string;
    readonly files: Readonly<Record<string, string>>;
  }[] = [
    {
      label: 'apps/api/src/app.ts importing __qa',
      files: {
        'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
        'apps/api/src/app.ts':
          "import { reset } from './__qa/reset.js';\nexport const app = reset;\n",
      },
    },
    {
      label: 'apps/api/src/app.ts importing qa-auth',
      files: {
        'apps/api/src/adapter/presentation/middleware/qa-auth.ts':
          'export const qaAuth = () => undefined;\n',
        'apps/api/src/app.ts':
          "import { qaAuth } from './adapter/presentation/middleware/qa-auth.js';\nexport const app = qaAuth;\n",
      },
    },
    {
      label: 'apps/api/src/app.type.ts importing __qa',
      files: {
        'apps/api/src/__qa/seed.type.ts': 'export type Seed = { readonly ok: boolean };\n',
        'apps/api/src/app.type.ts':
          "import type { Seed } from './__qa/seed.type.js';\nexport type App = { readonly seed: Seed };\n",
      },
    },
    {
      label: 'apps/api/src/main.ts importing qa-auth directory',
      files: {
        'apps/api/src/adapter/presentation/qa-auth/session.ts':
          'export const qaSession = () => undefined;\n',
        'apps/api/src/main.ts':
          "import { qaSession } from './adapter/presentation/qa-auth/session.js';\nexport const main = qaSession;\n",
      },
    },
    {
      label: 'apps/api/src/index.ts importing qa-auth',
      files: {
        'apps/api/src/adapter/presentation/middleware/qa-auth.ts':
          'export const qaAuth = () => undefined;\n',
        'apps/api/src/index.ts':
          "import { qaAuth } from './adapter/presentation/middleware/qa-auth.js';\nexport const idx = qaAuth;\n",
      },
    },
    {
      label: 'apps/api/src/openapi-check.ts importing __qa',
      files: {
        'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
        'apps/api/src/openapi-check.ts':
          "import { reset } from './__qa/reset.js';\nexport const check = reset;\n",
      },
    },
    {
      label: 'apps/api/src/main.type.ts importing __qa',
      files: {
        'apps/api/src/__qa/seed.type.ts': 'export type Seed = { readonly ok: boolean };\n',
        'apps/api/src/main.type.ts':
          "import type { Seed } from './__qa/seed.type.js';\nexport type Main = { readonly seed: Seed };\n",
      },
    },
  ];

  it.each(appQaIsolationCases)('fires api-main-no-qa-imports for $label', async ({ files }) => {
    const root = createFixtureProject(files);
    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-main-no-qa-imports');
  });
});
