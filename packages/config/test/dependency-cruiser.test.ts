import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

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

async function listViolations(
  root: string,
  targets: readonly string[],
): Promise<readonly { readonly rule: string; readonly from: string }[]> {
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
  return result.output.summary.violations.map(({ rule, from }) => ({ rule: rule.name, from }));
}

async function runCruise(root: string, targets: readonly string[]): Promise<string[]> {
  return (await listViolations(root, targets)).map(({ rule }) => rule);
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
        "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const leaked = db;\n",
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
        "import type { Client } from '../../../domain/client/client.ts';\nexport interface IClientRepository { findAll(): Promise<Client[]>; }\n",
      'apps/api/src/usecase/interfaces/services/external-client-service.ts':
        'export interface IExternalClientService { sync(): Promise<void>; }\n',
      'apps/api/src/usecase/interfaces/container.ts':
        "import type { IClientRepository } from './repositories/client-repository.ts';\nimport type { IExternalClientService } from './services/external-client-service.ts';\nexport interface IContainer { clientRepository: IClientRepository; externalClientService: IExternalClientService; }\n",
      'apps/api/src/usecase/repositories/external-client-repository.ts':
        'export async function fetchExternal(): Promise<void> {}\n',
      'apps/api/src/usecase/services/external-client-service.ts':
        "import type { IExternalClientService } from '../interfaces/services/external-client-service.ts';\nimport { fetchExternal } from '../repositories/external-client-repository.ts';\nexport function createExternalClientService(): IExternalClientService { return { sync: fetchExternal }; }\n",
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import type { IContainer } from '../interfaces/container.ts';\nexport function createClientInteractor(container: IContainer) { return { list: () => container.clientRepository.findAll() }; }\n",
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        "import type { IClientRepository } from '../../../../usecase/interfaces/repositories/client-repository.ts';\nimport { db } from '../client.ts';\nexport function createClientRepository(): IClientRepository { void db; return { findAll: async () => [] }; }\n",
      'apps/api/src/adapter/presentation/routes/clients.ts':
        "import type { createClientInteractor } from '../../../usecase/interactors/client-interactor.ts';\nexport function registerClientRoutes(interactor: ReturnType<typeof createClientInteractor>) { return interactor; }\n",
      'apps/api/src/adapter/di/container.ts':
        "import type { IContainer } from '../../usecase/interfaces/container.ts';\nimport { createExternalClientService } from '../../usecase/services/external-client-service.ts';\nimport { createClientRepository } from '../infrastructure/db/repositories/client-repository.ts';\nexport function createContainer(): IContainer { return { clientRepository: createClientRepository(), externalClientService: createExternalClientService() }; }\n",
      'apps/api/src/app.ts':
        "import { createContainer } from './adapter/di/container.ts';\nimport { registerClientRoutes } from './adapter/presentation/routes/clients.ts';\nimport { createClientInteractor } from './usecase/interactors/client-interactor.ts';\nexport const app = registerClientRoutes(createClientInteractor(createContainer()));\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toEqual([]);
  });

  it('rejects domain importing adapter or usecase', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/domain/client/client.ts':
        "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const leaked = db;\n",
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
          `import { main } from '${relToSrc}/main.ts';`,
          `import { qaMain } from '${relToSrc}/qa-main.ts';`,
          `import type { MainType } from '${relToSrc}/main.type.ts';`,
          `import type { QaMainType } from '${relToSrc}/qa-main.type.ts';`,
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
        "import { db } from '../../../src/adapter/infrastructure/db/client.ts';\nexport const leaked = db;\n",
      'packages/shared/dist/index.js':
        "import { db } from '../../../apps/api/src/adapter/infrastructure/db/client.ts';\nexport const leaked = db;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toEqual([]);
  });

  it('rejects usecase/interfaces importing interactors', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
      'apps/api/src/usecase/interfaces/container.ts':
        "import { interactor } from '../interactors/client-interactor.ts';\nexport const bad = interactor;\n",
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
        "import { repo } from '../../adapter/infrastructure/db/repositories/client-repository.ts';\nimport { svc } from '../services/external-service.ts';\nexport const bad = [repo, svc];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-interactors-only-domain-and-interfaces');
  });

  it('rejects interactor importing another interactor', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/interactors/invoice-interactor.ts':
        'export const invoiceInteractor = {};\n',
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import { invoiceInteractor } from './invoice-interactor.ts';\nexport const bad = invoiceInteractor;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-interactors-only-domain-and-interfaces');
  });

  it('rejects usecase/services importing adapter', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/usecase/services/external-service.ts':
        "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const bad = db;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-usecase-services-no-adapter-or-interactors');
  });

  it('rejects usecase/repositories importing services', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
      'apps/api/src/usecase/repositories/external-repository.ts':
        "import { svc } from '../services/external-service.ts';\nexport const bad = svc;\n",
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
        "import { container } from '../../di/container.ts';\nimport { repo } from '../../infrastructure/db/repositories/client-repository.ts';\nexport const bad = [repo, container];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-presentation-no-infrastructure-or-di');
  });

  it('rejects infrastructure importing presentation or interactors', async () => {
    const root = createFixtureProject({
      'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        "import { interactor } from '../../../../usecase/interactors/client-interactor.ts';\nexport const bad = interactor;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-infrastructure-no-presentation-di-or-interactors');
  });

  it('rejects presentation, infrastructure and di importing __qa', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/presentation/routes/clients.ts':
        "import { reset } from '../../../__qa/reset.ts';\nexport const bad = reset;\n",
      'apps/api/src/adapter/infrastructure/db/client.ts':
        "import { reset } from '../../../__qa/reset.ts';\nexport const bad = reset;\n",
      'apps/api/src/adapter/di/container.ts':
        "import { reset } from '../../__qa/reset.ts';\nexport const bad = reset;\n",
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
        "import { reset } from '../../../domain/__qa/reset.ts';\nexport const bad = reset;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-qa-top-level-only');
  });

  it('allows importing the top-level apps/api/src/__qa directory from app entrypoints', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/app.ts':
        "import { reset } from './__qa/reset.ts';\nexport const app = reset;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).not.toContain('api-qa-top-level-only');
  });

  it('rejects apps/api/src/main.ts importing __qa or qa-auth modules directly', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/infrastructure/auth/qa-auth-adapter.ts': 'export const qaAuth = {};\n',
      'apps/api/src/main.ts':
        "import { reset } from './__qa/reset.ts';\nimport { qaAuth } from './adapter/infrastructure/auth/qa-auth-adapter.ts';\nexport const main = [reset, qaAuth];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations.filter((name) => name === 'api-main-no-qa-imports')).toHaveLength(2);
  });

  it('rejects apps/api/src/main.ts reaching __qa transitively through app.ts', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/app.ts':
        "import { reset } from './__qa/reset.ts';\nexport const app = reset;\n",
      'apps/api/src/main.ts': "import { app } from './app.ts';\nexport const main = app;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-main-no-qa-imports');
  });

  it('allows apps/api/src/qa-main.ts to reach __qa and qa-auth modules', async () => {
    const root = createFixtureProject({
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/adapter/infrastructure/auth/qa-auth-adapter.ts': 'export const qaAuth = {};\n',
      'apps/api/src/app.ts': 'export const app = {};\n',
      'apps/api/src/main.ts': "import { app } from './app.ts';\nexport const main = app;\n",
      'apps/api/src/qa-main.ts':
        "import { reset } from './__qa/reset.ts';\nimport { qaAuth } from './adapter/infrastructure/auth/qa-auth-adapter.ts';\nimport { app } from './app.ts';\nexport const qaMain = [reset, qaAuth, app];\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).not.toContain('api-main-no-qa-imports');
  });

  it('rejects di importing presentation', async () => {
    const root = createFixtureProject({
      'apps/api/src/adapter/presentation/routes/clients.ts': 'export const routes = {};\n',
      'apps/api/src/adapter/di/container.ts':
        "import { routes } from '../presentation/routes/clients.ts';\nexport const bad = routes;\n",
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-di-no-presentation-or-qa');
  });

  it('rejects circular dependencies', async () => {
    const root = createFixtureProject({
      'apps/api/src/domain/a.ts': "import { b } from './b.ts';\nexport const a = () => b;\n",
      'apps/api/src/domain/b.ts': "import { a } from './a.ts';\nexport const b = () => a;\n",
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
        "import { apiFetch } from '../../shared/api-client.ts';\nexport const listClients = () => apiFetch();\n",
      'apps/web/src/features/clients/pages/ClientsPage.tsx':
        "import { listClients } from '../api.ts';\nexport const ClientsPage = () => listClients();\n",
      'apps/web/src/features/clients/index.ts':
        "export { ClientsPage } from './pages/ClientsPage.tsx';\n",
      'apps/web/src/routes/__root.tsx':
        "import { apiFetch } from '../shared/api-client.ts';\nexport const Root = () => apiFetch();\n",
      'apps/web/src/routes/clients/index.tsx':
        "import { ClientsPage } from '../../features/clients/index.ts';\nexport const Route = ClientsPage;\n",
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toEqual([]);
  });

  it('rejects cross-feature imports', async () => {
    const root = createFixtureProject({
      'apps/web/src/features/clients/api.ts': 'export const listClients = () => {};\n',
      'apps/web/src/features/invoices/api.ts':
        "import { listClients } from '../clients/api.ts';\nexport const bad = listClients;\n",
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toContain('web-no-cross-feature-imports');
  });

  it('rejects shared importing features and features importing routes', async () => {
    const root = createFixtureProject({
      'apps/web/src/routes/index.tsx': 'export const Home = () => {};\n',
      'apps/web/src/features/clients/api.ts':
        "import { Home } from '../../routes/index.tsx';\nexport const badFeature = Home;\n",
      'apps/web/src/shared/nav.ts':
        "import { badFeature } from '../features/clients/api.ts';\nexport const badShared = badFeature;\n",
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
      './http': './dist/http.js',
      './table': './dist/table.js',
    },
  }),
  'node_modules/@keel/runtime/dist/index.js': 'export const createScopedRepo = () => {};\n',
  'node_modules/@keel/runtime/dist/auth-context.type.js': 'export {};\n',
  'node_modules/@keel/runtime/dist/http-error.type.js': 'export {};\n',
  'node_modules/@keel/runtime/dist/pagination.browser.js': 'export const paginate = () => {};\n',
  'node_modules/@keel/runtime/dist/http.js': 'export const createKeelApp = () => {};\n',
  'node_modules/@keel/runtime/dist/table.js': 'export const newTable = () => {};\n',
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
    [
      'web-no-server-runtime-or-packages',
      "import { createKeelApp } from '@keel/runtime/http';\nexport const bad = createKeelApp;\n",
    ],
    [
      'web-no-server-runtime-or-packages',
      "import { newTable } from '@keel/runtime/table';\nexport const bad = newTable;\n",
    ],
    [
      'web-no-server-runtime-or-packages',
      "import type { KeelApp } from '@keel/runtime/http';\nexport type Bad = KeelApp;\n",
    ],
  ])('fires %s for apps/web importing: %s', async (ruleName, source) => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/web/src/features/clients/api.ts': source,
    });

    const violations = await runCruise(root, ['apps/web/src']);
    expect(violations).toContain(ruleName);
  });

  it.each([
    ["import { createKeelApp } from '@keel/runtime/http';\nexport const bad = createKeelApp;\n"],
    ["import { newTable } from '@keel/runtime/table';\nexport const bad = newTable;\n"],
  ])(
    'fires web-no-server-runtime-or-packages for unresolvable @keel/runtime server subpaths: %s',
    async (source) => {
      const root = createFixtureProject({ 'apps/web/src/features/clients/api.ts': source });

      const violations = await runCruise(root, ['apps/web/src']);
      expect(violations).toContain('web-no-server-runtime-or-packages');
    },
  );

  it('fires web-no-server-runtime-or-packages for a workspace-linked packages/runtime http or table source', async () => {
    const root = createFixtureProject({
      'packages/runtime/src/http.ts': 'export const createKeelApp = () => {};\n',
      'packages/runtime/src/table.ts': 'export const newTable = () => {};\n',
      'packages/runtime/src/auth-context.type.ts':
        'export type AuthContext = { readonly id: string };\n',
      'apps/web/src/features/clients/api.ts': [
        "import { createKeelApp } from '../../../../../packages/runtime/src/http.ts';",
        "import { newTable } from '../../../../../packages/runtime/src/table.ts';",
        "import type { AuthContext } from '../../../../../packages/runtime/src/auth-context.type.ts';",
        'export type Bad = AuthContext;',
        'export const bad = [createKeelApp, newTable];',
        '',
      ].join('\n'),
    });

    const violations = await runCruise(root, ['apps/web/src', 'packages/runtime']);
    expect(violations.filter((name) => name === 'web-no-server-runtime-or-packages')).toHaveLength(
      2,
    );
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
        "import { join } from '../../shared/path.ts';",
        "import { emit } from '../../shared/events.ts';",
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

describe('dependency-cruiser preset (API runtime boundary)', () => {
  const apiPackageJson = JSON.stringify({
    name: '@keel/api',
    dependencies: { 'drizzle-orm': '0.43.1', hono: '4.0.0', '@hono/zod-openapi': '1.0.0' },
    devDependencies: { '@electric-sql/pglite': '0.6.3', vitest: '3.0.0' },
  });
  const installedPackages = {
    'package.json': apiPackageJson,
    'node_modules/@electric-sql/pglite/package.json':
      '{"name":"@electric-sql/pglite","main":"index.js"}\n',
    'node_modules/@electric-sql/pglite/index.js': 'exports.PGlite = function PGlite() {};\n',
    'node_modules/vitest/package.json': '{"name":"vitest","main":"index.js"}\n',
    'node_modules/vitest/index.js': 'exports.vi = {};\n',
    'node_modules/drizzle-orm/package.json': '{"name":"drizzle-orm","main":"index.js"}\n',
    'node_modules/drizzle-orm/index.js': 'exports.sql = {};\n',
    'node_modules/drizzle-orm/pglite/index.js': 'exports.drizzle = function drizzle() {};\n',
    'node_modules/hono/package.json': '{"name":"hono","main":"index.js"}\n',
    'node_modules/hono/index.js': 'exports.Hono = function Hono() {};\n',
    'node_modules/hono/cors/index.js': 'exports.cors = function cors() {};\n',
    'node_modules/@hono/zod-openapi/package.json':
      '{"name":"@hono/zod-openapi","main":"index.js"}\n',
    'node_modules/@hono/zod-openapi/index.js': 'exports.createRoute = function createRoute() {};\n',
  };
  const clientPath = 'apps/api/src/adapter/infrastructure/db/client.ts';
  const clientTestPath = 'apps/api/src/adapter/infrastructure/db/client.test.ts';

  it('keeps allowing apps/api to import @keel/runtime/http and /table', async () => {
    const root = createFixtureProject({
      ...keelRuntimePackage,
      'apps/api/src/adapter/presentation/routes/clients.ts': [
        "import { createKeelApp } from '@keel/runtime/http';",
        "import { newTable } from '@keel/runtime/table';",
        'export const ok = [createKeelApp, newTable];',
        '',
      ].join('\n'),
    });

    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toEqual([]);
  });

  describe('api-usecase-interactor-tests-only-own-subject', () => {
    const interactorBase = {
      'apps/api/src/domain/client/client.ts': 'export interface Client { id: string; }\n',
      'apps/api/src/usecase/interfaces/container.ts':
        "import type { Client } from '../../domain/client/client.ts';\nexport interface IContainer { clients: Client[]; }\n",
      'apps/api/src/usecase/interactors/client-interactor.ts':
        "import type { IContainer } from '../interfaces/container.ts';\nexport const listClients = (container: IContainer) => container.clients;\n",
      'apps/api/src/usecase/interactors/invoice-interactor.ts':
        'export const listInvoices = () => [];\n',
      'apps/api/src/usecase/services/mailer.ts': 'export const send = () => {};\n',
      'apps/api/src/usecase/repositories/audit.ts': 'export const audit = () => {};\n',
      'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
      'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
      'apps/api/src/main.ts': 'export const main = 1;\n',
    };

    it('allows an interactor test to import its own subject, domain and usecase/interfaces', async () => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/interactors/client-interactor.test.ts': [
          "import { listClients } from './client-interactor.ts';",
          "import type { Client } from '../../domain/client/client.ts';",
          "import type { IContainer } from '../interfaces/container.ts';",
          'export const fake: IContainer = { clients: [] };',
          'export const run = (c: Client) => [listClients(fake), c];',
          '',
        ].join('\n'),
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it.each([
      [
        'another interactor',
        "import { listInvoices } from './invoice-interactor.ts';",
        'listInvoices',
      ],
      ['a service', "import { send } from '../services/mailer.ts';", 'send'],
      ['a repository', "import { audit } from '../repositories/audit.ts';", 'audit'],
      ['the adapter', "import { db } from '../../adapter/infrastructure/db/client.ts';", 'db'],
      ['__qa', "import { reset } from '../../__qa/reset.ts';", 'reset'],
      ['main.ts', "import { main } from '../../main.ts';", 'main'],
    ])('rejects an interactor test importing %s', async (_label, importLine, name) => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/interactors/client-interactor.test.ts': [
          "import { listClients } from './client-interactor.ts';",
          importLine,
          `export const run = [listClients, ${name}];`,
          '',
        ].join('\n'),
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual(['api-usecase-interactor-tests-only-own-subject']);
    });

    it('rejects a spec file importing a sibling interactor and a test importing the wrong subject', async () => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/interactors/client-interactor.spec.ts':
          "import { listInvoices } from './invoice-interactor.ts';\nexport const run = listInvoices;\n",
        'apps/api/src/usecase/interactors/invoice-interactor.test.tsx':
          "import { listClients } from './client-interactor.ts';\nexport const run = listClients;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([
        'api-usecase-interactor-tests-only-own-subject',
        'api-usecase-interactor-tests-only-own-subject',
      ]);
    });

    it('matches the subject of a test in a nested interactor directory', async () => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/interactors/billing/charge-interactor.ts':
          'export const charge = () => {};\n',
        'apps/api/src/usecase/interactors/billing/charge-interactor.test.ts':
          "import { charge } from './charge-interactor.ts';\nexport const run = charge;\n",
        'apps/api/src/usecase/interactors/billing/refund-interactor.test.ts':
          "import { charge } from './charge-interactor.ts';\nexport const run = charge;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual(['api-usecase-interactor-tests-only-own-subject']);
    });

    it('does not apply api-usecase-interactors-only-domain-and-interfaces to test files', async () => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/interactors/client-interactor.test.ts':
          "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const run = db;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).not.toContain('api-usecase-interactors-only-domain-and-interfaces');
      expect(violations).toContain('api-usecase-interactor-tests-only-own-subject');
    });

    it('keeps applying api-usecase-interactors-only-domain-and-interfaces to non-test interactors', async () => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/interactors/billing-interactor.ts':
          "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const run = db;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual(['api-usecase-interactors-only-domain-and-interfaces']);
    });

    it('does not apply to tests outside usecase/interactors', async () => {
      const root = createFixtureProject({
        ...interactorBase,
        'apps/api/src/usecase/services/mailer.test.ts':
          "import { send } from './mailer.ts';\nimport { listInvoices } from '../interactors/invoice-interactor.ts';\nexport const run = [send, listInvoices];\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).not.toContain('api-usecase-interactor-tests-only-own-subject');
    });
  });

  describe('api-runtime-no-dev-deps', () => {
    it('allows a type-only devDependency import in client.ts and a value import in client.test.ts', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        [clientPath]:
          "import type { PGlite } from '@electric-sql/pglite';\nexport type Handle = PGlite;\n",
        [clientTestPath]:
          "import { PGlite } from '@electric-sql/pglite';\nimport { vi } from 'vitest';\nexport const run = [PGlite, vi];\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it.each([
      [
        'a static value import',
        "import { PGlite } from '@electric-sql/pglite';\nexport const run = PGlite;\n",
        ['api-runtime-no-dev-deps'],
      ],
      [
        'a dynamic import',
        "export const load = () => import('@electric-sql/pglite');\n",
        ['api-runtime-no-dev-deps'],
      ],
      [
        'a side-effect import of a test runner',
        "import 'vitest';\nexport const run = 1;\n",
        ['api-packages-allowlist-test-only', 'api-runtime-no-dev-deps'],
      ],
    ])('rejects %s of a devDependency in production code', async (_label, source, expected) => {
      const root = createFixtureProject({ ...installedPackages, [clientPath]: source });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations.toSorted()).toEqual(expected);
    });

    it('also rejects a devDependency value import in a __qa module and a non-db production module', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        'apps/api/src/__qa/reset.ts':
          "import { PGlite } from '@electric-sql/pglite';\nexport const reset = PGlite;\n",
        'apps/api/src/qa-main.ts': "import { vi } from 'vitest';\nexport const qaMain = vi;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations.toSorted()).toEqual([
        'api-packages-allowlist-test-only',
        'api-runtime-no-dev-deps',
        'api-runtime-no-dev-deps',
      ]);
    });

    it('allows production dependencies and test/spec files importing devDependencies', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        'apps/api/src/adapter/infrastructure/db/repo.ts':
          "import { sql } from 'drizzle-orm';\nexport const q = sql;\n",
        'apps/api/src/adapter/infrastructure/db/repo.spec.ts':
          "import { vi } from 'vitest';\nimport { PGlite } from '@electric-sql/pglite';\nexport const q = [vi, PGlite];\n",
        'apps/api/src/adapter/infrastructure/db/repo.test.tsx':
          "import { vi } from 'vitest';\nexport const q = vi;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it('does not apply to apps/web production code', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        'apps/web/src/shared/dev.ts': "import { vi } from 'vitest';\nexport const dev = vi;\n",
      });

      const violations = await runCruise(root, ['apps/web/src']);
      expect(violations).not.toContain('api-runtime-no-dev-deps');
    });
  });

  describe('api-runtime-no-static-pglite-driver', () => {
    it('rejects a static value import of drizzle-orm/pglite in production code', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        [clientPath]:
          "import { drizzle } from 'drizzle-orm/pglite';\nexport const makeDb = drizzle;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual(['api-runtime-no-static-pglite-driver']);
    });

    it('rejects a static pglite driver import even when it is also imported dynamically', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        [clientPath]: [
          "import { drizzle } from 'drizzle-orm/pglite';",
          "export const load = () => import('drizzle-orm/pglite');",
          'export const makeDb = drizzle;',
          '',
        ].join('\n'),
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toContain('api-runtime-no-static-pglite-driver');
    });

    it('allows loading drizzle-orm/pglite with a dynamic import()', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        [clientPath]: [
          'export const loadPgliteDriver = async () => {',
          "  const { drizzle } = await import('drizzle-orm/pglite');",
          '  return drizzle;',
          '};',
          '',
        ].join('\n'),
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it('allows a type-only import of the pglite driver', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        [clientPath]:
          "import type { PgliteDatabase } from 'drizzle-orm/pglite';\nexport type Db = PgliteDatabase;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it('allows test files to import the pglite driver statically', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        [clientTestPath]:
          "import { drizzle } from 'drizzle-orm/pglite';\nexport const makeDb = drizzle;\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it('allows importing the drizzle-orm root and other non-pglite drivers', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        'node_modules/drizzle-orm/node-postgres/index.js':
          'exports.drizzle = function drizzle() {};\n',
        [clientPath]:
          "import { sql } from 'drizzle-orm';\nimport { drizzle } from 'drizzle-orm/node-postgres';\nexport const ok = [sql, drizzle];\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });
  });

  describe('api-no-direct-hono-import', () => {
    it.each([
      [
        'a route file',
        'apps/api/src/adapter/presentation/routes/clients.ts',
        "import { Hono } from 'hono';\nexport const bad = Hono;\n",
      ],
      [
        'a middleware file',
        'apps/api/src/adapter/presentation/middleware/cors.ts',
        "import { cors } from 'hono/cors';\nexport const bad = cors;\n",
      ],
      [
        'a __qa module',
        'apps/api/src/__qa/reset.ts',
        "import { Hono } from 'hono';\nexport const bad = Hono;\n",
      ],
      [
        'a test file',
        'apps/api/src/adapter/presentation/routes/clients.test.ts',
        "import { Hono } from 'hono';\nexport const bad = Hono;\n",
      ],
      [
        'a type-only import',
        'apps/api/src/adapter/presentation/routes/clients.type.ts',
        "import type { Context } from 'hono';\nexport type Bad = Context;\n",
      ],
    ])('rejects %s importing hono', async (_label, filePath, source) => {
      const root = createFixtureProject({ ...installedPackages, [filePath]: source });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toContain('api-no-direct-hono-import');
    });

    it('rejects hono even when it cannot be resolved from node_modules', async () => {
      const root = createFixtureProject({
        'apps/api/src/adapter/presentation/routes/clients.ts':
          "import { Hono } from 'hono';\nimport { cors } from 'hono/cors';\nexport const bad = [Hono, cors];\n",
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations.filter((name) => name === 'api-no-direct-hono-import')).toHaveLength(2);
    });

    it('allows @hono/zod-openapi, @keel/runtime/http and hono-like local modules', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        ...keelRuntimePackage,
        'apps/api/src/adapter/presentation/hono-like/client.ts': 'export const client = {};\n',
        'apps/api/src/adapter/presentation/routes/clients.ts': [
          "import { createRoute } from '@hono/zod-openapi';",
          "import { createKeelApp } from '@keel/runtime/http';",
          "import { client } from '../hono-like/client.ts';",
          'export const ok = [createRoute, createKeelApp, client];',
          '',
        ].join('\n'),
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toEqual([]);
    });

    it('does not apply to apps/web, where the web boundary rule applies instead', async () => {
      const root = createFixtureProject({
        ...installedPackages,
        'apps/web/src/shared/server.ts': "import { Hono } from 'hono';\nexport const bad = Hono;\n",
      });

      const violations = await runCruise(root, ['apps/web/src']);
      expect(violations).not.toContain('api-no-direct-hono-import');
      expect(violations).toContain('web-no-server-runtime-or-packages');
    });
  });

  describe('api-no-raw-db-driver-import', () => {
    it.each([
      [
        'repository importing pg',
        'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        "import { Pool } from 'pg';\nexport const bad = Pool;\n",
      ],
      [
        'route importing pg-pool',
        'apps/api/src/adapter/presentation/routes/clients.ts',
        "import Pool from 'pg-pool';\nexport const bad = Pool;\n",
      ],
      [
        'di container importing @electric-sql/pglite',
        'apps/api/src/adapter/di/container.ts',
        "import { PGlite } from '@electric-sql/pglite';\nexport const bad = PGlite;\n",
      ],
      [
        'usecase service importing postgres',
        'apps/api/src/usecase/services/billing-service.ts',
        "import postgres from 'postgres';\nexport const bad = postgres;\n",
      ],
      [
        'qa-main importing pg',
        'apps/api/src/qa-main.ts',
        "import { Pool } from 'pg';\nexport const bad = Pool;\n",
      ],
      [
        'type-only import of pg in repository',
        'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        "import type { Pool } from 'pg';\nexport type Bad = Pool;\n",
      ],
    ])('rejects %s', async (_label, filePath, source) => {
      const root = createFixtureProject({ ...installedPackages, [filePath]: source });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).toContain('api-no-raw-db-driver-import');
    });

    it.each([
      [
        'db/client.ts',
        'apps/api/src/adapter/infrastructure/db/client.ts',
        "import { Pool } from 'pg';\nimport type { PGlite } from '@electric-sql/pglite';\nexport type P = PGlite;\nexport const ok = Pool;\n",
      ],
      [
        'db/client.type.ts',
        'apps/api/src/adapter/infrastructure/db/client.type.ts',
        "import type { Pool } from 'pg';\nexport type Client = { readonly pool: Pool };\n",
      ],
      [
        '__qa module',
        'apps/api/src/__qa/seed.ts',
        "import { Pool } from 'pg';\nexport const ok = Pool;\n",
      ],
      [
        'test file',
        'apps/api/src/adapter/infrastructure/db/repositories/client-repository.test.ts',
        "import { PGlite } from '@electric-sql/pglite';\nexport const ok = PGlite;\n",
      ],
    ])('allows %s to import raw database drivers', async (_label, filePath, source) => {
      const root = createFixtureProject({
        ...installedPackages,
        'node_modules/pg/package.json': '{"name":"pg","main":"index.js"}\n',
        'node_modules/pg/index.js': 'exports.Pool = function Pool() {};\n',
        [filePath]: source,
      });

      const violations = await runCruise(root, ['apps/api/src']);
      expect(violations).not.toContain('api-no-raw-db-driver-import');
    });
  });
});

