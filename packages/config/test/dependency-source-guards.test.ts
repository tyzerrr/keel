import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { newPresetReloadingConfig, setUpCruiser } from './cruiser.ts';

type Files = Readonly<Record<string, string>>;

const RULE = 'packages-no-local-directories';
const COMMENT =
  'このパッケージの名前は、リポジトリの中の、ワークスペースではないディレクトリに向いています。package.json の依存をバージョンの指定に直して、pnpm install を実行してください。';

const CruiseOutputSchema = z.object({
  summary: z.object({
    violations: z.array(z.object({ from: z.string(), rule: z.object({ name: z.string() }) })),
    ruleSetUsed: z.object({
      forbidden: z.array(z.object({ name: z.string(), comment: z.string().optional() })),
    }),
  }),
});

const cruise = setUpCruiser();

const cruiseProject = async (
  files: Files,
  links: Files,
): Promise<z.infer<typeof CruiseOutputSchema>['summary']> => {
  const sandbox = mkdtempSync(join(tmpdir(), 'keel-dependency-source-'));
  onTestFinished(() => {
    rmSync(sandbox, { recursive: true, force: true });
  });
  const root = join(sandbox, 'project');
  Object.entries({
    '.dependency-cruiser.cjs': newPresetReloadingConfig(),
    'package.json': '{ "name": "fixture" }\n',
    ...files,
  }).forEach(([path, content]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  });
  Object.entries(links).forEach(([path, target]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(resolve(root, target), join(root, path), 'dir');
  });
  const targets = ['apps', 'packages', 'e2e'].filter((target) =>
    Object.keys(files).some((path) => path.startsWith(`${target}/`)),
  );
  return CruiseOutputSchema.parse(JSON.parse(await cruise(root, targets))).summary;
};

const listReports = async (files: Files, links: Files): Promise<readonly string[]> =>
  (await cruiseProject(files, links)).violations
    .filter(({ rule }) => rule.name === RULE || rule.name.includes('-packages-allowlist'))
    .map(({ from, rule }) => `${from} ${rule.name}`)
    .toSorted();

const newPackage = (directory: string, name: string, manifest: object): Files => ({
  [`${directory}/package.json`]: JSON.stringify({ name, ...manifest }),
  [`${directory}/src/index.ts`]: 'export const value = 1;\n',
});

const CONDITIONAL_EXPORTS = {
  exports: { '.': { types: './src/index.ts', default: './src/index.ts' } },
};
const RESOLVABLE_MAIN = { main: './src/index.ts' };

const IMPORTERS = [
  { file: 'apps/api/src/domain/sample.ts', workspace: 'apps/api', name: 'zod' },
  { file: 'apps/web/src/shared/sample.ts', workspace: 'apps/web', name: 'zod' },
  { file: 'apps/web/vite.config.ts', workspace: 'apps/web', name: 'vite' },
  { file: 'packages/shared/src/sample.ts', workspace: 'packages/shared', name: 'zod' },
  { file: 'e2e/qa/sample.spec.ts', workspace: 'e2e', name: '@playwright/test' },
];

