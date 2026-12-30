import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(configPackageDir, '../..');

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const keelEslint = new ESLint({
  cwd: repositoryRoot,
  overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
});

const QA_MESSAGE_FRAGMENT = '@keel/runtime/qa はサーバー専用の QA 起動口です';
const QA_PROTOCOL_MESSAGE_FRAGMENT = '@keel/runtime/qa-protocol は QA 境界専用のモジュールです';

const lintApp = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) => messages);
};

const lintKeel = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await keelEslint.lintText(code, {
    filePath: resolve(repositoryRoot, filePath),
  });
  return results.flatMap(({ messages }) => messages);
};

const countMatching = (
  messages: readonly Linter.LintMessage[],
  ruleId: string,
  fragment: string,
): number =>
  messages.filter((message) => message.ruleId === ruleId && message.message.includes(fragment))
    .length;

const listCounts = (
  paths: readonly string[],
  code: string,
  ruleId: string,
  fragment: string,
): Promise<readonly (readonly [string, number])[]> =>
  Promise.all(
    paths.map(
      async (filePath): Promise<readonly [string, number]> => [
        filePath,
        countMatching(await lintApp(code, filePath), ruleId, fragment),
      ],
    ),
  );

const expectAll = (paths: readonly string[], count: number) =>
  paths.map((filePath) => [filePath, count]);

describe('@keel/runtime/qa の import 境界（no-runtime-qa-import）', () => {
  const FORBIDDEN_PATHS = [
    'apps/api/src/main.ts',
    'apps/api/src/app.ts',
    'apps/api/src/adapter/presentation/routes/clients.ts',
    'apps/api/src/adapter/infrastructure/db/client.ts',
    'apps/api/src/adapter/infrastructure/db/client.type.ts',
    'apps/api/src/qa-auth.ts',
    'apps/worker/src/job.ts',
    'apps/worker/src/qa-main.ts',
    'apps/web/src/shared/qa-auth.ts',
    'apps/web/src/shared/qa-auth.type.ts',
    'apps/web/src/features/clients/api.ts',
    'apps/web/src/qa-main.tsx',
    'packages/shared/src/index.ts',
    'packages/shared/src/index.type.ts',
    'e2e/fixtures.ts',
    'e2e/helper.ts',
    'scripts/helper.ts',
  ] as const;

  const ALLOWED_PATHS = [
    'apps/api/src/__qa/qa-app.ts',
    'apps/api/src/__qa/qa-app.type.ts',
    'apps/api/src/__qa/sub/seed.ts',
    'apps/api/src/qa-main.ts',
    'apps/api/src/app.test.ts',
    'apps/web/src/shared/qa-auth.test.ts',
    'packages/shared/src/index.test.ts',
  ] as const;

  it.each([
    [
      '値 import',
      "import { createKeelQaApp } from '@keel/runtime/qa';\nexport const a = createKeelQaApp;\n",
    ],
    [
      '型専用 import',
      "import type { KeelQaApp } from '@keel/runtime/qa';\nexport type A = KeelQaApp;\n",
    ],
    [
      'インライン型 import',
      "import { type KeelQaApp } from '@keel/runtime/qa';\nexport type A = KeelQaApp;\n",
    ],
    ['名前空間 import', "import * as qa from '@keel/runtime/qa';\nexport const a = qa;\n"],
    ['サブパス import', "import { x } from '@keel/runtime/qa/sub';\nexport const a = x;\n"],
    ['名前つき再 export', "export { createKeelQaApp } from '@keel/runtime/qa';\n"],
    ['型専用再 export', "export type { KeelQaApp } from '@keel/runtime/qa';\n"],
    ['すべて再 export', "export * from '@keel/runtime/qa';\n"],
    ['型専用すべて再 export', "export type * from '@keel/runtime/qa';\n"],
  ])('許可パス以外の本番コードで %s を禁止する', async (_label, code) => {
    expect(
      await listCounts(FORBIDDEN_PATHS, code, 'no-restricted-imports', QA_MESSAGE_FRAGMENT),
    ).toEqual(expectAll(FORBIDDEN_PATHS, 1));
  });

  it.each([
    ['TSImportType', "export type A = import('@keel/runtime/qa').KeelQaApp;\n"],
    [
      'TSImportEqualsDeclaration',
      "import qa = require('@keel/runtime/qa');\nexport const a = qa;\n",
    ],
  ])('許可パス以外の本番コードで構文迂回 (%s) も禁止する', async (_label, code) => {
    expect(
      await listCounts(FORBIDDEN_PATHS, code, 'no-restricted-syntax', QA_MESSAGE_FRAGMENT),
    ).toEqual(expectAll(FORBIDDEN_PATHS, 1));
  });

  it('apps/api/src/__qa/**・apps/api/src/qa-main.ts・テストファイルでは許可する', async () => {
    const code = [
      "import { createKeelQaApp, type KeelQaApp } from '@keel/runtime/qa';",
      "export * from '@keel/runtime/qa';",
      'export type A = KeelQaApp;',
      'export const a = createKeelQaApp;',
      '',
    ].join('\n');

    expect(
      await listCounts(ALLOWED_PATHS, code, 'no-restricted-imports', QA_MESSAGE_FRAGMENT),
    ).toEqual(expectAll(ALLOWED_PATHS, 0));
  });

  it('@keel/runtime/qa-protocol には誤検知しない', async () => {
    const code =
      "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const h = QA_TENANT_HEADER;\n";

    expect(
      await listCounts(FORBIDDEN_PATHS, code, 'no-restricted-imports', QA_MESSAGE_FRAGMENT),
    ).toEqual(expectAll(FORBIDDEN_PATHS, 0));
  });
});

