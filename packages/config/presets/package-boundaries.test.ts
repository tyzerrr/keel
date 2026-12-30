import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const configPackageDir = resolve(presetsDir, '..');
const packagesDir = resolve(configPackageDir, '..');
const repoRoot = resolve(packagesDir, '..');

const SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]sx?)$/;

const BUILTIN_MODULES: ReadonlySet<string> = new Set(builtinModules);

const ExportEntrySchema = z.union([
  z.string(),
  z
    .object({
      types: z.string().optional(),
      import: z.string().optional(),
      default: z.string().optional(),
    })
    .strict(),
]);

const PackageManifestSchema = z.object({
  name: z.string(),
  version: z.string().optional(),
  main: z.string().optional(),
  types: z.string().optional(),
  engines: z
    .object({
      node: z.string().optional(),
    })
    .optional(),
  scripts: z.record(z.string(), z.string()).optional(),
  exports: z.record(z.string(), ExportEntrySchema).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.object({ optional: z.boolean().optional() }))
    .optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

type PackageManifest = z.infer<typeof PackageManifestSchema>;

const REQUIRED_ROOT_RECURSIVE_SCRIPTS = [
  ['build', 'pnpm -r --if-present build'],
  ['typecheck', 'pnpm -r --if-present typecheck'],
  ['test', 'pnpm -r --workspace-concurrency=1 --no-bail --if-present test'],
] as const;

const REQUIRED_ROOT_OXLINT_FLAGS = [
  '--deny-warnings',
  '--disable-nested-config',
  '--no-ignore=vcs,cli',
] as const;

const REQUIRED_ROOT_OXLINT_COMMAND = `oxlint -c oxlint.json ${REQUIRED_ROOT_OXLINT_FLAGS.join(' ')} .`;

const NOOP_COMMAND_PATTERN = /^(?:true|:|exit\s+0|echo\b.*)$/;

const NON_AND_OPERATOR_PATTERN = /[;|\n]|(?<!&)&(?!&)/;

const hasScriptFailureSuppression = (command: string): boolean =>
  NON_AND_OPERATOR_PATTERN.test(command);

const isNoopCommand = (command: string): boolean => NOOP_COMMAND_PATTERN.test(command.trim());

const splitAndSegments = (command: string): readonly string[] =>
  command
    .split('&&')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '');

const isRootOxlintCommand = (segment: string): boolean => {
  const [bin = '', ...args] = segment.split(/\s+/);
  return (
    /^(?:\.\/\S+\/)?oxlint$/.test(bin) &&
    args.some((arg, index) => arg === '-c' && args[index + 1] === 'oxlint.json') &&
    REQUIRED_ROOT_OXLINT_FLAGS.every((flag) => args.includes(flag)) &&
    args.includes('.')
  );
};

const publishesDistOutput = (
  manifest: Pick<PackageManifest, 'main' | 'types' | 'exports'>,
): boolean => {
  const exportTargets = Object.values(manifest.exports ?? {}).flatMap(extractExportTargets);
  return [manifest.main, manifest.types, ...exportTargets].some(
    (target) => target !== undefined && target.startsWith('./dist/'),
  );
};

const checkRootVerificationScripts = (
  filePath: string,
  scripts: Readonly<Record<string, string>> | undefined,
): readonly string[] => {
  const recursiveViolations = REQUIRED_ROOT_RECURSIVE_SCRIPTS.flatMap(([name, expected]) => {
    const actual = scripts?.[name]?.trim();
    if (actual === undefined || actual === '') {
      return [
        `${filePath}: scripts.${name} が未定義です。"${name}": "${expected}" を指定してください`,
      ];
    }
    return actual === expected
      ? []
      : [
          `${filePath}: scripts.${name} ("${actual}") が規約と一致しません。"${name}": "${expected}" を指定してください`,
        ];
  });

  const lintScript = scripts?.['lint']?.trim();
  const lintViolations = (() => {
    if (lintScript === undefined || lintScript === '') {
      return [`${filePath}: scripts.lint が未定義です。oxlint と eslint を実行するコマンドを指定してください`];
    }
    if (isNoopCommand(lintScript) || hasScriptFailureSuppression(lintScript)) {
      return [
        `${filePath}: scripts.lint ("${lintScript}") が骨抜きまたは失敗握りつぶしになっています。${REQUIRED_ROOT_OXLINT_COMMAND} と eslint -c eslint.config.js . を && だけでつないでください（; や | は失敗を握りつぶします）`,
      ];
    }
    const segments = splitAndSegments(lintScript);
    const hasOxlint = segments.some(isRootOxlintCommand);
    const hasEslint = segments.includes('eslint -c eslint.config.js .');
    return [
      ...(hasOxlint
        ? []
        : [
            `${filePath}: scripts.lint に必須のフラグをすべて付けた oxlint 実行 (${REQUIRED_ROOT_OXLINT_COMMAND}) が含まれていません`,
          ]),
      ...(hasEslint ? [] : [`${filePath}: scripts.lint に eslint -c eslint.config.js . 実行が含まれていません`]),
    ];
  })();

  return [...recursiveViolations, ...lintViolations];
};