describe('リポジトリの中のディレクトリに向くパッケージの名前', () => {
  it.each(
    IMPORTERS.flatMap((importer) => [
      { ...importer, label: '条件つきの exports', manifest: CONDITIONAL_EXPORTS },
      { ...importer, label: 'main', manifest: RESOLVABLE_MAIN },
    ]),
  )(
    '$file からの $name は、$label を持つ vendor に向くなら報告する',
    async ({ file, workspace, name, manifest }) => {
      expect(
        await listReports(
          { [file]: `import '${name}';\n`, ...newPackage('vendor/local', name, manifest) },
          { [`${workspace}/node_modules/${name}`]: 'vendor/local' },
        ),
      ).toEqual([`${file} ${RULE}`]);
    },
  );

  it.each([
    'vendor/local',
    'packages/shared/addon',
    'apps/web/vendor/zod',
    'tools/node_modules/zod',
  ])('ルートに入れた名前が %s に向くときは、サブパスも報告する', async (directory) => {
    const file = 'apps/web/src/sample.ts';

    expect(
      await listReports(
        {
          [file]: "import 'zod/mini';\n",
          ...newPackage(directory, 'zod', CONDITIONAL_EXPORTS),
        },
        { 'node_modules/zod': directory },
      ),
    ).toEqual([`${file} ${RULE}`]);
  });

  it('ルートに入れた名前がリポジトリのルートそのものに向くときも報告する', async () => {
    const file = 'apps/web/src/sample.ts';

    expect(await listReports({ [file]: "import 'zod';\n" }, { 'node_modules/zod': '.' })).toEqual([
      `${file} ${RULE}`,
    ]);
  });

  it('リンク先が無い名前は、この規則では報告しない', async () => {
    expect(
      await listReports(
        { 'apps/web/src/sample.ts': "import 'zod';\n" },
        { 'node_modules/zod': 'vendor/missing' },
      ),
    ).toEqual([]);
  });

  it('直し方を添える', async () => {
    const { ruleSetUsed } = await cruiseProject(
      {
        'apps/web/src/sample.ts': "import 'zod';\n",
        ...newPackage('vendor/zod', 'zod', CONDITIONAL_EXPORTS),
      },
      { 'node_modules/zod': 'vendor/zod' },
    );

    expect(ruleSetUsed.forbidden.find(({ name }) => name === RULE)?.comment).toBe(COMMENT);
  });

  it.each([
    { label: '条件つきの exports', manifest: CONDITIONAL_EXPORTS },
    { label: 'main', manifest: RESOLVABLE_MAIN },
  ])('$label を持つ、名前が似ているだけのパッケージは報告しない', async ({ manifest }) => {
    const reactDom = 'node_modules/.pnpm/react-dom@19.0.0/node_modules/react-dom';

    expect(
      await listReports(
        {
          'apps/web/src/sample.ts': "import 'react';\nimport 'react-dom';\n",
          'apps/web/src/other.ts': "import 'react-dom';\n",
          ...newPackage('vendor/react', 'react', manifest),
          ...newPackage(reactDom, 'react-dom', manifest),
        },
        { 'node_modules/react': 'vendor/react', 'node_modules/react-dom': reactDom },
      ),
    ).toEqual([`apps/web/src/sample.ts ${RULE}`]);
  });

  it.each([
    { label: '条件つきの exports', manifest: CONDITIONAL_EXPORTS },
    { label: 'main', manifest: RESOLVABLE_MAIN },
  ])(
    '$label を持つ同名のパッケージがあっても、組み込みモジュールは報告しない',
    async ({ manifest }) => {
      expect(
        await listReports(
          {
            'apps/api/src/sample.ts': "import 'node:path';\n",
            ...newPackage('vendor/path', 'path', manifest),
          },
          { 'node_modules/path': 'vendor/path' },
        ),
      ).toEqual([]);
    },
  );

  it.each([
    { label: '条件つきの exports', manifest: CONDITIONAL_EXPORTS },
    { label: 'main', manifest: RESOLVABLE_MAIN },
  ])(
    '$label を持つ同名のパッケージがあっても、相対パスの import は報告しない',
    async ({ manifest }) => {
      expect(
        await listReports(
          {
            'apps/api/src/sample.ts': "import '../../../packages/shared/src/index.ts';\n",
            ...newPackage('packages/shared', '@x/shared', CONDITIONAL_EXPORTS),
            ...newPackage('vendor/packages', 'packages', manifest),
          },
          { 'node_modules/packages': 'vendor/packages' },
        ),
      ).toEqual([]);
    },
  );

  it('組み込みモジュールと同じ名前でも、パッケージへの import は報告する', async () => {
    const file = 'apps/api/src/sample.ts';

    expect(
      await listReports(
        {
          [file]: "import 'path/';\n",
          ...newPackage('vendor/path', 'path', RESOLVABLE_MAIN),
        },
        { 'node_modules/path': 'vendor/path' },
      ),
    ).toContain(`${file} ${RULE}`);
  });

  it('リポジトリの外の keel・共有ワークスペース・レジストリのパッケージは通す', async () => {
    const files = ['apps/api/src/sample.ts', 'apps/web/src/sample.ts'];

    expect(
      await listReports(
        {
          ...Object.fromEntries(
            files.map((file) => [
              file,
              "import '@keel/runtime';\nimport '@x/shared';\nimport 'zod';\n",
            ]),
          ),
          ...newPackage('../keel/packages/runtime', '@keel/runtime', CONDITIONAL_EXPORTS),
          ...newPackage('packages/shared', '@x/shared', CONDITIONAL_EXPORTS),
          ...newPackage(
            'node_modules/.pnpm/zod@3.25.0/node_modules/zod',
            'zod',
            CONDITIONAL_EXPORTS,
          ),
        },
        Object.fromEntries(
          ['apps/api', 'apps/web'].flatMap((workspace) => [
            [`${workspace}/node_modules/@keel/runtime`, '../keel/packages/runtime'],
            [`${workspace}/node_modules/@x/shared`, 'packages/shared'],
            [`${workspace}/node_modules/zod`, 'node_modules/.pnpm/zod@3.25.0/node_modules/zod'],
          ]),
        ),
      ),
    ).toEqual([]);
  });
});