describe('dependency-cruiser preset (Monorepo Boundary)', () => {
  it('rejects shared package importing apps and apps importing each other', async () => {
    const root = createFixtureProject({
      'apps/api/src/app.ts': 'export const app = 1;\n',
      'apps/web/src/features/clients/api.ts':
        "import { app } from '../../../../api/src/app.ts';\nexport const bad = app;\n",
      'packages/shared/src/bad.ts':
        "import { app } from '../../../apps/api/src/app.ts';\nexport const bad = app;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toContain('shared-must-not-import-apps');
    expect(violations).toContain('no-cross-app-imports');
  });

  it('allows imports within the same app', async () => {
    const root = createFixtureProject({
      'apps/api/src/app.ts': "import { x } from './lib.ts';\nexport const app = x;\n",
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

const allowlistScopeFiles = {
  web: 'apps/web/src/main.tsx',
  api: 'apps/api/src/domain/client/client.ts',
  shared: 'packages/shared/src/index.ts',
  e2e: 'e2e/fixtures.ts',
  config: 'apps/web/vite.config.ts',
} as const;

const allowlistRuleFixtures = Object.fromEntries(
  Object.entries(allowlistScopeFiles).flatMap(([scope, path]) => {
    const files = {
      [path]: "import { merge } from 'lodash';\nexport const bad = merge;\n",
      'apps/api/src/entry.ts': `import '../../../${path}';\n`,
    };
    return [
      [`${scope}-packages-allowlist-unresolved`, files],
      [
        `${scope}-packages-allowlist`,
        {
          ...files,
          'node_modules/lodash/package.json': '{"name":"lodash","main":"index.js"}\n',
          'node_modules/lodash/index.js': 'exports.merge = {};\n',
        },
      ],
    ];
  }),
);

const ruleFixtures: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'no-unchecked-file-name-imports': {
    'packages/shared/src/value.min.ts': 'export const value = 1;\n',
    'packages/shared/src/index.ts': "export { value } from './value.min.ts';\n",
  },
  'src-imports-only-allowed-places': {
    'settings.ts': 'export const settings = 1;\n',
    'packages/shared/src/index.ts': "export { settings } from '../../../settings.ts';\n",
  },
  'src-imports-must-resolve': {
    'packages/shared/src/index.ts': "export { missing } from './missing.ts';\n",
  },
  'e2e-imports-only-allowed-places': {
    'settings.ts': 'export const settings = 1;\n',
    'e2e/fixtures.ts': "export { settings } from '../settings.ts';\n",
  },
  'e2e-imports-must-resolve': {
    'e2e/fixtures.ts': "export { missing } from './missing.ts';\n",
  },
  'e2e-must-not-import-apps': {
    'apps/api/src/domain/client/client.ts': 'export const limit = 1;\n',
    'e2e/fixtures.ts':
      "import { limit } from '../apps/api/src/domain/client/client.ts';\nexport const bad = limit;\n",
  },
  'no-circular': {
    'apps/api/src/domain/a.ts': "import { b } from './b.ts';\nexport const a = () => b;\n",
    'apps/api/src/domain/b.ts': "import { a } from './a.ts';\nexport const b = () => a;\n",
  },
  'api-domain-no-outer-layers': {
    'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
    'apps/api/src/domain/client/client.ts':
      "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const bad = db;\n",
  },
  'api-core-no-framework-or-orm': {
    'apps/api/src/domain/client/client.ts':
      "import { Hono } from 'hono';\nexport const bad = Hono;\n",
  },
  'api-usecase-interfaces-only-domain': {
    'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
    'apps/api/src/usecase/interfaces/container.ts':
      "import { interactor } from '../interactors/client-interactor.ts';\nexport const bad = interactor;\n",
  },
  'api-usecase-interactors-only-domain-and-interfaces': {
    'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
    'apps/api/src/usecase/interactors/client-interactor.ts':
      "import { svc } from '../services/external-service.ts';\nexport const bad = svc;\n",
  },
  'api-usecase-services-no-adapter-or-interactors': {
    'apps/api/src/adapter/infrastructure/db/client.ts': 'export const db = {};\n',
    'apps/api/src/usecase/services/external-service.ts':
      "import { db } from '../../adapter/infrastructure/db/client.ts';\nexport const bad = db;\n",
  },
  'api-usecase-repositories-no-adapter-or-upper': {
    'apps/api/src/usecase/services/external-service.ts': 'export const svc = {};\n',
    'apps/api/src/usecase/repositories/external-repository.ts':
      "import { svc } from '../services/external-service.ts';\nexport const bad = svc;\n",
  },
  'api-presentation-no-infrastructure-or-di': {
    'apps/api/src/adapter/di/container.ts': 'export const container = {};\n',
    'apps/api/src/adapter/presentation/routes/clients.ts':
      "import { container } from '../../di/container.ts';\nexport const bad = container;\n",
  },
  'api-infrastructure-no-presentation-di-or-interactors': {
    'apps/api/src/usecase/interactors/client-interactor.ts': 'export const interactor = {};\n',
    'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
      "import { interactor } from '../../../../usecase/interactors/client-interactor.ts';\nexport const bad = interactor;\n",
  },
  'api-di-no-presentation-or-qa': {
    'apps/api/src/adapter/presentation/routes/clients.ts': 'export const routes = {};\n',
    'apps/api/src/adapter/di/container.ts':
      "import { routes } from '../presentation/routes/clients.ts';\nexport const bad = routes;\n",
  },
  'api-qa-top-level-only': {
    'apps/api/src/domain/__qa/reset.ts': 'export const reset = {};\n',
    'apps/api/src/adapter/presentation/routes/clients.ts':
      "import { reset } from '../../../domain/__qa/reset.ts';\nexport const bad = reset;\n",
  },
  'api-main-no-qa-imports': {
    'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
    'apps/api/src/main.ts':
      "import { reset } from './__qa/reset.ts';\nexport const main = reset;\n",
  },
  'no-runtime-qa-outside-api-qa': {
    'apps/api/src/adapter/di/container.ts':
      "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const bad = createKeelQaApp;\n",
  },
  'no-runtime-archive-outside-archive-repositories': {
    'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
      "import { createScopedArchiveReader } from '@keel/runtime/archive';\nexport const bad = createScopedArchiveReader;\n",
  },
  'api-archive-repositories-only-from-di': {
    'apps/api/src/adapter/infrastructure/db/repositories/client-archive-repository.ts':
      'export const clientArchiveRepository = {};\n',
    'apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts':
      "import { clientArchiveRepository } from './client-archive-repository.ts';\nexport const bad = clientArchiveRepository;\n",
  },
  'api-repository-tests-no-fake-database': {
    'apps/api/src/adapter/infrastructure/db/repositories/client-repository.test.ts':
      "import { createFakeKeelDatabase } from '@keel/runtime/testing';\nexport const bad = createFakeKeelDatabase;\n",
  },
  'api-usecase-interactor-tests-only-own-subject': {
    'apps/api/src/usecase/interactors/invoice-interactor.ts':
      'export const listInvoices = () => [];\n',
    'apps/api/src/usecase/interactors/client-interactor.ts':
      'export const listClients = () => [];\n',
    'apps/api/src/usecase/interactors/client-interactor.test.ts':
      "import { listInvoices } from './invoice-interactor.ts';\nexport const bad = listInvoices;\n",
  },
  'api-runtime-no-dev-deps': {
    'package.json': '{"name":"fixture","devDependencies":{"vitest":"3.0.0"}}\n',
    'node_modules/vitest/package.json': '{"name":"vitest","main":"index.js"}\n',
    'node_modules/vitest/index.js': 'exports.vi = {};\n',
    'apps/api/src/adapter/infrastructure/db/client.ts':
      "import { vi } from 'vitest';\nexport const bad = vi;\n",
  },
  'api-runtime-no-static-pglite-driver': {
    'package.json': '{"name":"fixture","dependencies":{"drizzle-orm":"0.43.1"}}\n',
    'node_modules/drizzle-orm/package.json': '{"name":"drizzle-orm","main":"index.js"}\n',
    'node_modules/drizzle-orm/index.js': 'exports.sql = {};\n',
    'node_modules/drizzle-orm/pglite/index.js': 'exports.drizzle = function drizzle() {};\n',
    'apps/api/src/adapter/infrastructure/db/client.ts':
      "import { drizzle } from 'drizzle-orm/pglite';\nexport const bad = drizzle;\n",
  },
  'api-no-direct-hono-import': {
    'apps/api/src/adapter/presentation/routes/clients.ts':
      "import { Hono } from 'hono';\nexport const bad = Hono;\n",
  },
  'api-no-raw-db-driver-import': {
    'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
      "import { Pool } from 'pg';\nexport const bad = Pool;\n",
  },
  'web-no-cross-feature-imports': {
    'apps/web/src/features/clients/api.ts': 'export const listClients = () => {};\n',
    'apps/web/src/features/invoices/api.ts':
      "import { listClients } from '../clients/api.ts';\nexport const bad = listClients;\n",
  },
  'web-features-no-routes': {
    'apps/web/src/routes/index.tsx': 'export const Home = () => {};\n',
    'apps/web/src/features/clients/api.ts':
      "import { Home } from '../../routes/index.tsx';\nexport const bad = Home;\n",
  },
  'web-shared-no-features-or-routes': {
    'apps/web/src/features/clients/api.ts': 'export const listClients = () => {};\n',
    'apps/web/src/shared/nav.ts':
      "import { listClients } from '../features/clients/api.ts';\nexport const bad = listClients;\n",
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
      "import { app } from '../../../apps/api/src/app.ts';\nexport const bad = app;\n",
  },
  'no-cross-app-imports': {
    'apps/api/src/app.ts': 'export const app = 1;\n',
    'apps/web/src/features/clients/api.ts':
      "import { app } from '../../../../api/src/app.ts';\nexport const bad = app;\n",
  },
  'no-production-to-test-imports': {
    'apps/api/src/domain/client/bypass.test.ts': 'export const sneaky = 1;\n',
    'apps/api/src/domain/client/client.ts':
      "import { sneaky } from './bypass.test.ts';\nexport const bad = sneaky;\n",
  },
  'packages-only-shared-from': {
    'packages/x/src/a.ts': 'export const a = 1;\n',
    'packages/x/src/b.ts': "import { a } from './a.ts';\nexport const b = a;\n",
  },
  'packages-only-shared-orphan': {
    'packages/x/src/alone.ts': 'export const alone = 1;\n',
  },
  'packages-only-shared-to': {
    'packages/x/src/util.ts': 'export const util = 1;\n',
    'apps/api/src/domain/client/client.ts':
      "import { util } from '../../../../../packages/x/src/util.ts';\nexport const bad = util;\n",
  },
  'packages-must-not-import-apps': {
    'apps/api/src/app.ts': 'export const app = 1;\n',
    'packages/shared/src/bad.ts':
      "import { app } from '../../../apps/api/src/app.ts';\nexport const bad = app;\n",
  },
  'shared-no-node-builtins': {
    'packages/shared/src/fs.ts':
      "import { readFileSync } from 'node:fs';\nexport const bad = readFileSync;\n",
  },
  'shared-no-server-runtime-or-packages': {
    'packages/shared/src/db.ts': "import { Pool } from 'pg';\nexport const bad = Pool;\n",
  },
  'shared-runtime-no-qa-protocol': {
    'packages/shared/src/qa.ts':
      "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const bad = QA_TENANT_HEADER;\n",
  },
  'shared-runtime-no-dev-deps': {
    'package.json': JSON.stringify({
      name: 'fixture-root',
      devDependencies: { 'fake-dev-pkg': '1.0.0' },
    }),
    'node_modules/fake-dev-pkg/package.json': '{"name":"fake-dev-pkg","main":"index.js"}\n',
    'node_modules/fake-dev-pkg/index.js': 'module.exports = { x: 1 };\n',
    'packages/shared/src/dev.ts': "import { x } from 'fake-dev-pkg';\nexport const bad = x;\n",
  },
  ...allowlistRuleFixtures,
  'web-packages-allowlist-test-only': {
    'apps/web/src/main.tsx': "import { vi } from 'vitest';\nexport const bad = vi;\n",
  },
  'api-packages-allowlist-test-only': {
    'apps/api/src/app.ts': "import type { Mock } from 'vitest';\nexport type Bad = Mock;\n",
  },
  'shared-packages-allowlist-test-only': {
    'packages/shared/src/index.ts': "import { vi } from 'vitest';\nexport const bad = vi;\n",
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
      const targets = [
        ...new Set(Object.keys(files).map((path) => path.split('/')[0] ?? path)),
      ].filter((target) => ['apps', 'packages', 'e2e'].includes(target));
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
          "import { reset } from './__qa/reset.ts';\nexport const app = reset;\n",
      },
    },
    {
      label: 'apps/api/src/app.ts importing qa-auth',
      files: {
        'apps/api/src/adapter/presentation/middleware/qa-auth.ts':
          'export const qaAuth = () => undefined;\n',
        'apps/api/src/app.ts':
          "import { qaAuth } from './adapter/presentation/middleware/qa-auth.ts';\nexport const app = qaAuth;\n",
      },
    },
    {
      label: 'apps/api/src/app.type.ts importing __qa',
      files: {
        'apps/api/src/__qa/seed.type.ts': 'export type Seed = { readonly ok: boolean };\n',
        'apps/api/src/app.type.ts':
          "import type { Seed } from './__qa/seed.type.ts';\nexport type App = { readonly seed: Seed };\n",
      },
    },
    {
      label: 'apps/api/src/main.ts importing qa-auth directory',
      files: {
        'apps/api/src/adapter/presentation/qa-auth/session.ts':
          'export const qaSession = () => undefined;\n',
        'apps/api/src/main.ts':
          "import { qaSession } from './adapter/presentation/qa-auth/session.ts';\nexport const main = qaSession;\n",
      },
    },
    {
      label: 'apps/api/src/index.ts importing qa-auth',
      files: {
        'apps/api/src/adapter/presentation/middleware/qa-auth.ts':
          'export const qaAuth = () => undefined;\n',
        'apps/api/src/index.ts':
          "import { qaAuth } from './adapter/presentation/middleware/qa-auth.ts';\nexport const idx = qaAuth;\n",
      },
    },
    {
      label: 'apps/api/src/openapi-print.ts importing __qa',
      files: {
        'apps/api/src/__qa/reset.ts': 'export const reset = {};\n',
        'apps/api/src/openapi-print.ts':
          "import { reset } from './__qa/reset.ts';\nexport const print = reset;\n",
      },
    },
    {
      label: 'apps/api/src/main.type.ts importing __qa',
      files: {
        'apps/api/src/__qa/seed.type.ts': 'export type Seed = { readonly ok: boolean };\n',
        'apps/api/src/main.type.ts':
          "import type { Seed } from './__qa/seed.type.ts';\nexport type Main = { readonly seed: Seed };\n",
      },
    },
  ];

  it.each(appQaIsolationCases)('fires api-main-no-qa-imports for $label', async ({ files }) => {
    const root = createFixtureProject(files);
    const violations = await runCruise(root, ['apps/api/src']);
    expect(violations).toContain('api-main-no-qa-imports');
  });
});

describe('dependency-cruiser preset (no-production-to-test-imports)', () => {
  const productionToTestCases: readonly {
    readonly label: string;
    readonly targets: readonly string[];
    readonly files: Readonly<Record<string, string>>;
  }[] = [
    {
      label: 'apps/api/src 本番から *.test.ts を値 import',
      targets: ['apps'],
      files: {
        'apps/api/src/domain/client/bypass.test.ts': 'export const sneaky = () => 1;\n',
        'apps/api/src/domain/client/client.ts':
          "import { sneaky } from './bypass.test.ts';\nexport const run = sneaky;\n",
      },
    },
    {
      label: 'apps/api/src/__qa 本番から *.test.ts を値 import',
      targets: ['apps'],
      files: {
        'apps/api/src/__qa/qa-app.test.ts': 'export const helper = () => 1;\n',
        'apps/api/src/__qa/qa-app.ts':
          "import { helper } from './qa-app.test.ts';\nexport const run = helper;\n",
      },
    },
    {
      label: 'apps/web/src 本番から *.spec.tsx を値 import',
      targets: ['apps'],
      files: {
        'apps/web/src/features/clients/bypass.spec.tsx': 'export const helper = () => null;\n',
        'apps/web/src/features/clients/api.ts':
          "import { helper } from './bypass.spec.tsx';\nexport const run = helper;\n",
      },
    },
    {
      label: 'apps/worker/src 本番から *.test.mts を値 import',
      targets: ['apps'],
      files: {
        'apps/worker/src/job.test.mts': 'export const helper = () => 1;\n',
        'apps/worker/src/job.ts':
          "import { helper } from './job.test.mts';\nexport const run = helper;\n",
      },
    },
    {
      label: 'packages/shared/src 本番から *.test.ts を値 import',
      targets: ['packages'],
      files: {
        'packages/shared/src/index.test.ts': 'export const helper = () => 1;\n',
        'packages/shared/src/index.ts':
          "import { helper } from './index.test.ts';\nexport const run = helper;\n",
      },
    },
    {
      label: 'packages/other/src 本番から *.spec.mjs を値 import',
      targets: ['packages'],
      files: {
        'packages/other/src/util.spec.mjs': 'export const helper = () => 1;\n',
        'packages/other/src/util.ts':
          "import { helper } from './util.spec.mjs';\nexport const run = helper;\n",
      },
    },
    {
      label: 'apps/api/src から packages/shared/src の *.test.ts を横断 import',
      targets: ['apps', 'packages'],
      files: {
        'packages/shared/src/bypass.test.ts': 'export const helper = () => 1;\n',
        'apps/api/src/domain/client/client.ts':
          "import { helper } from '../../../../packages/shared/src/bypass.test.ts';\nexport const run = helper;\n",
      },
    },
    {
      label: 'e2e/fixtures.ts から *.spec.ts を import',
      targets: ['e2e'],
      files: {
        'e2e/smoke.spec.ts': 'export const helper = () => 1;\n',
        'e2e/fixtures.ts':
          "import { helper } from './smoke.spec.ts';\nexport const run = helper;\n",
      },
    },
    {
      label: 'src/index.ts から *.test.cjs を import',
      targets: ['src'],
      files: {
        'src/helper.test.cjs': 'module.exports = { helper: () => 1 };\n',
        'src/index.ts': "import mod from './helper.test.cjs';\nexport const run = mod;\n",
      },
    },
    {
      label: '型ファイル (*.type.ts) から *.type.test.ts を型専用 import',
      targets: ['packages'],
      files: {
        'packages/shared/src/index.type.test.ts': 'export type Secret = { readonly a: number };\n',
        'packages/shared/src/index.type.ts':
          "import type { Secret } from './index.type.test.ts';\nexport type Leaked = Secret;\n",
      },
    },
    {
      label: '本番ファイルから *.test.ts を再 export',
      targets: ['apps'],
      files: {
        'apps/web/src/shared/bypass.test.ts': 'export const sneaky = () => 1;\n',
        'apps/web/src/shared/util.ts': "export { sneaky } from './bypass.test.ts';\n",
      },
    },
    {
      label: '本番ファイルから *.test.ts を動的 import',
      targets: ['apps'],
      files: {
        'apps/web/src/shared/bypass.test.ts': 'export const sneaky = () => 1;\n',
        'apps/web/src/shared/util.ts': "export const load = () => import('./bypass.test.ts');\n",
      },
    },
    {
      label: '本番ファイルから *.test.d.ts を型専用 import',
      targets: ['packages'],
      files: {
        'packages/shared/src/fixture.test.d.ts': 'export type Fixture = { readonly id: string };\n',
        'packages/shared/src/index.ts':
          "import type { Fixture } from './fixture.test.d.ts';\nexport type Out = Fixture;\n",
      },
    },
  ];

  it.each(productionToTestCases)(
    '本番ファイルからテストファイルへの import を禁止する: $label',
    async ({ targets, files }) => {
      const root = createFixtureProject(files);
      const violations = await runCruise(root, targets);
      expect(violations).toContain('no-production-to-test-imports');
    },
  );

  it('テストファイル同士・テストから本番・名前に test を含む通常の本番ファイルの import は許可する', async () => {
    const root = createFixtureProject({
      'packages/shared/src/index.ts': 'export const sharedValue = 1;\n',
      'packages/shared/src/index.test.ts':
        "import { sharedValue } from './index.ts';\nexport const tested = sharedValue;\n",
      'packages/shared/src/extra.spec.ts':
        "import { tested } from './index.test.ts';\nexport const specVal = tested;\n",
      'apps/api/src/domain/client/attestation.ts': 'export const attest = () => true;\n',
      'apps/api/src/domain/client/client.ts':
        "import { attest } from './attestation.ts';\nexport const ok = attest();\n",
      'apps/web/src/features/clients/api.ts': 'export const getClients = () => [];\n',
      'apps/web/src/features/clients/api.test.ts':
        "import { getClients } from './api.ts';\nexport const run = getClients;\n",
      'apps/web/src/features/clients/api.spec.tsx':
        "import { run } from './api.test.ts';\nexport const specRun = run;\n",
      'e2e/fixtures.ts': 'export const baseFixture = 1;\n',
      'e2e/qa/clients.list.qa.spec.ts':
        "import { baseFixture } from '../fixtures.ts';\nexport const qaRun = baseFixture;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages', 'e2e']);
    expect(violations).not.toContain('no-production-to-test-imports');
  });
});

describe('dependency-cruiser preset (packages/shared boundary & non-shared ban)', () => {
  it('packages/shared 以外のパッケージから import すると packages-only-shared-from が発火する', async () => {
    const root = createFixtureProject({
      'node_modules/pg/package.json': '{"name":"pg","main":"index.js"}\n',
      'node_modules/pg/index.js': 'module.exports = {};\n',
      'packages/x/src/db.ts': "import pg from 'pg';\nexport const pool = pg;\n",
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toContain('packages-only-shared-from');
  });

  it('packages/shared 以外のパッケージに孤立ファイルを置いても packages-only-shared-orphan が発火する', async () => {
    const root = createFixtureProject({
      'packages/x/src/alone.ts': 'export const value = 1;\n',
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toContain('packages-only-shared-orphan');
  });

  it('apps から packages/shared 以外のパッケージを import すると packages-only-shared-to が発火する', async () => {
    const root = createFixtureProject({
      'packages/x/src/util.ts': 'export const helper = () => 1;\n',
      'apps/api/src/domain/client/client.ts':
        "import { helper } from '../../../../../packages/x/src/util.ts';\nexport const run = helper;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toContain('packages-only-shared-to');
  });

  it('packages/* から apps/* への import で packages-must-not-import-apps が発火する', async () => {
    const root = createFixtureProject({
      'apps/api/src/app.ts': 'export const app = 1;\n',
      'packages/x/src/leak.ts':
        "import { app } from '../../../apps/api/src/app.ts';\nexport const bad = app;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toContain('packages-must-not-import-apps');
  });

  it('packages/shared/src から Node.js 組み込みを import すると shared-no-node-builtins が発火する', async () => {
    const root = createFixtureProject({
      'packages/shared/src/fs.ts':
        "import { readFileSync } from 'node:fs';\nexport const read = readFileSync;\n",
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toContain('shared-no-node-builtins');
  });

  it.each([
    ['pg', "import { Pool } from 'pg';\nexport const x = Pool;\n"],
    ['pg-pool', "import Pool from 'pg-pool';\nexport const x = Pool;\n"],
    [
      '@electric-sql/pglite',
      "import { PGlite } from '@electric-sql/pglite';\nexport const x = PGlite;\n",
    ],
    ['postgres', "import postgres from 'postgres';\nexport const x = postgres;\n"],
    ['drizzle-orm', "import { sql } from 'drizzle-orm';\nexport const x = sql;\n"],
    ['hono', "import { Hono } from 'hono';\nexport const x = Hono;\n"],
    [
      '@hono/zod-openapi',
      "import { OpenAPIHono } from '@hono/zod-openapi';\nexport const x = OpenAPIHono;\n",
    ],
    [
      '@keel/runtime ルート',
      "import { scopedRepo } from '@keel/runtime';\nexport const x = scopedRepo;\n",
    ],
    [
      '@keel/runtime/http',
      "import { createKeelApp } from '@keel/runtime/http';\nexport const x = createKeelApp;\n",
    ],
    [
      '@keel/runtime/table',
      "import { keelBaseColumns } from '@keel/runtime/table';\nexport const x = keelBaseColumns;\n",
    ],
    [
      '@keel/runtime/testing',
      "import { createFakeDb } from '@keel/runtime/testing';\nexport const x = createFakeDb;\n",
    ],
  ])(
    'packages/shared/src からサーバー専用・DB ドライバ (%s) を import すると shared-no-server-runtime-or-packages が発火する',
    async (_label, code) => {
      const root = createFixtureProject({
        'packages/shared/src/bad.ts': code,
      });

      const violations = await runCruise(root, ['packages']);
      expect(violations).toContain('shared-no-server-runtime-or-packages');
    },
  );

  it('packages/shared/src 本番から @keel/runtime/qa-protocol を import すると shared-runtime-no-qa-protocol が発火する', async () => {
    const root = createFixtureProject({
      'packages/shared/src/qa.ts':
        "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const h = QA_TENANT_HEADER;\n",
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toContain('shared-runtime-no-qa-protocol');
  });

  it('packages/shared/src 本番から devDependencies を import すると（型専用含む）shared-runtime-no-dev-deps が発火する', async () => {
    const root = createFixtureProject({
      'package.json': JSON.stringify({
        name: 'fixture-root',
        devDependencies: { 'fake-dev-pkg': '1.0.0' },
      }),
      'node_modules/fake-dev-pkg/package.json': '{"name":"fake-dev-pkg","main":"index.js"}\n',
      'node_modules/fake-dev-pkg/index.js': 'module.exports = { x: 1 };\n',
      'packages/shared/src/dev.ts':
        "import type { Foo } from 'fake-dev-pkg';\nexport type Out = Foo;\n",
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toContain('shared-runtime-no-dev-deps');
  });

  it('packages/shared/src の正当なブラウザ安全 import（record-id 含む）とテストの devDependencies import を許可する', async () => {
    const root = createFixtureProject({
      'package.json': JSON.stringify({
        name: 'fixture-root',
        dependencies: { zod: '3.25.0', neverthrow: '8.2.0', '@keel/runtime': '0.1.0' },
        devDependencies: { vitest: '3.2.4' },
      }),
      'node_modules/zod/package.json': '{"name":"zod","main":"index.js"}\n',
      'node_modules/zod/index.js': 'module.exports = { z: {} };\n',
      'node_modules/neverthrow/package.json': '{"name":"neverthrow","main":"index.js"}\n',
      'node_modules/neverthrow/index.js': 'module.exports = { ok: () => 1 };\n',
      'node_modules/vitest/package.json': '{"name":"vitest","main":"index.js"}\n',
      'node_modules/vitest/index.js': 'module.exports = { describe: () => {} };\n',
      'node_modules/@keel/runtime/package.json': JSON.stringify({
        name: '@keel/runtime',
        exports: {
          './auth-context': './dist/auth-context.type.js',
          './http-error': './dist/http-error.type.js',
          './pagination': './dist/pagination.browser.js',
          './idempotency': './dist/idempotency.browser.js',
          './record-id': './dist/record-id.js',
          './qa-protocol': './dist/qa-protocol.js',
        },
      }),
      'node_modules/@keel/runtime/dist/auth-context.type.js': 'export const TenantIdSchema = {};\n',
      'node_modules/@keel/runtime/dist/http-error.type.js': 'export const HttpErrorSchema = {};\n',
      'node_modules/@keel/runtime/dist/pagination.browser.js':
        'export const PaginationSchema = {};\n',
      'node_modules/@keel/runtime/dist/idempotency.browser.js': 'export const KeySchema = {};\n',
      'node_modules/@keel/runtime/dist/record-id.js':
        'export const newRecordIdSchema = () => ({});\n',
      'node_modules/@keel/runtime/dist/qa-protocol.js': 'export const QA_TENANT_HEADER = "x";\n',
      'packages/shared/src/index.type.ts': [
        "import { z } from 'zod';",
        "import { ok } from 'neverthrow';",
        "import { TenantIdSchema } from '@keel/runtime/auth-context';",
        "import { HttpErrorSchema } from '@keel/runtime/http-error';",
        "import { PaginationSchema } from '@keel/runtime/pagination';",
        "import { KeySchema } from '@keel/runtime/idempotency';",
        "import { newRecordIdSchema } from '@keel/runtime/record-id';",
        'export const all = [z, ok, TenantIdSchema, HttpErrorSchema, PaginationSchema, KeySchema, newRecordIdSchema];',
        '',
      ].join('\n'),
      'packages/shared/src/index.ts': "export { all } from './index.type.ts';\n",
      'packages/shared/src/index.test.ts': [
        "import { describe } from 'vitest';",
        "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';",
        "import { all } from './index.ts';",
        'export const t = [describe, QA_TENANT_HEADER, all];',
        '',
      ].join('\n'),
      'apps/api/src/domain/client/client.ts':
        "import { all } from '../../../../../packages/shared/src/index.ts';\nexport const used = all;\n",
    });

    const violations = await runCruise(root, ['apps', 'packages']);
    expect(violations).toEqual([]);
  });

  it('ルートの devDependencies と packages/shared の dependencies の両方に zod がある場合は許可する', async () => {
    const root = createFixtureProject({
      'package.json': JSON.stringify({
        name: 'fixture-root',
        devDependencies: { zod: '3.25.0' },
      }),
      'packages/shared/package.json': JSON.stringify({
        name: '@fixture/shared',
        dependencies: { zod: '3.25.0' },
      }),
      'node_modules/zod/package.json': '{"name":"zod","main":"index.js"}\n',
      'node_modules/zod/index.js': 'module.exports = { z: {} };\n',
      'packages/shared/src/index.ts': "import { z } from 'zod';\nexport const schema = z;\n",
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toEqual([]);
  });

  it('packages/shared の peerDependencies と devDependencies の両方に neverthrow がある場合は許可する', async () => {
    const root = createFixtureProject({
      'package.json': JSON.stringify({ name: 'fixture-root' }),
      'packages/shared/package.json': JSON.stringify({
        name: '@fixture/shared',
        peerDependencies: { neverthrow: '8.2.0' },
        devDependencies: { neverthrow: '8.2.0' },
      }),
      'node_modules/neverthrow/package.json': '{"name":"neverthrow","main":"index.js"}\n',
      'node_modules/neverthrow/index.js': 'module.exports = { ok: () => 1 };\n',
      'packages/shared/src/index.ts': "import { ok } from 'neverthrow';\nexport const val = ok;\n",
    });

    const violations = await runCruise(root, ['packages']);
    expect(violations).toEqual([]);
  });
});

const repositoryConfigPath = fileURLToPath(
  new URL('../../../.dependency-cruiser.cjs', import.meta.url),
);

const RUNTIME_MANIFEST = 'packages/runtime/package.json';

const RUNTIME_ENTRY_ENVIRONMENTS = 'packages/runtime/entry-environments.json';

const readRepositoryFile = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

const readRuntimeExports = () =>
  z
    .object({ exports: z.record(z.string(), z.unknown()) })
    .parse(JSON.parse(readRepositoryFile(RUNTIME_MANIFEST))).exports;

async function runRepositoryCruise(
  root: string,
  targets: readonly string[],
  configPath = repositoryConfigPath,
): Promise<string[]> {
  const config = await extractDepcruiseConfig(configPath);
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

describe.each([
  ['プリセット dependency-cruiser.cjs', presetPath],
  ['ルート .dependency-cruiser.cjs', repositoryConfigPath],
])('%s の規則の強さ', (_label, configPath) => {
  it('forbidden の全部の規則の severity が error である', async () => {
    const { forbidden = [] } = await extractDepcruiseConfig(configPath);
    const weakRules = forbidden.flatMap(({ name, severity = '指定なし' }) =>
      severity === 'error' ? [] : [{ name, severity }],
    );
    expect(forbidden.length).toBeGreaterThan(0);
    expect(weakRules).toEqual([]);
  });

  it('forbidden の外に規則を置く allowed・required が無い', async () => {
    const { allowed, required } = await extractDepcruiseConfig(configPath);
    expect({ allowed, required }).toEqual({ allowed: undefined, required: undefined });
  });
});

describe('repository dependency-cruiser (package-testing-dir-only-in-tests)', () => {
  const testingHelpers = {
    'packages/eslint-plugin/src/testing/rule-tester.ts': 'export const newRuleTester = () => {};\n',
    'packages/eslint-plugin/src/testing/bypass-matrix.type.ts':
      'export type BypassCase = { readonly code: string };\n',
    'packages/eslint-plugin/src/testing/bypass-matrix.ts':
      "import type { BypassCase } from './bypass-matrix.type.ts';\nexport const cases: readonly BypassCase[] = [];\n",
  };

  it.each([
    [
      '同一パッケージの本番ルールから src/testing/ を値 import する',
      {
        ...testingHelpers,
        'packages/eslint-plugin/src/rules/sample.ts':
          "import { newRuleTester } from '../testing/rule-tester.ts';\nexport const bad = newRuleTester;\n",
      },
    ],
    [
      '同一パッケージの index.ts から src/testing/ を再 export する',
      {
        ...testingHelpers,
        'packages/eslint-plugin/src/index.ts':
          "export { newRuleTester } from './testing/rule-tester.ts';\n",
      },
    ],
    [
      '同一パッケージの本番コードから src/testing/ を型専用 import する',
      {
        ...testingHelpers,
        'packages/eslint-plugin/src/rules/sample.ts':
          "import type { BypassCase } from '../testing/bypass-matrix.type.ts';\nexport type Bad = BypassCase;\n",
      },
    ],
    [
      '他パッケージの本番コードから src/testing/ を import する',
      {
        ...testingHelpers,
        'packages/runtime/src/sample.ts':
          "import { newRuleTester } from '../../eslint-plugin/src/testing/rule-tester.ts';\nexport const bad = newRuleTester;\n",
      },
    ],
  ])('本番コードからの packages/*/src/testing/** import を禁止する: %s', async (_label, files) => {
    const root = createFixtureProject(files);
    const violations = await runRepositoryCruise(root, ['packages']);
    expect(violations).toContain('package-testing-dir-only-in-tests');
  });

  it('テストファイルと src/testing/ 内部同士の import は許可する', async () => {
    const root = createFixtureProject({
      ...testingHelpers,
      'packages/eslint-plugin/src/rules/sample.test.ts':
        "import { newRuleTester } from '../testing/rule-tester.ts';\nexport const ok = newRuleTester;\n",
      'packages/eslint-plugin/src/rules/sample.spec.ts':
        "import { cases } from '../testing/bypass-matrix.ts';\nexport const ok = cases;\n",
      'packages/eslint-plugin/src/rules/sample.test.mjs':
        "import { newRuleTester } from '../testing/rule-tester.ts';\nexport const ok = newRuleTester;\n",
      'packages/eslint-plugin/src/testing/rule-tester.test.ts':
        "import { newRuleTester } from './rule-tester.ts';\nexport const ok = newRuleTester;\n",
    });

    const violations = await runRepositoryCruise(root, ['packages']);
    expect(violations).not.toContain('package-testing-dir-only-in-tests');
  });
});

describe('repository dependency-cruiser (ui-runtime-browser-subpaths-only)', () => {
  const runtimeSources = {
    'packages/runtime/src/table.ts': 'export const keelBaseColumns = () => {};\n',
  };
  const installedRuntime = {
    'node_modules/@keel/runtime/package.json': JSON.stringify({
      name: '@keel/runtime',
      type: 'module',
      main: './dist/index.js',
      exports: {
        '.': './dist/index.js',
        './archive': './dist/archive.js',
        './future': './dist/future.js',
        './http-error': './dist/http-error.type.js',
        './idempotency': './dist/idempotency.browser.js',
      },
    }),
    'node_modules/@keel/runtime/dist/index.js': 'export const createKeelDatabase = () => {};\n',
    'node_modules/@keel/runtime/dist/archive.js':
      'export const createScopedArchiveReader = () => {};\n',
    'node_modules/@keel/runtime/dist/future.js': 'export const future = () => {};\n',
    'node_modules/@keel/runtime/dist/http-error.type.js':
      'export const ApiErrorResponseSchema = {};\n',
    'node_modules/@keel/runtime/dist/idempotency.browser.js':
      'export const parseIdempotencyKey = () => {};\n',
  };
  const resolutions = [
    ['ルートが dist に解決される場合', installedRuntime],
    ['解決できない場合', {}],
  ] as const;
  const forbiddenImports = [
    [
      'サーバー専用のサブパス',
      "import { createScopedArchiveReader } from '@keel/runtime/archive';\nexport const bad = createScopedArchiveReader;\n",
    ],
    [
      'ルートからの型だけの import',
      "import type { AppError } from '@keel/runtime';\nexport type Bad = AppError;\n",
    ],
    [
      '@keel/runtime の exports に無いサブパス',
      "import { future } from '@keel/runtime/future';\nexport const bad = future;\n",
    ],
    [
      '相対パス',
      "import { keelBaseColumns } from '../../runtime/src/table.ts';\nexport const bad = keelBaseColumns;\n",
    ],
  ] as const;

  it.each(
    resolutions.flatMap(([resolution, installed]) =>
      forbiddenImports.map(([label, code]) => [label, resolution, installed, code] as const),
    ),
  )(
    'packages/ui/src からの @keel/runtime の import を禁止する: %s（%s）',
    async (_label, _resolution, installed, code) => {
      const root = createFixtureProject({
        ...installed,
        ...runtimeSources,
        'packages/ui/src/bad.ts': code,
      });

      expect(await runRepositoryCruise(root, ['packages'])).toEqual([
        'ui-runtime-browser-subpaths-only',
      ]);
    },
  );

  it.each(resolutions)(
    'ブラウザから使えるサブパスの import と、runtime の中の import は許可する（%s）',
    async (_label, installed) => {
      const root = createFixtureProject({
        ...installed,
        ...runtimeSources,
        'packages/ui/src/use-app-mutation.ts':
          "import { ApiErrorResponseSchema } from '@keel/runtime/http-error';\nimport { parseIdempotencyKey } from '@keel/runtime/idempotency';\nexport const ok = [ApiErrorResponseSchema, parseIdempotencyKey];\n",
        'packages/runtime/src/keel-table.ts':
          "import { keelBaseColumns } from './table.ts';\nexport const ok = keelBaseColumns;\n",
      });

      expect(await runRepositoryCruise(root, ['packages'])).toEqual([]);
    },
  );
});

describe('@keel/runtime の入口の分類（ブラウザ可／サーバー専用）', () => {
  it('exports のすべての入口が、どちらか片方の一覧にちょうど 1 回だけ載っている', () => {
    const { browser, serverOnly } = z
      .object({ browser: z.array(z.string()), serverOnly: z.array(z.string()) })
      .strict()
      .parse(JSON.parse(readRepositoryFile(RUNTIME_ENTRY_ENVIRONMENTS)));

    expect([...browser, ...serverOnly].toSorted()).toEqual(
      Object.keys(readRuntimeExports()).toSorted(),
    );
  });

  it('exports に足しただけで分類していない入口は、packages/ui/src から import できない', async () => {
    const root = createFixtureProject({
      '.dependency-cruiser.cjs': readRepositoryFile('.dependency-cruiser.cjs'),
      [RUNTIME_ENTRY_ENVIRONMENTS]: readRepositoryFile(RUNTIME_ENTRY_ENVIRONMENTS),
      [RUNTIME_MANIFEST]: JSON.stringify({
        exports: { ...readRuntimeExports(), './future': './dist/future.js' },
      }),
      'packages/ui/src/bad.ts':
        "import { future } from '@keel/runtime/future';\nexport const bad = future;\n",
      'packages/ui/src/ok.ts':
        "import { ApiErrorResponseSchema } from '@keel/runtime/http-error';\nexport const ok = ApiErrorResponseSchema;\n",
    });

    expect(
      await runRepositoryCruise(root, ['packages'], join(root, '.dependency-cruiser.cjs')),
    ).toEqual(['ui-runtime-browser-subpaths-only']);
  });
});

describe('dependency-cruiser preset (@keel/runtime/qa boundary)', () => {
  const runtimeQaPackage = {
    'package.json': JSON.stringify({
      name: 'fixture',
      dependencies: { '@keel/runtime': '0.1.0' },
    }),
    'node_modules/@keel/runtime/package.json': JSON.stringify({
      name: '@keel/runtime',
      type: 'module',
      exports: {
        '.': './dist/index.js',
        './qa': './dist/qa.js',
        './qa-protocol': './dist/qa-protocol.js',
      },
    }),
    'node_modules/@keel/runtime/dist/index.js': 'export const createKeelDatabase = () => {};\n',
    'node_modules/@keel/runtime/dist/qa.js': 'export const createKeelQaApp = () => {};\n',
    'node_modules/@keel/runtime/dist/qa-protocol.js':
      'export const QA_TENANT_HEADER = "x-keel-tenant-id";\n',
  };

  it.each([
    ['解決できる場合', runtimeQaPackage],
    ['解決できない場合', {}],
  ])(
    '非 QA の API エントリポイントから @keel/runtime/qa への到達を禁止する（%s）',
    async (_label, installed) => {
      for (const entrypoint of [
        'apps/api/src/main.ts',
        'apps/api/src/app.ts',
        'apps/api/src/index.ts',
        'apps/api/src/openapi-print.ts',
      ]) {
        const root = createFixtureProject({
          ...installed,
          'apps/api/src/adapter/di/container.ts':
            "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const qa = createKeelQaApp;\n",
          [entrypoint]:
            "import { qa } from './adapter/di/container.ts';\nexport const entry = qa;\n",
        });

        const violations = await runCruise(root, ['apps/api/src']);
        expect(violations).toContain('api-main-no-qa-imports');
        expect(violations).toContain('no-runtime-qa-outside-api-qa');
      }
    },
  );

  it.each([
    [
      '値 import',
      "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const qa = createKeelQaApp;\n",
    ],
    [
      '型専用 import',
      "import type { KeelQaApp } from '@keel/runtime/qa';\nexport type Qa = KeelQaApp;\n",
    ],
    ['再 export', "export * from '@keel/runtime/qa';\n"],
  ])(
    '__qa と qa-main.ts 以外の本番ファイルから @keel/runtime/qa を禁止する: %s',
    async (_label, code) => {
      for (const [target, filePath] of [
        ['apps/api/src', 'apps/api/src/adapter/presentation/routes/clients.ts'],
        ['apps/worker/src', 'apps/worker/src/qa-main.ts'],
        ['apps/web/src', 'apps/web/src/shared/qa-auth.ts'],
        ['packages/shared/src', 'packages/shared/src/index.ts'],
        ['e2e', 'e2e/fixtures.ts'],
      ] as const) {
        const root = createFixtureProject({
          ...runtimeQaPackage,
          [filePath]: code,
        });

        const violations = await runCruise(root, [target]);
        expect({ filePath, violations }).toEqual({
          filePath,
          violations: expect.arrayContaining(['no-runtime-qa-outside-api-qa']),
        });
      }
    },
  );

  it('apps/web/src と packages/shared/src からの @keel/runtime/qa import はサーバー専用ルールでも禁止する', async () => {
    const webRoot = createFixtureProject({
      ...runtimeQaPackage,
      'apps/web/src/shared/qa-auth.ts':
        "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const qa = createKeelQaApp;\n",
    });
    expect(await runCruise(webRoot, ['apps/web/src'])).toContain(
      'web-no-server-runtime-or-packages',
    );

    const sharedRoot = createFixtureProject({
      ...runtimeQaPackage,
      'packages/shared/src/index.ts':
        "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const qa = createKeelQaApp;\n",
    });
    expect(await runCruise(sharedRoot, ['packages/shared/src'])).toContain(
      'shared-no-server-runtime-or-packages',
    );
  });

  it('apps/api/src/__qa/**・apps/api/src/qa-main.ts・テストファイルからの @keel/runtime/qa と許可先の @keel/runtime/qa-protocol は許可する', async () => {
    const root = createFixtureProject({
      ...runtimeQaPackage,
      'apps/api/src/__qa/qa-app.ts':
        "import { createKeelQaApp } from '@keel/runtime/qa';\nimport { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const qa = [createKeelQaApp, QA_TENANT_HEADER];\n",
      'apps/api/src/qa-main.ts':
        "import { createKeelQaApp } from '@keel/runtime/qa';\nimport { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const qa = [createKeelQaApp, QA_TENANT_HEADER];\n",
      'apps/api/src/app.test.ts':
        "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const qa = createKeelQaApp;\n",
      'apps/web/src/shared/qa-auth.ts':
        "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const h = QA_TENANT_HEADER;\n",
    });

    const violations = await runCruise(root, ['apps/api/src', 'apps/web/src']);
    expect(violations).toEqual([]);
  });
});

describe('dependency-cruiser preset (api-repository-tests-no-fake-database)', () => {
  const RULE = 'api-repository-tests-no-fake-database';
  const INFRASTRUCTURE = 'apps/api/src/adapter/infrastructure';
  const REPOSITORY_TEST = `${INFRASTRUCTURE}/db/repositories/client-repository.test.ts`;
  const VALUE_IMPORT =
    "import { createFakeKeelDatabase } from '@keel/runtime/testing';\nexport const db = createFakeKeelDatabase;\n";
  const runtimeTestingPackage = {
    'node_modules/@keel/runtime/package.json': JSON.stringify({
      name: '@keel/runtime',
      type: 'module',
      exports: { '.': './dist/index.js', './testing': './dist/testing.js' },
    }),
    'node_modules/@keel/runtime/dist/index.js': 'export const createKeelDatabase = () => {};\n',
    'node_modules/@keel/runtime/dist/testing.js':
      'export const createFakeKeelDatabase = () => {};\n',
  };

  describe.each([
    ['インストール済み', runtimeTestingPackage],
    ['未インストール', {}],
  ])('@keel/runtime が%s', (_label, installed) => {
    it('リポジトリ・スキーマのテストからの import を、置き場所・拡張子・書き方によらず禁止する', async () => {
      const files = {
        [REPOSITORY_TEST]: VALUE_IMPORT,
        [`${INFRASTRUCTURE}/db/repositories/client-repository.spec.ts`]: VALUE_IMPORT,
        [`${INFRASTRUCTURE}/db/repositories/client-repository.test.tsx`]: VALUE_IMPORT,
        [`${INFRASTRUCTURE}/db/repositories/billing/invoice-repository.test.ts`]: VALUE_IMPORT,
        [`${INFRASTRUCTURE}/db/schema.test.ts`]: VALUE_IMPORT,
        [`${INFRASTRUCTURE}/mail/mailer.test.ts`]: VALUE_IMPORT,
        [`${INFRASTRUCTURE}/db/type-only.test.ts`]:
          "import type { createFakeKeelDatabase } from '@keel/runtime/testing';\nexport type Db = ReturnType<typeof createFakeKeelDatabase>;\n",
        [`${INFRASTRUCTURE}/db/dynamic.test.ts`]:
          "export const load = () => import('@keel/runtime/testing');\n",
        [`${INFRASTRUCTURE}/db/other-names.test.ts`]:
          "import { createFakeRepositories, readTxNow } from '@keel/runtime/testing';\nexport const names = [createFakeRepositories, readTxNow];\n",
      };
      const root = createFixtureProject({ ...installed, ...files });

      const violations = await listViolations(root, ['apps/api/src']);

      expect(violations.toSorted((a, b) => a.from.localeCompare(b.from))).toEqual(
        Object.keys(files)
          .toSorted((a, b) => a.localeCompare(b))
          .map((from) => ({ rule: RULE, from })),
      );
    });

    it.each([
      [
        '同じディレクトリのテスト名の補助ファイル',
        `${INFRASTRUCTURE}/db/repositories/fake.test.ts`,
      ],
      ['同じディレクトリのテスト名でない補助ファイル', `${INFRASTRUCTURE}/db/repositories/fake.ts`],
      [
        'infrastructure の外のテスト名の補助ファイル',
        'apps/api/src/usecase/interfaces/fake.test.ts',
      ],
    ])('%s を経由した import も禁止する', async (_name, helperPath) => {
      const root = createFixtureProject({
        ...installed,
        [helperPath]: VALUE_IMPORT,
        [REPOSITORY_TEST]: `import { db } from '${relative(dirname(REPOSITORY_TEST), helperPath).replace(/^(?!\.)/, './')}';\nexport const x = db;\n`,
      });

      const violations = await listViolations(root, ['apps/api/src']);

      expect(violations).toContainEqual({ rule: RULE, from: REPOSITORY_TEST });
    });
  });

  it.each([
    ['node_modules の dist', '@keel/runtime/dist/testing.js'],
    [
      'ワークスペースの packages/runtime/src',
      '../../../../../../../packages/runtime/src/testing.ts',
    ],
  ])('%s のファイルに解決される import も禁止する', async (_name, specifier) => {
    const root = createFixtureProject({
      ...runtimeTestingPackage,
      'packages/runtime/src/testing.ts': 'export const createFakeKeelDatabase = () => {};\n',
      [REPOSITORY_TEST]: `import { createFakeKeelDatabase } from '${specifier}';\nexport const db = createFakeKeelDatabase;\n`,
    });

    expect(await listViolations(root, ['apps/api/src'])).toContainEqual({
      rule: RULE,
      from: REPOSITORY_TEST,
    });
  });

  it('ほかの層のテスト（HTTP・ユースケース・QA・配線）からの import は許可する', async () => {
    const root = createFixtureProject({
      ...runtimeTestingPackage,
      'apps/api/src/app.test.ts': VALUE_IMPORT,
      'apps/api/src/usecase/interactors/client-interactor.test.ts': VALUE_IMPORT,
      'apps/api/src/adapter/presentation/routes/clients.test.ts': VALUE_IMPORT,
      'apps/api/src/adapter/di/container.test.ts': VALUE_IMPORT,
      'apps/api/src/__qa/qa-app.test.ts': VALUE_IMPORT,
    });

    expect(await listViolations(root, ['apps/api/src'])).toEqual([]);
  });

  it('PGlite と本物のリポジトリで書いたリポジトリのテストは許可する', async () => {
    const root = createFixtureProject({
      ...runtimeTestingPackage,
      'node_modules/@electric-sql/pglite/package.json':
        '{"name":"@electric-sql/pglite","main":"index.js"}\n',
      'node_modules/@electric-sql/pglite/index.js': 'exports.PGlite = function PGlite() {};\n',
      'node_modules/drizzle-orm/package.json': '{"name":"drizzle-orm","main":"index.js"}\n',
      'node_modules/drizzle-orm/index.js': 'exports.sql = {};\n',
      'node_modules/drizzle-orm/pglite/index.js': 'exports.drizzle = function drizzle() {};\n',
      [`${INFRASTRUCTURE}/db/repositories/client-repository.ts`]:
        "import { createKeelDatabase } from '@keel/runtime';\nexport const newClientRepository = createKeelDatabase;\n",
      [REPOSITORY_TEST]:
        "import { PGlite } from '@electric-sql/pglite';\nimport { createKeelDatabase } from '@keel/runtime';\nimport { drizzle } from 'drizzle-orm/pglite';\nimport { newClientRepository } from './client-repository.ts';\nexport const x = [PGlite, createKeelDatabase, drizzle, newClientRepository];\n",
    });

    expect(await listViolations(root, ['apps/api/src'])).toEqual([]);
  });

  it('テストではない infrastructure のファイルは、この規則では報告しない（ESLint の no-runtime-testing-import が受け持つ）', async () => {
    const root = createFixtureProject({
      ...runtimeTestingPackage,
      [`${INFRASTRUCTURE}/db/client.ts`]: VALUE_IMPORT,
    });

    expect(await listViolations(root, ['apps/api/src'])).toEqual([]);
  });

  it('案内文は、止める範囲と直し方を伝える', async () => {
    const config = await extractDepcruiseConfig(presetPath);
    const comment = config.forbidden?.find(({ name }) => name === RULE)?.comment;

    expect(comment).toContain('@keel/runtime/testing');
    expect(comment).toContain('apps/api/src/adapter/infrastructure/**');
    expect(comment).toContain('PGlite');
  });
});
