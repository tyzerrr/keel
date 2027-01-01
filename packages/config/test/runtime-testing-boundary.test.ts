import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { describe, expect, it, onTestFinished } from 'vitest';

const presetPath = fileURLToPath(new URL('../presets/dependency-cruiser.cjs', import.meta.url));
const repositoryConfigPath = fileURLToPath(
  new URL('../../../.dependency-cruiser.cjs', import.meta.url),
);

const TESTING_IMPORT =
  "import { createFakeKeelDatabase } from '@keel/runtime/testing';\nexport const db = createFakeKeelDatabase;\n";

const runtimePackage = {
  'node_modules/@keel/runtime/package.json': JSON.stringify({
    name: '@keel/runtime',
    type: 'module',
    exports: { '.': './dist/index.js', './testing': './dist/testing.js' },
  }),
  'node_modules/@keel/runtime/dist/index.js': 'export const createKeelDatabase = () => {};\n',
  'node_modules/@keel/runtime/dist/testing.js': 'export const createFakeKeelDatabase = () => {};\n',
};

const listViolations = async (
  configPath: string,
  files: Readonly<Record<string, string>>,
  targets: readonly string[],
): Promise<readonly string[]> => {
  const root = mkdtempSync(join(tmpdir(), 'keel-testing-boundary-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content, 'utf8');
  }
  const config = await extractDepcruiseConfig(configPath);
  const { output } = await cruise([...targets], {
    ...config.options,
    baseDir: root,
    ruleSet: { forbidden: config.forbidden },
    validate: true,
  });
  return typeof output === 'string'
    ? [output]
    : output.summary.violations.map(({ rule, from }) => `${rule.name}: ${from}`);
};

describe('アプリ向けプリセットでの @keel/runtime/testing の禁止', () => {
  it.each([
    ['解決できる場合', runtimePackage],
    ['解決できない場合', {}],
  ])('main.ts から間接的にたどり着く import を禁止する（%s）', async (_label, installed) => {
    const violations = await listViolations(
      presetPath,
      {
        ...installed,
        'apps/api/src/adapter/di/container.ts': TESTING_IMPORT,
        'apps/api/src/main.ts':
          "import { db } from './adapter/di/container.ts';\nexport const x = db;\n",
      },
      ['apps/api/src'],
    );

    expect(violations).toEqual(['api-main-no-qa-imports: apps/api/src/main.ts']);
  });

  it('API のテストからの import は許可する', async () => {
    const violations = await listViolations(
      presetPath,
      {
        ...runtimePackage,
        'apps/api/src/main.ts':
          "import { createKeelDatabase } from '@keel/runtime';\nexport const x = createKeelDatabase;\n",
        'apps/api/src/usecase/interactors/client-interactor.test.ts': TESTING_IMPORT,
      },
      ['apps/api/src'],
    );

    expect(violations).toEqual([]);
  });

  it('web からの import を禁止する', async () => {
    const violations = await listViolations(
      presetPath,
      { ...runtimePackage, 'apps/web/src/features/clients/api.ts': TESTING_IMPORT },
      ['apps/web/src'],
    );

    expect(violations).toEqual([
      'web-no-server-runtime-or-packages: apps/web/src/features/clients/api.ts',
    ]);
  });
});

describe('keel 自身の設定での @keel/runtime/testing の禁止', () => {
  it('パッケージの本体からの import だけを禁止し、テストからは許可する', async () => {
    const violations = await listViolations(
      repositoryConfigPath,
      {
        ...runtimePackage,
        'packages/e2e/src/fixture.ts': TESTING_IMPORT,
        'packages/e2e/src/fixture.test.ts': TESTING_IMPORT,
        'packages/runtime/src/testing.ts': 'export const createFakeKeelDatabase = () => {};\n',
        'packages/runtime/src/index.ts': "export { createFakeKeelDatabase } from './testing.ts';\n",
        'packages/runtime/src/testing.test.ts':
          "import { createFakeKeelDatabase } from './testing.ts';\nexport const x = createFakeKeelDatabase;\n",
      },
      ['packages'],
    );

    expect(violations.toSorted()).toEqual([
      'runtime-testing-only-in-tests: packages/e2e/src/fixture.ts',
      'runtime-testing-only-in-tests: packages/runtime/src/index.ts',
    ]);
  });
});

describe('keel 自身の設定での packages/runtime/src/archive.ts の閉じ込め', () => {
  const archiveSource = {
    'packages/runtime/src/archive.ts': 'export const createScopedArchiveReader = () => {};\n',
  };
  const renamedExport =
    "export { createScopedArchiveReader as readWithDeleted } from './archive.ts';\n";
  const selfReference = (specifier: string): string =>
    `import { createScopedArchiveReader } from '${specifier}';\nexport const countAll = () => createScopedArchiveReader();\n`;

  it.each(['index.ts', 'http.ts', 'qa.ts', 'table.ts', 'testing.ts', 'future.ts'])(
    'packages/runtime/src/%s からの別名つきの再 export を禁止する',
    async (entry) => {
      const violations = await listViolations(
        repositoryConfigPath,
        { ...archiveSource, [`packages/runtime/src/${entry}`]: renamedExport },
        ['packages'],
      );

      expect(violations).toEqual([
        `runtime-archive-entry-only-from-tests: packages/runtime/src/${entry}`,
      ]);
    },
  );

  it('同じパッケージのテストからの import は許可する', async () => {
    const violations = await listViolations(
      repositoryConfigPath,
      {
        ...archiveSource,
        'packages/runtime/src/scoped-repo.test.ts':
          "import { createScopedArchiveReader } from './archive.ts';\nexport const probe = createScopedArchiveReader;\n",
      },
      ['packages'],
    );

    expect(violations).toEqual([]);
  });

  it.each(['index.ts', 'future.ts'])(
    'packages/runtime/src/%s からのパッケージ名での import を禁止する',
    async (entry) => {
      const violations = await listViolations(
        repositoryConfigPath,
        {
          ...archiveSource,
          [`packages/runtime/src/${entry}`]: selfReference('@keel/runtime/archive'),
        },
        ['packages'],
      );

      expect(violations).toEqual([
        `runtime-archive-entry-only-from-tests: packages/runtime/src/${entry}`,
      ]);
    },
  );

  it.each(['archive.js', 'archive.d.ts'])(
    'パッケージ名で dist/%s を直接指す import を禁止する',
    async (file) => {
      const violations = await listViolations(
        repositoryConfigPath,
        {
          ...archiveSource,
          ...runtimePackage,
          'node_modules/@keel/runtime/dist/archive.js':
            'export const createScopedArchiveReader = () => {};\n',
          'node_modules/@keel/runtime/dist/archive.d.ts':
            'export declare const createScopedArchiveReader: () => void;\n',
          'packages/runtime/src/future.ts': selfReference(`@keel/runtime/dist/${file}`),
        },
        ['packages'],
      );

      expect(violations).toEqual([
        'runtime-archive-entry-only-from-tests: packages/runtime/src/future.ts',
      ]);
    },
  );

  it('同じパッケージのテストからのパッケージ名での import は許可する', async () => {
    const violations = await listViolations(
      repositoryConfigPath,
      {
        ...archiveSource,
        'packages/runtime/src/future.test.ts': selfReference('@keel/runtime/archive'),
      },
      ['packages'],
    );

    expect(violations).toEqual([]);
  });
});
