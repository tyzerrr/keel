import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rules } from '@keel/eslint-plugin';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  keelArchitectureEslintConfig,
  keelArchitectureEslintPlugin,
} from '../presets/architecture-eslint.mjs';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageDir, '../..');

const API_RULE = '@keel/api-directory-structure';
const ORM_RULE = '@keel/no-orm-name-in-db-repository';
const WEB_RULE = '@keel/web-directory-structure';

const lintWithArchitectureConfig = async (
  cwd: string,
  code: string,
  filePath: string,
): Promise<readonly Linter.LintMessage[]> => {
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: keelArchitectureEslintConfig,
  });
  const results = await eslint.lintText(code, { filePath });
  return results.flatMap((result) => result.messages);
};

const summarize = (messages: readonly Linter.LintMessage[]) =>
  messages.map((message) => ({ ruleId: message.ruleId, messageId: message.messageId }));

const expectReports = async (
  code: string,
  filename: string,
  ruleId: string,
  messageIds: readonly string[],
): Promise<readonly Linter.LintMessage[]> => {
  const messages = await lintWithArchitectureConfig('/repo', code, filename);
  expect(summarize(messages)).toEqual(messageIds.map((messageId) => ({ ruleId, messageId })));
  return messages;
};

const ResolvedConfigSchema = z.object({
  rules: z.record(z.string(), z.array(z.unknown())),
});

describe('keelArchitectureEslintPlugin', () => {
  it('@keel/eslint-plugin のコンパイル済みルールをそのまま再公開する', () => {
    expect(keelArchitectureEslintPlugin.meta).toEqual({
      name: '@keel/eslint-plugin-arch',
      version: '0.1.0',
    });
    expect(Object.keys(keelArchitectureEslintPlugin.rules).sort()).toEqual([
      'api-directory-structure',
      'no-orm-name-in-db-repository',
      'web-directory-structure',
    ]);
    expect(keelArchitectureEslintPlugin.rules['api-directory-structure']).toBe(
      rules['api-directory-structure'],
    );
    expect(keelArchitectureEslintPlugin.rules['no-orm-name-in-db-repository']).toBe(
      rules['no-orm-name-in-db-repository'],
    );
    expect(keelArchitectureEslintPlugin.rules['web-directory-structure']).toBe(
      rules['web-directory-structure'],
    );
  });
});

describe('@keel/api-directory-structure', () => {
  it.each([
    ['export const x = 1;', '/repo/apps/api/src/domain/client/client.ts'],
    ['export const x = 1;', '/repo/apps/api/src/usecase/interfaces/container.ts'],
    ['export const x = 1;', '/repo/apps/api/src/usecase/interactors/client-interactor.ts'],
    ['export const x = 1;', '/repo/apps/api/src/usecase/services/billing-service.ts'],
    ['export const x = 1;', '/repo/apps/api/src/usecase/repositories/billing-repository.ts'],
    ['export const x = 1;', '/repo/apps/api/src/adapter/di/container.ts'],
    ['export const x = 1;', '/repo/apps/api/src/adapter/presentation/routes/clients.ts'],
    [
      'export const x = 1;',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
    ],
    ['export const x = 1;', '/repo/apps/api/src/__qa/reset.ts'],
    ['export const x = 1;', '/repo/apps/api/src/app.ts'],
    ['export type X = number;', '/repo/apps/api/src/app.type.ts'],
    ['export const x = 1;', '/repo/my-apps/api/src/db/schema.ts'],
  ])('%s を %s に置くことを許可する', async (code, filename) => {
    await expectReports(code, filename, API_RULE, []);
  });

  it.each([
    ['export const x = 1;', '/repo/apps/api/src/features/clients/routes.ts'],
    ['export const x = 1;', '/repo/apps/api/src/db/schema.ts'],
    ['export const x = 1;', '/repo/apps/api/src/usecase/client-usecase.ts'],
    ['export type X = number;', '/repo/apps/api/src/misc.type.ts'],
  ])('%s を %s に置くと invalidLocation を報告する', async (code, filename) => {
    const messages = await expectReports(code, filename, API_RULE, ['invalidLocation']);
    expect(messages[0]?.message).toContain('violates Clean Architecture layout');
  });
});

