import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const testDir = dirname(fileURLToPath(import.meta.url));
const packagesDir = resolve(testDir, '../..');

const PACK_SPAWN_TIMEOUT_MS = 60_000;
const PACK_TEST_TIMEOUT_MS = 90_000;

const EXPECTED_WORKSPACE_PACKAGES = [
  '@keel/cli',
  '@keel/config',
  '@keel/e2e',
  '@keel/eslint-plugin',
  '@keel/runtime',
  '@keel/ui',
] as const;

const DIST_WITH_TEST_FILES_PACKAGES: readonly string[] = ['@keel/e2e'];

type ExportTargetValue =
  string | null | readonly ExportTargetValue[] | { readonly [key: string]: ExportTargetValue };

const ExportTargetSchema: z.ZodType<ExportTargetValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.null(),
    z.array(ExportTargetSchema),
    z.record(z.string(), ExportTargetSchema),
  ]),
);

const PackageManifestSchema = z.object({
  name: z.string().min(1),
  main: z.string().optional(),
  types: z.string().optional(),
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  exports: z.record(z.string(), ExportTargetSchema).optional(),
});

type PackageManifest = z.infer<typeof PackageManifestSchema>;

const PackJsonSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  filename: z.string().min(1),
  files: z.array(
    z.object({
      path: z.string().min(1),
    }),
  ),
});

const TEST_ONLY_PATH_RULES: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  { label: 'test file', pattern: /(?:^|\/)[^/]+\.test\.[^/]+$/ },
  { label: 'spec file', pattern: /(?:^|\/)[^/]+\.spec\.[^/]+$/ },
  { label: 'testing/ 配下のファイル', pattern: /(?:^|\/)testing\// },
];