const checkPackageVerificationScripts = (
  filePath: string,
  manifest: Pick<PackageManifest, 'main' | 'types' | 'exports' | 'scripts'>,
): readonly string[] => {
  const scripts = manifest.scripts ?? {};
  const typecheck = scripts['typecheck']?.trim();
  const typecheckViolations =
    typecheck === undefined || typecheck === ''
      ? [
          `${filePath}: scripts.typecheck がないため pnpm typecheck で検証されません。"typecheck": "tsc --noEmit" を指定してください`,
        ]
      : typecheck === 'tsc --noEmit'
        ? []
        : [
            `${filePath}: scripts.typecheck ("${typecheck}") が骨抜きまたは規約外です。"typecheck": "tsc --noEmit" を指定してください`,
          ];

  const testScript = scripts['test']?.trim();
  const testViolations =
    testScript === undefined || testScript === ''
      ? [
          `${filePath}: scripts.test がないため pnpm test で検証されません。"test": "vitest run" を指定してください`,
        ]
      : testScript === 'vitest run'
        ? []
        : [
            `${filePath}: scripts.test ("${testScript}") が骨抜きまたは規約外です。"test": "vitest run" を指定してください`,
          ];

  const buildScript = scripts['build']?.trim();
  const needsBuild = publishesDistOutput(manifest);
  const buildViolations = (() => {
    if (buildScript === undefined || buildScript === '') {
      return needsBuild
        ? [
            `${filePath}: ./dist/ を公開していますが scripts.build がありません。tsdown と tsc を実行する build スクリプトを指定してください`,
          ]
        : [];
    }
    if (isNoopCommand(buildScript) || hasScriptFailureSuppression(buildScript)) {
      return [
        `${filePath}: scripts.build ("${buildScript}") が骨抜きまたは失敗握りつぶしになっています。&& だけでつないでください（; や | は失敗を握りつぶします）`,
      ];
    }
    if (!needsBuild) {
      return [];
    }
    const segments = splitAndSegments(buildScript);
    const hasTsdown = segments.some((segment) => /^tsdown\b/.test(segment));
    const hasTsc = segments.some((segment) => /^tsc\b/.test(segment));
    return hasTsdown && hasTsc
      ? []
      : [
          `${filePath}: scripts.build ("${buildScript}") に tsdown と tsc の両方が含まれていません`,
        ];
  })();

  return [...typecheckViolations, ...testViolations, ...buildViolations];
};

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const DEPENDENCY_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'devDependencies',
] as const;

const checkWorkspaceVersions = (
  packages: readonly { readonly name: string; readonly version: string | undefined }[],
): readonly string[] => {
  if (packages.length === 0) {
    return ['ワークスペースパッケージが 1 つも見つかりません'];
  }
  const invalidViolations = packages.flatMap((pkg) => {
    if (pkg.version === undefined || pkg.version.trim() === '') {
      return [`${pkg.name}: version が未定義です`];
    }
    if (!SEMVER_PATTERN.test(pkg.version)) {
      return [`${pkg.name}: version ("${pkg.version}") が有効な SemVer ではありません`];
    }
    return [];
  });
  if (invalidViolations.length > 0) {
    return invalidViolations;
  }
  const distinctVersions = [...new Set(packages.map((pkg) => pkg.version ?? ''))].sort((a, b) =>
    a.localeCompare(b),
  );
  if (distinctVersions.length <= 1) {
    return [];
  }
  const breakdown = packages
    .map((pkg) => `${pkg.name}@${pkg.version ?? ''}`)
    .sort((a, b) => a.localeCompare(b))
    .join(', ');
  return [`全ワークスペースパッケージの version が一致していません: ${breakdown}`];
};