describe('@keel/runtime/qa-protocol の import 境界（no-runtime-qa-protocol-import）', () => {
  const FORBIDDEN_PATHS = [
    'apps/api/src/main.ts',
    'apps/api/src/app.ts',
    'apps/api/src/adapter/presentation/routes/clients.ts',
    'apps/api/src/adapter/infrastructure/db/client.ts',
    'apps/api/src/adapter/infrastructure/db/client.type.ts',
    'apps/api/src/qa-auth.ts',
    'apps/worker/src/job.ts',
    'apps/worker/src/qa-main.ts',
    'apps/web/src/features/clients/api.ts',
    'apps/web/src/routes/__root.tsx',
    'apps/web/src/shared/api-client.ts',
    'apps/web/src/qa-auth.ts',
    'apps/web/src/features/clients/qa-auth.ts',
    'packages/shared/src/index.ts',
    'packages/shared/src/index.type.ts',
    'scripts/helper.ts',
  ] as const;

  const ALLOWED_PATHS = [
    'apps/api/src/__qa/qa-app.ts',
    'apps/api/src/__qa/qa-app.type.ts',
    'apps/api/src/qa-main.ts',
    'apps/web/src/shared/qa-auth.ts',
    'apps/web/src/shared/qa-auth.type.ts',
    'apps/web/src/shared/qa-auth-helper.ts',
    'apps/web/src/shared/qa-auth/cookie.ts',
    'e2e/fixtures.ts',
    'e2e/helper.ts',
    'e2e/smoke.spec.ts',
    'e2e/qa/clients.qa.spec.ts',
    'apps/api/src/app.test.ts',
    'apps/web/src/shared/qa-auth.test.ts',
    'packages/shared/src/index.test.ts',
  ] as const;

  it.each([
    [
      '値 import',
      "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const h = QA_TENANT_HEADER;\n",
    ],
    [
      '型専用 import',
      "import type { QaSeedResult } from '@keel/runtime/qa-protocol';\nexport type R = QaSeedResult;\n",
    ],
    [
      '名前空間 import',
      "import * as proto from '@keel/runtime/qa-protocol';\nexport const p = proto;\n",
    ],
    ['名前つき再 export', "export { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\n"],
    ['型専用再 export', "export type { QaSeedResult } from '@keel/runtime/qa-protocol';\n"],
    ['すべて再 export', "export * from '@keel/runtime/qa-protocol';\n"],
    ['型専用すべて再 export', "export type * from '@keel/runtime/qa-protocol';\n"],
  ])('許可パス以外の本番コードで %s を禁止する', async (_label, code) => {
    expect(
      await listCounts(
        FORBIDDEN_PATHS,
        code,
        'no-restricted-imports',
        QA_PROTOCOL_MESSAGE_FRAGMENT,
      ),
    ).toEqual(expectAll(FORBIDDEN_PATHS, 1));
  });

  it.each([
    ['TSImportType', "export type R = import('@keel/runtime/qa-protocol').QaSeedResult;\n"],
    [
      'TSImportEqualsDeclaration',
      "import proto = require('@keel/runtime/qa-protocol');\nexport const p = proto;\n",
    ],
  ])('許可パス以外の本番コードで構文迂回 (%s) も禁止する', async (_label, code) => {
    expect(
      await listCounts(FORBIDDEN_PATHS, code, 'no-restricted-syntax', QA_PROTOCOL_MESSAGE_FRAGMENT),
    ).toEqual(expectAll(FORBIDDEN_PATHS, 1));
  });

  it('API の QA 境界・apps/web/src/shared/qa-auth*・e2e/**・テストファイルでは許可する', async () => {
    const code = [
      "import { QA_TENANT_HEADER, type QaSeedResult } from '@keel/runtime/qa-protocol';",
      "export * from '@keel/runtime/qa-protocol';",
      'export type R = QaSeedResult;',
      'export const h = QA_TENANT_HEADER;',
      '',
    ].join('\n');

    expect(
      await listCounts(ALLOWED_PATHS, code, 'no-restricted-imports', QA_PROTOCOL_MESSAGE_FRAGMENT),
    ).toEqual(expectAll(ALLOWED_PATHS, 0));
  });

  it('keel 本体のパッケージ（e2e・cli）はアプリ専用ルールの対象外である', async () => {
    const code =
      "import { QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nimport { createKeelQaApp } from '@keel/runtime/qa';\nexport const x = [QA_TENANT_HEADER, createKeelQaApp];\n";
    for (const filePath of ['packages/e2e/src/sample.ts', 'packages/cli/src/sample.ts']) {
      const messages = await lintKeel(code, filePath);
      expect(
        messages.filter(
          (message) =>
            message.message.includes(QA_MESSAGE_FRAGMENT) ||
            message.message.includes(QA_PROTOCOL_MESSAGE_FRAGMENT),
        ),
      ).toEqual([]);
    }
  });
});