const ALWAYS_FORBIDDEN_PATH_RULES: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  ...TEST_ONLY_PATH_RULES,
  { label: 'snapshot file', pattern: /(?:^|\/)__snapshots__\// },
  { label: 'vitest config file', pattern: /(?:^|\/)vitest\.config\.[^/]+$/ },
  { label: 'node_modules entry', pattern: /(?:^|\/)node_modules\// },
];

const UNDECLARED_FORBIDDEN_PATH_RULES: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  { label: 'tsconfig file', pattern: /(?:^|\/)tsconfig[^/]*\.json$/ },
  { label: 'src/ 配下のファイル', pattern: /^src\// },
];

const SHEBANG_PATTERN = /^#!\s*\S+/;

const normalizePackageRelativePath = (rawPath: string): string =>
  rawPath.replace(/^\.\//, '').replace(/^\/+/, '');

const collectExportPaths = (value: ExportTargetValue): readonly string[] => {
  if (value === null) {
    return [];
  }
  if (typeof value === 'string') {
    return [normalizePackageRelativePath(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectExportPaths(item));
  }
  return Object.values(value).flatMap((nested) => collectExportPaths(nested));
};

const collectBinPaths = (bin: PackageManifest['bin']): readonly string[] => {
  if (bin === undefined) {
    return [];
  }
  if (typeof bin === 'string') {
    return [normalizePackageRelativePath(bin)];
  }
  return Object.values(bin).map(normalizePackageRelativePath);
};

const collectDeclaredTargets = (manifest: PackageManifest): readonly string[] => {
  const rawTargets = [
    ...(manifest.main === undefined ? [] : [normalizePackageRelativePath(manifest.main)]),
    ...(manifest.types === undefined ? [] : [normalizePackageRelativePath(manifest.types)]),
    ...collectBinPaths(manifest.bin),
    ...Object.values(manifest.exports ?? {}).flatMap((entry) => collectExportPaths(entry)),
  ];
  return [...new Set(rawTargets)].sort((a, b) => a.localeCompare(b));
};

const publishesDist = (manifest: PackageManifest): boolean =>
  collectDeclaredTargets(manifest).some((target) => target.startsWith('dist/'));

const checkBuildPrecondition = ({
  packageName,
  manifest,
  hasDistDir,
}: {
  readonly packageName: string;
  readonly manifest: PackageManifest;
  readonly hasDistDir: boolean;
}): readonly string[] => {
  if (publishesDist(manifest) && !hasDistDir) {
    return [`${packageName}: dist/ が存在しません。梱包検査の前に pnpm build を実行してください`];
  }
  return [];
};

const readDistPaths = (distDir: string): readonly string[] | null =>
  existsSync(distDir) ? readdirSync(distDir, { recursive: true, encoding: 'utf8' }) : null;

const checkDistFiles = ({
  packageName,
  distPaths,
}: {
  readonly packageName: string;
  readonly distPaths: readonly string[] | null;
}): readonly string[] => {
  if (distPaths === null || distPaths.length === 0) {
    return [
      `${packageName}: dist/ が存在しないか空です。dist の検査の前に pnpm build を実行してください`,
    ];
  }
  return distPaths
    .map((distPath) => distPath.replaceAll('\\', '/'))
    .sort((a, b) => a.localeCompare(b))
    .flatMap((distPath) => {
      const rule = TEST_ONLY_PATH_RULES.find(({ pattern }) => pattern.test(distPath));
      return rule === undefined
        ? []
        : [`${packageName}: dist/ に ${rule.label} があります: dist/${distPath}`];
    });
};

const checkPackedFiles = ({
  packageName,
  manifest,
  packedPaths,
}: {
  readonly packageName: string;
  readonly manifest: PackageManifest;
  readonly packedPaths: readonly string[];
}): readonly string[] => {
  const declaredTargets = collectDeclaredTargets(manifest);
  const declaredSet = new Set(declaredTargets);
  const packedSet = new Set(packedPaths.map(normalizePackageRelativePath));

  const missingViolations = declaredTargets
    .filter((target) => !packedSet.has(target))
    .map(
      (target) => `${packageName}: 宣言された公開ファイルが tarball に含まれていません: ${target}`,
    );

  const forbiddenViolations = [...packedSet]
    .sort((a, b) => a.localeCompare(b))
    .flatMap((filePath) => {
      const alwaysForbidden = ALWAYS_FORBIDDEN_PATH_RULES.find((rule) =>
        rule.pattern.test(filePath),
      );
      if (alwaysForbidden !== undefined) {
        return [
          `${packageName}: tarball に含めてはいけない ${alwaysForbidden.label} が入っています: ${filePath}`,
        ];
      }
      const undeclaredForbidden = UNDECLARED_FORBIDDEN_PATH_RULES.find((rule) =>
        rule.pattern.test(filePath),
      );
      if (undeclaredForbidden !== undefined && !declaredSet.has(filePath)) {
        return [
          `${packageName}: exports 等で公開していない ${undeclaredForbidden.label} が tarball に入っています: ${filePath}`,
        ];
      }
      return [];
    });

  return [...missingViolations, ...forbiddenViolations];
};

const checkBinShebangs = ({
  packageName,
  binContents,
}: {
  readonly packageName: string;
  readonly binContents: Readonly<Record<string, string | null>>;
}): readonly string[] =>
  Object.entries(binContents)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([binPath, content]) => {
      if (content === null) {
        return [`${packageName}: bin ファイルが存在しません: ${binPath}`];
      }
      const [firstLine = ''] = content.split(/\r?\n/, 1);
      if (!SHEBANG_PATTERN.test(firstLine)) {
        return [
          `${packageName}: bin ファイルの先頭行がシバン (#!) ではありません: ${binPath} (先頭行: ${JSON.stringify(firstLine)})`,
        ];
      }
      return [];
    });

const readManifest = (manifestPath: string): PackageManifest => {
  const parsed = PackageManifestSchema.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));
  if (!parsed.success) {
    throw new Error(`Invalid package.json at ${manifestPath}: ${parsed.error.message}`);
  }
  return parsed.data;
};

const listWorkspacePackages = () =>
  readdirSync(packagesDir, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(packagesDir, entry.name, 'package.json')),
    )
    .map((entry) => {
      const dir = join(packagesDir, entry.name);
      return {
        dirName: entry.name,
        dir,
        manifest: readManifest(join(dir, 'package.json')),
      };
    })
    .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));