const checkInternalWorkspaceDependencies = ({
  workspacePackageNames,
  manifests,
}: {
  readonly workspacePackageNames: ReadonlySet<string>;
  readonly manifests: readonly Pick<
    PackageManifest,
    'name' | 'dependencies' | 'peerDependencies' | 'optionalDependencies' | 'devDependencies'
  >[];
}): readonly string[] =>
  manifests.flatMap((manifest) =>
    DEPENDENCY_FIELDS.flatMap((field) =>
      Object.entries(manifest[field] ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([depName, specifier]) => {
          if (!workspacePackageNames.has(depName) || specifier === 'workspace:*') {
            return [];
          }
          return [
            `${manifest.name}: ${field}.${depName} は "workspace:*" である必要があります (実際: "${specifier}")`,
          ];
        }),
    ),
  );

const readManifest = (manifestPath: string) => {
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
    .sort((a, b) => a.dirName.localeCompare(b.dirName));

const collectSourceFiles = (dir: string): readonly string[] => {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      return collectSourceFiles(fullPath);
    }
    return SOURCE_FILE_PATTERN.test(entry.name) ? [fullPath] : [];
  });
};

const extractExternalPackageName = (specifier: string): string | null => {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) {
    return null;
  }
  if (BUILTIN_MODULES.has(specifier)) {
    return null;
  }
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/');
    return scope !== undefined && name !== undefined ? `${scope}/${name}` : null;
  }
  const [name] = specifier.split('/');
  if (name === undefined || name === '' || BUILTIN_MODULES.has(name)) {
    return null;
  }
  return name;
};