describe('@keel/no-orm-name-in-db-repository', () => {
  it.each([
    [
      'export function createClientRepository() { return {}; }',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
    ],
    ['export const drizzleClient = {};', '/repo/apps/api/src/adapter/infrastructure/db/client.ts'],
    [
      'export { createClientRepository } from "./impl.js";',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/index.ts',
    ],
    ['export const drizzleSchema = {};', '/repo/apps/api/src/adapter/infrastructure/db/schema.ts'],
    [
      'export const drizzleClient = 1;',
      '/repo/apps/api/src/adapter/infrastructure/reporting/drizzle-client.ts',
    ],
    [
      'export const prismaClient = 1;',
      '/repo/apps/api/src/adapter/infrastructure/report-export/prisma-client.ts',
    ],
    [
      'export const drizzleReportClient = 1;',
      '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
    ],
    [
      'export const drizzleReposition = 1;',
      '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
    ],
  ])('%s (%s) を許可する', async (code, filename) => {
    await expectReports(code, filename, ORM_RULE, []);
  });

  it.each([
    [
      'export function createClientRepository() { return {}; }',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/drizzle-client-repository.ts',
      ['ormInFilename'],
    ],
    [
      'export function createDrizzleClientRepository() { return {}; }',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport'],
    ],
    [
      'export const PrismaInvoiceRepository = {};',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts',
      ['ormInExport'],
    ],
    [
      'const createDrizzleClientRepository = () => ({}); export default createDrizzleClientRepository;',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport'],
    ],
    [
      'const bundle = { a: {} }; export const { a: drizzleRepo, ...prismaRest } = bundle;',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport', 'ormInExport'],
    ],
    [
      'const list = [{}]; export const [kyselyRepo = {}] = list;',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport'],
    ],
    [
      'export * as drizzleClientRepository from "./impl.js";',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport'],
    ],
    [
      'const createDrizzleRepo = () => ({}); export { createDrizzleRepo as createRepo };',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport'],
    ],
    [
      'const repo = {}; export { repo as "drizzleRepo" };',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      ['ormInExport'],
    ],
    [
      'export const createClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/repositories/drizzle-client-repository.ts',
      ['ormInFilename'],
    ],
    [
      'export const createClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/prisma-client-repository.ts',
      ['ormInFilename'],
    ],
    [
      'export const createClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/db/repos/drizzle-client.ts',
      ['ormInFilename'],
    ],
    [
      'export const createDrizzleClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/db/repos/client.ts',
      ['ormInExport'],
    ],
    [
      'export const createDrizzleClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/drizzle-repositories/client.ts',
      ['ormInFilename', 'ormInExport'],
    ],
    [
      'export const createDrizzleClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/db/client-store.ts',
      ['ormInExport'],
    ],
    [
      'export const createClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/repos/drizzle-client-repo.ts',
      ['ormInFilename'],
    ],
    [
      'export const drizzleClientRepository = 1;',
      '/repo/apps/api/src/adapter/infrastructure/reporting/client.ts',
      ['ormInExport'],
    ],
    [
      'export const drizzleClientRepository = 1;',
      '/repo/apps/api/src/adapter/infrastructure/report-export/client.ts',
      ['ormInExport'],
    ],
    [
      'export const drizzle_client_repo = 1;',
      '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      ['ormInExport'],
    ],
    [
      'export const PrismaDBRepo = 1;',
      '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      ['ormInExport'],
    ],
  ])('%s (%s) で %j を報告する', async (code, filename, messageIds) => {
    await expectReports(code, filename, ORM_RULE, messageIds);
  });

  it('ファイル名の違反では <entity>-repository.ts への改名を案内する', async () => {
    const messages = await expectReports(
      'export const createClientRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/drizzle-invoice-repository.ts',
      ORM_RULE,
      ['ormInFilename'],
    );
    expect(messages[0]?.message).toMatch(/<entity>-repository\.ts/);
  });

  it('エクスポート名の違反では new<Entity>Repository への改名を案内する', async () => {
    const messages = await expectReports(
      'export const createDrizzleInvoiceRepository = () => ({});',
      '/repo/apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts',
      ORM_RULE,
      ['ormInExport'],
    );
    expect(messages[0]?.message).toMatch(/new<Entity>Repository/);
  });
});