const runPnpmPackDryRun = (packageDir: string): readonly string[] => {
  const result = spawnSync('pnpm', ['--dir', packageDir, 'pack', '--dry-run', '--json'], {
    encoding: 'utf8',
    timeout: PACK_SPAWN_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    throw new Error(`pnpm pack failed for ${packageDir}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `pnpm pack exited with status ${String(result.status)} for ${packageDir}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  const parsed = PackJsonSchema.safeParse(JSON.parse(result.stdout));
  if (!parsed.success) {
    throw new Error(`Invalid pnpm pack JSON for ${packageDir}: ${parsed.error.message}`);
  }
  return parsed.data.files.map((entry) => entry.path);
};

const createdDistDirs: string[] = [];

afterEach(() => {
  for (const dir of createdDistDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('梱包検査ロジックの単体テスト', () => {
  it('exports・main・types・bin が指すファイルの欠落を検出する', () => {
    const manifest: PackageManifest = {
      name: '@keel/example',
      main: './dist/index.js',
      types: './dist/index.d.ts',
      bin: { example: './dist/bin.js' },
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.js' },
        './testing': { types: './dist/testing.d.ts', import: './dist/testing.js' },
        './nested': { node: { import: './dist/node.js' } },
      },
    };

    const violations = checkPackedFiles({
      packageName: manifest.name,
      manifest,
      packedPaths: ['package.json', 'dist/index.js', 'dist/index.d.ts'],
    });

    expect(violations).toEqual([
      '@keel/example: 宣言された公開ファイルが tarball に含まれていません: dist/bin.js',
      '@keel/example: 宣言された公開ファイルが tarball に含まれていません: dist/node.js',
      '@keel/example: 宣言された公開ファイルが tarball に含まれていません: dist/testing.d.ts',
      '@keel/example: 宣言された公開ファイルが tarball に含まれていません: dist/testing.js',
    ]);
  });

  it('禁止ファイルの混入を検出する', () => {
    const manifest: PackageManifest = {
      name: '@keel/example',
      main: './dist/index.js',
      exports: {
        '.': './dist/index.js',
        './styles.css': './src/styles.css',
      },
    };

    const violations = checkPackedFiles({
      packageName: manifest.name,
      manifest,
      packedPaths: [
        'package.json',
        'dist/index.js',
        'dist/cli.test.d.ts',
        'dist/cli.spec.js',
        'dist/testing/fixture.d.ts',
        'presets/foo.test.ts',
        'testing/helper.js',
        'test/__snapshots__/bar.snap',
        'tsconfig.json',
        'tsconfig.build.json',
        'vitest.config.ts',
        'node_modules/pkg/index.js',
        'src/internal.ts',
        'src/styles.css',
      ],
    });

    expect(violations).toEqual([
      '@keel/example: tarball に含めてはいけない spec file が入っています: dist/cli.spec.js',
      '@keel/example: tarball に含めてはいけない test file が入っています: dist/cli.test.d.ts',
      '@keel/example: tarball に含めてはいけない testing/ 配下のファイル が入っています: dist/testing/fixture.d.ts',
      '@keel/example: tarball に含めてはいけない node_modules entry が入っています: node_modules/pkg/index.js',
      '@keel/example: tarball に含めてはいけない test file が入っています: presets/foo.test.ts',
      '@keel/example: exports 等で公開していない src/ 配下のファイル が tarball に入っています: src/internal.ts',
      '@keel/example: tarball に含めてはいけない snapshot file が入っています: test/__snapshots__/bar.snap',
      '@keel/example: tarball に含めてはいけない testing/ 配下のファイル が入っています: testing/helper.js',
      '@keel/example: exports 等で公開していない tsconfig file が tarball に入っています: tsconfig.build.json',
      '@keel/example: exports 等で公開していない tsconfig file が tarball に入っています: tsconfig.json',
      '@keel/example: tarball に含めてはいけない vitest config file が入っています: vitest.config.ts',
    ]);
  });

  it('公開しているファイル dist/testing.js は、testing/ 配下のファイルとはみなさない', () => {
    expect(
      checkPackedFiles({
        packageName: '@keel/example',
        manifest: {
          name: '@keel/example',
          exports: { './testing': { types: './dist/testing.d.ts', import: './dist/testing.js' } },
        },
        packedPaths: ['package.json', 'dist/testing.js', 'dist/testing.d.ts'],
      }),
    ).toEqual([]);
  });

  it('exports で明示的に公開した src/ と tsconfig プリセットは許可し、未公開なら拒否する', () => {
    const allowedViolations = checkPackedFiles({
      packageName: '@keel/example',
      manifest: {
        name: '@keel/example',
        exports: {
          './styles.css': './src/styles.css',
          './tsconfig.base.json': './presets/tsconfig.base.json',
        },
      },
      packedPaths: ['package.json', 'src/styles.css', 'presets/tsconfig.base.json'],
    });
    expect(allowedViolations).toEqual([]);

    const deniedViolations = checkPackedFiles({
      packageName: '@keel/example',
      manifest: {
        name: '@keel/example',
        exports: { '.': './dist/index.js' },
      },
      packedPaths: [
        'package.json',
        'dist/index.js',
        'src/styles.css',
        'presets/tsconfig.base.json',
      ],
    });
    expect(deniedViolations).toEqual([
      '@keel/example: exports 等で公開していない tsconfig file が tarball に入っています: presets/tsconfig.base.json',
      '@keel/example: exports 等で公開していない src/ 配下のファイル が tarball に入っています: src/styles.css',
    ]);
  });

  it('bin ファイルのシバン有無を検査する', () => {
    expect(
      checkBinShebangs({
        packageName: '@keel/cli',
        binContents: { 'dist/bin.js': '#!/usr/bin/env node\nconsole.log("ok");\n' },
      }),
    ).toEqual([]);

    expect(
      checkBinShebangs({
        packageName: '@keel/cli',
        binContents: {
          'dist/bin.js': 'import { runCli } from "./cli.js";\n',
          'dist/empty.js': '#!\n',
          'dist/missing.js': null,
        },
      }),
    ).toEqual([
      '@keel/cli: bin ファイルの先頭行がシバン (#!) ではありません: dist/bin.js (先頭行: "import { runCli } from \\"./cli.js\\";")',
      '@keel/cli: bin ファイルの先頭行がシバン (#!) ではありません: dist/empty.js (先頭行: "#!")',
      '@keel/cli: bin ファイルが存在しません: dist/missing.js',
    ]);
  });

  it('dist/ が無いときと空のときは、pnpm build を促して失敗として報告する', () => {
    const expected = [
      '@keel/example: dist/ が存在しないか空です。dist の検査の前に pnpm build を実行してください',
    ];
    expect(checkDistFiles({ packageName: '@keel/example', distPaths: null })).toEqual(expected);
    expect(checkDistFiles({ packageName: '@keel/example', distPaths: [] })).toEqual(expected);
  });

  it('dist/ のテストとテスト用の補助のファイルを検出し、公開しているファイル testing.js は検出しない', () => {
    expect(
      checkDistFiles({
        packageName: '@keel/example',
        distPaths: [
          'index.js',
          'testing.js',
          'testing.d.ts',
          'testing',
          'cli.test.d.ts',
          'rules/x.spec.js',
          'testing/helper.d.ts',
          'rules\\testing\\y.js',
          'rules\\z.test.d.ts.map',
        ],
      }),
    ).toEqual([
      '@keel/example: dist/ に test file があります: dist/cli.test.d.ts',
      '@keel/example: dist/ に testing/ 配下のファイル があります: dist/rules/testing/y.js',
      '@keel/example: dist/ に spec file があります: dist/rules/x.spec.js',
      '@keel/example: dist/ に test file があります: dist/rules/z.test.d.ts.map',
      '@keel/example: dist/ に testing/ 配下のファイル があります: dist/testing/helper.d.ts',
    ]);
  });

  it('dist/ の中は下の階層のファイルまで読み、dist/ が無いときは null を返す', () => {
    const packageDir = mkdtempSync(join(tmpdir(), 'keel-package-pack-dist-'));
    createdDistDirs.push(packageDir);
    const distDir = join(packageDir, 'dist');
    expect(readDistPaths(distDir)).toBeNull();

    mkdirSync(join(distDir, 'rules', 'testing'), { recursive: true });
    writeFileSync(join(distDir, 'index.js'), '');
    writeFileSync(join(distDir, 'rules', 'x.test.d.ts'), '');
    writeFileSync(join(distDir, 'rules', 'testing', 'helper.d.ts'), '');

    expect(
      checkDistFiles({ packageName: '@keel/example', distPaths: readDistPaths(distDir) }),
    ).toEqual([
      '@keel/example: dist/ に testing/ 配下のファイル があります: dist/rules/testing/helper.d.ts',
      '@keel/example: dist/ に test file があります: dist/rules/x.test.d.ts',
    ]);
  });

  it('dist/ を公開するパッケージで dist/ がない場合は失敗として報告する', () => {
    const violations = checkBuildPrecondition({
      packageName: '@keel/runtime',
      manifest: {
        name: '@keel/runtime',
        exports: { '.': './dist/index.js' },
      },
      hasDistDir: false,
    });

    expect(violations).toEqual([
      '@keel/runtime: dist/ が存在しません。梱包検査の前に pnpm build を実行してください',
    ]);
  });
});

describe('全ワークスペースパッケージの pnpm pack 梱包内容検査', () => {
  const workspacePackages = listWorkspacePackages();

  it('全 6 ワークスペースパッケージが検査対象になっている', () => {
    expect(workspacePackages.map((pkg) => pkg.manifest.name)).toEqual([
      ...EXPECTED_WORKSPACE_PACKAGES,
    ]);
  });

  it.each(workspacePackages)(
    '$manifest.name の tarball に公開ファイルが揃い、不要ファイルが混入していない',
    ({ dir, manifest }) => {
      const preconditionViolations = checkBuildPrecondition({
        packageName: manifest.name,
        manifest,
        hasDistDir: existsSync(join(dir, 'dist')),
      });
      expect(preconditionViolations).toEqual([]);

      const packedPaths = runPnpmPackDryRun(dir);
      const packViolations = checkPackedFiles({
        packageName: manifest.name,
        manifest,
        packedPaths,
      });
      expect(packViolations).toEqual([]);

      const binPaths = collectBinPaths(manifest.bin);
      const binContents = Object.fromEntries(
        binPaths.map((binPath) => {
          const absPath = join(dir, binPath);
          return [binPath, existsSync(absPath) ? readFileSync(absPath, 'utf8') : null];
        }),
      );
      const shebangViolations = checkBinShebangs({
        packageName: manifest.name,
        binContents,
      });
      expect(shebangViolations).toEqual([]);
    },
    PACK_TEST_TIMEOUT_MS,
  );

  const distCheckedPackages = workspacePackages.filter(
    (pkg) =>
      publishesDist(pkg.manifest) && !DIST_WITH_TEST_FILES_PACKAGES.includes(pkg.manifest.name),
  );

  it('dist を公開するパッケージは、@keel/e2e を除いて、どれも dist の検査の対象になっている', () => {
    expect(distCheckedPackages.map((pkg) => pkg.manifest.name)).toEqual([
      '@keel/cli',
      '@keel/eslint-plugin',
      '@keel/runtime',
      '@keel/ui',
    ]);
  });

  it.each(distCheckedPackages)(
    '$manifest.name の dist に、テストとテスト用の補助のファイルが無い',
    ({ dir, manifest }) => {
      expect(
        checkDistFiles({
          packageName: manifest.name,
          distPaths: readDistPaths(join(dir, 'dist')),
        }),
      ).toEqual([]);
    },
  );
});