const resolveExportTargetCandidates = (pkgDir: string, target: string): readonly string[] => {
  if (!target.startsWith('./dist/') || existsSync(join(pkgDir, 'dist'))) {
    return [resolve(pkgDir, target)];
  }
  const srcRelative = target.replace(/^\.\/dist\//, './src/');
  if (srcRelative.endsWith('.d.ts')) {
    const stem = srcRelative.slice(0, -'.d.ts'.length);
    return [resolve(pkgDir, `${stem}.ts`), resolve(pkgDir, `${stem}.tsx`)];
  }
  if (srcRelative.endsWith('.js')) {
    const stem = srcRelative.slice(0, -'.js'.length);
    return [resolve(pkgDir, `${stem}.ts`), resolve(pkgDir, `${stem}.tsx`)];
  }
  if (srcRelative.endsWith('.d.mts') || srcRelative.endsWith('.mjs')) {
    const stem = srcRelative.replace(/(?:\.d\.mts|\.mjs)$/, '');
    return [resolve(pkgDir, `${stem}.mts`)];
  }
  if (srcRelative.endsWith('.d.cts') || srcRelative.endsWith('.cjs')) {
    const stem = srcRelative.replace(/(?:\.d\.cts|\.cjs)$/, '');
    return [resolve(pkgDir, `${stem}.cts`)];
  }
  return [resolve(pkgDir, srcRelative)];
};

const extractExportTargets = (entry: z.infer<typeof ExportEntrySchema>): readonly string[] => {
  if (typeof entry === 'string') {
    return [entry];
  }
  return [entry.types, entry.import, entry.default].flatMap((value) =>
    value === undefined ? [] : [value],
  );
};

describe('パッケージ境界と依存マニフェスト検証', () => {
  const rootManifest = readManifest(join(repoRoot, 'package.json'));
  const workspacePackages = listWorkspacePackages();

  it('全ワークスペースパッケージがルートと一致する engines.node (>=26) を宣言している', () => {
    expect(rootManifest.engines?.node).toBe('>=26');
    expect(workspacePackages.map((pkg) => pkg.manifest.name)).toEqual([
      '@keel/cli',
      '@keel/config',
      '@keel/e2e',
      '@keel/eslint-plugin',
      '@keel/runtime',
      '@keel/ui',
    ]);

    const mismatches = workspacePackages
      .filter((pkg) => pkg.manifest.engines?.node !== rootManifest.engines?.node)
      .map((pkg) => `${pkg.manifest.name}: ${String(pkg.manifest.engines?.node)}`);

    expect(mismatches).toEqual([]);
  });

  it('@keel/config のソースとテストが参照する全外部パッケージが package.json に宣言されている', () => {
    const configManifest = readManifest(join(configPackageDir, 'package.json'));
    const declaredPackages = new Set([
      ...Object.keys(configManifest.dependencies ?? {}),
      ...Object.keys(configManifest.peerDependencies ?? {}),
      ...Object.keys(configManifest.devDependencies ?? {}),
    ]);

    const scannedFiles = [
      ...collectSourceFiles(join(configPackageDir, 'presets')),
      ...collectSourceFiles(join(configPackageDir, 'test')),
    ];
    expect(scannedFiles.length).toBeGreaterThan(0);

    const undeclaredImports = scannedFiles.flatMap((filePath) => {
      const source = readFileSync(filePath, 'utf8');
      const { importedFiles } = ts.preProcessFile(source, true, true);
      return importedFiles.flatMap((ref) => {
        const pkgName = extractExternalPackageName(ref.fileName);
        if (pkgName === null || declaredPackages.has(pkgName)) {
          return [];
        }
        return [`${filePath}: ${pkgName} (from "${ref.fileName}")`];
      });
    });

    expect(undeclaredImports).toEqual([]);
  });

  it('全ワークスペースパッケージの exports サブパスが実在するファイルを指している', () => {
    const missingTargets = workspacePackages.flatMap((pkg) => {
      const exportsMap = pkg.manifest.exports ?? {};
      return Object.entries(exportsMap).flatMap(([subpath, entry]) =>
        extractExportTargets(entry).flatMap((target) => {
          const candidates = resolveExportTargetCandidates(pkg.dir, target);
          const exists = candidates.some((candidate) => existsSync(candidate));
          return exists ? [] : [`${pkg.manifest.name} (${subpath}) -> ${target}`];
        }),
      );
    });

    expect(missingTargets).toEqual([]);
  });

  it('@keel/runtime と @keel/e2e が共有ライブラリを peerDependencies として宣言している', () => {
    const runtimeManifest = readManifest(join(packagesDir, 'runtime', 'package.json'));
    const e2eManifest = readManifest(join(packagesDir, 'e2e', 'package.json'));

    expect(Object.keys(runtimeManifest.peerDependencies ?? {}).sort()).toEqual([
      '@hono/zod-openapi',
      'drizzle-orm',
      'hono',
      'neverthrow',
      'zod',
    ]);
    expect(runtimeManifest.dependencies).toBeUndefined();
    expect(runtimeManifest.peerDependenciesMeta).toEqual({
      '@hono/zod-openapi': { optional: true },
      hono: { optional: true },
    });

    expect(Object.keys(e2eManifest.peerDependencies ?? {}).sort()).toEqual([
      '@playwright/test',
      'neverthrow',
      'zod',
    ]);
    expect(Object.keys(e2eManifest.dependencies ?? {})).toEqual(['@keel/runtime']);
  });

  it('全ワークスペースパッケージの version が一致している', () => {
    const versionViolations = checkWorkspaceVersions(
      workspacePackages.map((pkg) => ({
        name: pkg.manifest.name,
        version: pkg.manifest.version,
      })),
    );
    expect(versionViolations).toEqual([]);
  });

  it('ワークスペースパッケージ間の依存がすべて workspace:* である', () => {
    const workspacePackageNames = new Set(workspacePackages.map((pkg) => pkg.manifest.name));
    const depViolations = checkInternalWorkspaceDependencies({
      workspacePackageNames,
      manifests: [rootManifest, ...workspacePackages.map((pkg) => pkg.manifest)],
    });
    expect(depViolations).toEqual([]);
  });
});

describe('バージョン一致・内部依存検証ロジックの単体テスト', () => {
  it('version の欠落・不正な SemVer・パッケージ間の不一致を検出する', () => {
    expect(
      checkWorkspaceVersions([
        { name: '@keel/runtime', version: '0.1.0' },
        { name: '@keel/ui', version: undefined },
      ]),
    ).toEqual(['@keel/ui: version が未定義です']);

    expect(
      checkWorkspaceVersions([
        { name: '@keel/runtime', version: '0.1.0' },
        { name: '@keel/ui', version: 'v0.1' },
      ]),
    ).toEqual(['@keel/ui: version ("v0.1") が有効な SemVer ではありません']);

    expect(
      checkWorkspaceVersions([
        { name: '@keel/ui', version: '0.2.0' },
        { name: '@keel/runtime', version: '0.1.0' },
      ]),
    ).toEqual([
      '全ワークスペースパッケージの version が一致していません: @keel/runtime@0.1.0, @keel/ui@0.2.0',
    ]);
  });

  it('全パッケージが同一の有効な SemVer なら違反 0 件で通る', () => {
    expect(
      checkWorkspaceVersions([
        { name: '@keel/runtime', version: '0.1.0' },
        { name: '@keel/ui', version: '0.1.0' },
      ]),
    ).toEqual([]);

    expect(
      checkWorkspaceVersions([
        { name: '@keel/runtime', version: '0.2.0-rc.1' },
        { name: '@keel/ui', version: '0.2.0-rc.1' },
      ]),
    ).toEqual([]);
  });

  it('パッケージ間依存が workspace:* 以外の場合は全依存セクションで検出する', () => {
    const workspacePackageNames = new Set(['@keel/runtime', '@keel/eslint-plugin', '@keel/ui']);
    const violations = checkInternalWorkspaceDependencies({
      workspacePackageNames,
      manifests: [
        {
          name: '@keel/ui',
          dependencies: {
            '@keel/runtime': '0.1.0',
            zod: '^3.25.0',
          },
          peerDependencies: {
            '@keel/eslint-plugin': 'workspace:^',
          },
          optionalDependencies: {
            '@keel/runtime': 'link:../runtime',
          },
          devDependencies: {
            '@keel/eslint-plugin': '^0.1.0',
          },
        },
      ],
    });

    expect(violations).toEqual([
      '@keel/ui: dependencies.@keel/runtime は "workspace:*" である必要があります (実際: "0.1.0")',
      '@keel/ui: peerDependencies.@keel/eslint-plugin は "workspace:*" である必要があります (実際: "workspace:^")',
      '@keel/ui: optionalDependencies.@keel/runtime は "workspace:*" である必要があります (実際: "link:../runtime")',
      '@keel/ui: devDependencies.@keel/eslint-plugin は "workspace:*" である必要があります (実際: "^0.1.0")',
    ]);
  });

  it('パッケージ間依存が workspace:* で外部依存が通常範囲なら違反 0 件で通る', () => {
    const workspacePackageNames = new Set(['@keel/runtime', '@keel/ui']);
    const violations = checkInternalWorkspaceDependencies({
      workspacePackageNames,
      manifests: [
        {
          name: '@keel/ui',
          dependencies: {
            '@keel/runtime': 'workspace:*',
            zod: '^3.25.0',
          },
        },
      ],
    });

    expect(violations).toEqual([]);
  });
});

describe('検証スクリプト実体テスト (R3)', () => {
  const validRootScripts: Readonly<Record<string, string>> = {
    build: 'pnpm -r --if-present build',
    typecheck: 'pnpm -r --if-present typecheck',
    test: 'pnpm -r --workspace-concurrency=1 --no-bail --if-present test',
    lint: 'pnpm --filter @keel/eslint-plugin build && ./packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
  };

  describe('ルート package.json の違反検出 (invalid)', () => {
    it.each([
      [
        'scripts.test が欠落している',
        { build: validRootScripts['build'] ?? '', typecheck: validRootScripts['typecheck'] ?? '', lint: validRootScripts['lint'] ?? '' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test が true に骨抜きされている',
        { ...validRootScripts, test: 'true' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test が元の並列実行形 (pnpm -r --if-present test) のままになっている',
        { ...validRootScripts, test: 'pnpm -r --if-present test' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test から --workspace-concurrency=1 が外されている',
        { ...validRootScripts, test: 'pnpm -r --no-bail --if-present test' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test の --workspace-concurrency が 1 以外になっている',
        { ...validRootScripts, test: 'pnpm -r --workspace-concurrency=2 --no-bail --if-present test' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test から --no-bail が外されている',
        { ...validRootScripts, test: 'pnpm -r --workspace-concurrency=1 --if-present test' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test が --no-bail 付きでも || true で失敗を握りつぶしている',
        { ...validRootScripts, test: 'pnpm -r --workspace-concurrency=1 --no-bail --if-present test || true' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test が --no-bail 付きでも ; true で失敗を握りつぶしている',
        { ...validRootScripts, test: 'pnpm -r --workspace-concurrency=1 --no-bail --if-present test; true' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.test に --maxWorkers が直書きされている',
        { ...validRootScripts, test: 'pnpm -r --workspace-concurrency=1 --no-bail --if-present test --maxWorkers=4' },
        ['package.json', 'scripts.test', '"test": "pnpm -r --workspace-concurrency=1 --no-bail --if-present test"'],
      ],
      [
        'scripts.typecheck が || true で失敗を握りつぶしている',
        { ...validRootScripts, typecheck: 'pnpm -r --if-present typecheck || true' },
        ['package.json', 'scripts.typecheck', 'pnpm -r --if-present typecheck'],
      ],
      [
        'scripts.build が特定パッケージのみに絞られている',
        { ...validRootScripts, build: 'pnpm --filter @keel/cli build' },
        ['package.json', 'scripts.build', 'pnpm -r --if-present build'],
      ],
      [
        'scripts.lint が true に骨抜きされている',
        { ...validRootScripts, lint: 'true' },
        ['package.json', 'scripts.lint'],
      ],
      [
        'scripts.lint から eslint が抜かれている',
        {
          ...validRootScripts,
          lint: 'pnpm --filter @keel/eslint-plugin build && ./packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli .',
        },
        ['package.json', 'scripts.lint', 'eslint'],
      ],
      [
        'scripts.lint の eslint がルートの設定ファイルを -c で明示していない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint .',
        },
        ['package.json', 'scripts.lint', 'eslint -c eslint.config.js .'],
      ],
      [
        'scripts.lint に echo eslint しかなく eslint -c eslint.config.js . が含まれていない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && echo eslint',
        },
        ['package.json', 'scripts.lint', 'eslint'],
      ],
      [
        'scripts.lint から oxlint が抜かれている',
        { ...validRootScripts, lint: 'eslint -c eslint.config.js .' },
        ['package.json', 'scripts.lint', 'oxlint'],
      ],
      [
        'scripts.lint に @keel/oxlint フィルタしかなく oxlint 実行がない',
        {
          ...validRootScripts,
          lint: 'pnpm --filter @keel/oxlint build -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint'],
      ],
      [
        'scripts.lint の oxlint に -c oxlint.json がない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint', '-c oxlint.json'],
      ],
      [
        'scripts.lint の oxlint の -c がルートの oxlint.json 以外を指している',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c apps/oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint', '-c oxlint.json'],
      ],
      [
        'scripts.lint の oxlint に --deny-warnings がない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint', '--deny-warnings'],
      ],
      [
        'scripts.lint の oxlint に --disable-nested-config がない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint', '--disable-nested-config'],
      ],
      [
        'scripts.lint の oxlint に --no-ignore=vcs,cli がない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config . && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint', '--no-ignore=vcs,cli'],
      ],
      [
        'scripts.lint の oxlint の対象がリポジトリ全体 (.) ではない',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli apps && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', 'oxlint'],
      ],
      [
        'scripts.lint に || true の失敗握りつぶしがある',
        { ...validRootScripts, lint: `${validRootScripts['lint'] ?? ''} || true` },
        ['package.json', 'scripts.lint'],
      ],
      [
        'scripts.lint が ; でコマンドをつないでおり失敗を握りつぶし得る',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . ; eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', '&&'],
      ],
      [
        'scripts.lint が | でパイプしており失敗を握りつぶし得る',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . | cat && eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', '&&'],
      ],
      [
        'scripts.lint が || printf で失敗を握りつぶしている',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js . || printf x',
        },
        ['package.json', 'scripts.lint', '&&'],
      ],
      [
        'scripts.lint が単独の & でバックグラウンド実行している',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli . & eslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', '&&'],
      ],
      [
        'scripts.lint が改行で複数コマンドをつないでいる',
        {
          ...validRootScripts,
          lint: './packages/config/node_modules/.bin/oxlint -c oxlint.json --deny-warnings --disable-nested-config --no-ignore=vcs,cli .\neslint -c eslint.config.js .',
        },
        ['package.json', 'scripts.lint', '&&'],
      ],
    ])('%s', (_label, scripts, expectedFragments) => {
      const violations = checkRootVerificationScripts('package.json', scripts);
      expect(violations.length).toBeGreaterThan(0);
      const joined = violations.join('\n');
      for (const fragment of expectedFragments) {
        expect(joined).toContain(fragment);
      }
    });
  });

  describe('ワークスペースパッケージの scripts 違反検出 (invalid)', () => {
    it.each([
      [
        'scripts.test が欠落している',
        'packages/ui/package.json',
        { scripts: { typecheck: 'tsc --noEmit' } },
        ['packages/ui/package.json', 'scripts.test', 'vitest run'],
      ],
      [
        'scripts.test が true に骨抜きされている',
        'packages/ui/package.json',
        { scripts: { typecheck: 'tsc --noEmit', test: 'true' } },
        ['packages/ui/package.json', 'scripts.test', 'vitest run'],
      ],
      [
        'scripts.test が vitest run || true で失敗を握りつぶしている',
        'packages/ui/package.json',
        { scripts: { typecheck: 'tsc --noEmit', test: 'vitest run || true' } },
        ['packages/ui/package.json', 'scripts.test', 'vitest run'],
      ],
      [
        'scripts.test が vitest run --passWithNoTests になっている',
        'packages/ui/package.json',
        { scripts: { typecheck: 'tsc --noEmit', test: 'vitest run --passWithNoTests' } },
        ['packages/ui/package.json', 'scripts.test', 'vitest run'],
      ],
      [
        'scripts.typecheck が欠落している',
        'packages/ui/package.json',
        { scripts: { test: 'vitest run' } },
        ['packages/ui/package.json', 'scripts.typecheck', 'tsc --noEmit'],
      ],
      [
        'scripts.typecheck が echo skip に骨抜きされている',
        'packages/ui/package.json',
        { scripts: { typecheck: 'echo skip', test: 'vitest run' } },
        ['packages/ui/package.json', 'scripts.typecheck', 'tsc --noEmit'],
      ],
      [
        './dist/ を公開するパッケージに scripts.build がない',
        'packages/cli/package.json',
        {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
        },
        ['packages/cli/package.json', 'scripts.build'],
      ],
      [
        './dist/ を公開するパッケージの scripts.build が true に骨抜きされている',
        'packages/cli/package.json',
        {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: { build: 'true', typecheck: 'tsc --noEmit', test: 'vitest run' },
        },
        ['packages/cli/package.json', 'scripts.build'],
      ],
      [
        './dist/ を公開するパッケージの scripts.build に || true がある',
        'packages/cli/package.json',
        {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: {
            build: 'tsdown src/index.ts --out-dir dist && tsc --emitDeclarationOnly || true',
            typecheck: 'tsc --noEmit',
            test: 'vitest run',
          },
        },
        ['packages/cli/package.json', 'scripts.build'],
      ],
      [
        './dist/ を公開するパッケージの scripts.build に ; echo done がある',
        'packages/cli/package.json',
        {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: {
            build: 'tsdown a && tsc -p x ; echo done',
            typecheck: 'tsc --noEmit',
            test: 'vitest run',
          },
        },
        ['packages/cli/package.json', 'scripts.build', '&&'],
      ],
      [
        './dist/ を公開するパッケージの scripts.build に || printf x がある',
        'packages/cli/package.json',
        {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: {
            build: 'tsdown a && tsc -p x || printf x',
            typecheck: 'tsc --noEmit',
            test: 'vitest run',
          },
        },
        ['packages/cli/package.json', 'scripts.build', '&&'],
      ],
      [
        './dist/ を公開するパッケージの scripts.build に | cat がある',
        'packages/cli/package.json',
        {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: {
            build: 'tsdown a | cat && tsc -p x',
            typecheck: 'tsc --noEmit',
            test: 'vitest run',
          },
        },
        ['packages/cli/package.json', 'scripts.build', '&&'],
      ],
    ])('%s', (_label, filePath, manifest, expectedFragments) => {
      const violations = checkPackageVerificationScripts(filePath, manifest);
      expect(violations.length).toBeGreaterThan(0);
      const joined = violations.join('\n');
      for (const fragment of expectedFragments) {
        expect(joined).toContain(fragment);
      }
    });
  });

  describe('正しい検証スクリプトの通過 (valid)', () => {
    it('ルート package.json の標準スクリプトは違反 0 件で通る', () => {
      expect(checkRootVerificationScripts('package.json', validRootScripts)).toEqual([]);
      expect(
        checkRootVerificationScripts('package.json', {
          ...validRootScripts,
          lint: 'pnpm build && ./packages/config/node_modules/.bin/oxlint -c oxlint.json --type-aware --type-check --deny-warnings --disable-nested-config --no-ignore=vcs,cli . && eslint -c eslint.config.js .',
        }),
      ).toEqual([]);
    });

    it('ビルド出力を持たないパッケージは typecheck と test のみで通る', () => {
      expect(
        checkPackageVerificationScripts('packages/config/package.json', {
          exports: { './eslint': './presets/eslint.config.mjs' },
          scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
        }),
      ).toEqual([]);
    });

    it('./dist/ を公開するパッケージは tsdown + tsc の build と typecheck・test で通る', () => {
      expect(
        checkPackageVerificationScripts('packages/ui/package.json', {
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
          scripts: {
            build:
              'tsdown src/index.ts --format esm --no-dts --out-dir dist --clean && tsc -p tsconfig.build.json --emitDeclarationOnly',
            typecheck: 'tsc --noEmit',
            test: 'vitest run',
          },
        }),
      ).toEqual([]);
    });
  });

  it('リポジトリのルートと全ワークスペースパッケージの package.json が検証スクリプト実体規約を満たしている', () => {
    const rootManifest = readManifest(join(repoRoot, 'package.json'));
    const workspacePackages = listWorkspacePackages();

    expect(checkRootVerificationScripts('package.json', rootManifest.scripts)).toEqual([]);

    const packageViolations = workspacePackages.flatMap((pkg) =>
      checkPackageVerificationScripts(`packages/${pkg.dirName}/package.json`, pkg.manifest),
    );
    expect(packageViolations).toEqual([]);
  });
});

const FORBIDDEN_CONFIG_EXPORT_PATTERNS: readonly RegExp[] = [/(?:^|\/)eslint-base(?:\.|$)/, /\*/];

const checkForbiddenConfigExports = (exportsMap: PackageManifest['exports']): readonly string[] => {
  if (exportsMap === undefined) {
    return [];
  }
  return Object.entries(exportsMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([subpath, entry]) => {
      const keyForbidden = FORBIDDEN_CONFIG_EXPORT_PATTERNS.some((pattern) =>
        pattern.test(subpath),
      );
      const forbiddenTargets = extractExportTargets(entry).filter((target) =>
        FORBIDDEN_CONFIG_EXPORT_PATTERNS.some((pattern) => pattern.test(target)),
      );
      return [
        ...(keyForbidden
          ? [
              `@keel/config: exports["${subpath}"] は内部モジュール eslint-base やワイルドカードを公開するため禁止です`,
            ]
          : []),
        ...forbiddenTargets.map(
          (target) =>
            `@keel/config: exports["${subpath}"] の参照先 "${target}" は内部モジュール eslint-base やワイルドカードを公開するため禁止です`,
        ),
      ];
    });
};

describe('@keel/config の内部モジュール非公開境界 (#212 R2)', () => {
  it.each([
    [
      'サブパス ./eslint-base を直接公開している',
      { './eslint-base': './presets/eslint-base.mjs' },
      './eslint-base',
    ],
    [
      'オブジェクト形式で types / import に eslint-base を公開している',
      {
        './eslint-base': {
          types: './presets/eslint-base.d.mts',
          import: './presets/eslint-base.mjs',
        },
      },
      './presets/eslint-base.mjs',
    ],
    [
      '別名サブパス経由で ./presets/eslint-base.mjs を公開している',
      { './internal': './presets/eslint-base.mjs' },
      './presets/eslint-base.mjs',
    ],
    [
      'default 経由で ./presets/eslint-base.d.mts を公開している',
      { './internal': { default: './presets/eslint-base.d.mts' } },
      './presets/eslint-base.d.mts',
    ],
    [
      'ワイルドカード ./presets/* で内部モジュールを公開している',
      { './presets/*': './presets/*' },
      './presets/*',
    ],
    [
      'ワイルドカード ./* で内部モジュールを公開している',
      { './*': './presets/*.mjs' },
      './*',
    ],
  ])('禁止される exports を検出する: %s', (_label, exportsMap, expectedFragment) => {
    const violations = checkForbiddenConfigExports(exportsMap);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join('\n')).toContain(expectedFragment);
  });

  it('通常の公開プリセットのみの exports は違反 0 件で通る', () => {
    expect(
      checkForbiddenConfigExports({
        './eslint': {
          types: './presets/eslint.config.d.mts',
          import: './presets/eslint.config.mjs',
        },
        './eslint-arch': {
          types: './presets/architecture-eslint.d.mts',
          import: './presets/architecture-eslint.mjs',
        },
        './oxlint.json': './presets/oxlint.json',
      }),
    ).toEqual([]);
  });

  it.each(['node', 'require', 'module-sync'])(
    '検査対象外の条件キー %s を含む exports はマニフェストとして受け付けない',
    (condition) => {
      const parsed = PackageManifestSchema.safeParse({
        name: '@keel/config',
        exports: { './internal': { [condition]: './presets/eslint-base.mjs' } },
      });
      expect(parsed.success).toBe(false);
    },
  );

  it('実際の @keel/config の package.json が eslint-base を公開していない', () => {
    const configManifest = readManifest(join(configPackageDir, 'package.json'));
    expect(checkForbiddenConfigExports(configManifest.exports)).toEqual([]);
  });
});