describe('@keel/web-directory-structure', () => {
  it.each([
    ['export const x = 1;', '/repo/apps/web/src/routes/clients/index.tsx'],
    ['export const x = 1;', '/repo/apps/web/src/features/clients/api.ts'],
    ['export const x = 1;', '/repo/apps/web/src/features/clients/pages/ClientsPage.tsx'],
    ['export const x = 1;', '/repo/apps/web/src/features/clients/components/ClientForm.tsx'],
    ['export const x = 1;', '/repo/apps/web/src/shared/api-client.ts'],
    ['export type X = number;', '/repo/apps/web/src/features/clients/api.type.ts'],
    ['export type X = number;', '/repo/apps/web/src/features/clients/client.type.ts'],
    ['export type X = number;', '/repo/apps/web/src/router.type.ts'],
    ['/// <reference types="vite/client" />', '/repo/apps/web/src/vite-env.d.ts'],
    [
      'export const Page = () => <main data-testid="page" />;',
      '/repo/apps/web/src/features/clients/pages/ClientsPage.tsx',
    ],
  ])('%s を %s に置くことを許可する', async (code, filename) => {
    await expectReports(code, filename, WEB_RULE, []);
  });

  it.each([
    ['export const x = 1;', '/repo/apps/web/src/components/Button.tsx'],
    ['export const x = 1;', '/repo/apps/web/src/features/clients/helpers/format.ts'],
  ])('%s を %s に置くと invalidLocation を報告する', async (code, filename) => {
    const messages = await expectReports(code, filename, WEB_RULE, ['invalidLocation']);
    expect(messages[0]?.message).toContain('violates Frontend Feature-based layout');
  });
});

describe('keelArchitectureEslintConfig', () => {
  it('モノレポのルートから適用される', async () => {
    const messages = await lintWithArchitectureConfig(
      '/repo',
      'export const x = 1;',
      '/repo/apps/api/src/db/schema.ts',
    );
    expect(summarize(messages)).toEqual([{ ruleId: API_RULE, messageId: 'invalidLocation' }]);
  });

  it.each([
    ['/repo/apps/api', '/repo/apps/api/src/db/schema.mjs', API_RULE],
    ['/repo/apps/api', '/repo/apps/api/src/db/schema.cjs', API_RULE],
    ['/repo/apps/api', '/repo/apps/api/src/db/schema.js', API_RULE],
    ['/repo/apps/api', '/repo/apps/api/src/db/schema.cts', API_RULE],
    ['/repo/apps/api', '/repo/apps/api/src/features/Bad.tsx', API_RULE],
    ['/repo/apps/web', '/repo/apps/web/src/bad/helper.mts', WEB_RULE],
  ])('サブパッケージ cwd %s から %s に適用される', async (cwd, filePath, ruleId) => {
    const messages = await lintWithArchitectureConfig(cwd, 'export const x = 1;', filePath);
    expect(summarize(messages)).toEqual([{ ruleId, messageId: 'invalidLocation' }]);
  });
});

describe('ルートの eslint.config.js', () => {
  it('packages/e2e/src/keel-test.test.ts で @keel/no-to-prefix-functions を無効化していない', async () => {
    const eslint = new ESLint({ cwd: repoRoot });
    const resolved = ResolvedConfigSchema.safeParse(
      await eslint.calculateConfigForFile(resolve(repoRoot, 'packages/e2e/src/keel-test.test.ts')),
    );

    expect(resolved.success).toBe(true);
    expect(resolved.data?.rules['@keel/no-to-prefix-functions']?.[0]).toBe(2);
    expect(resolved.data?.rules['@keel/no-to-prefix-functions']?.[0]).not.toBe(0);
  });
});
