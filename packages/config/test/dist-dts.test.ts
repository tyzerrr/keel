import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

const testDir = dirname(fileURLToPath(import.meta.url));
const configPackageDir = resolve(testDir, '..');
const packagesDir = resolve(configPackageDir, '..');
const repoRoot = resolve(packagesDir, '..');
const tsconfigPresetPath = join(configPackageDir, 'presets', 'tsconfig.base.json');

const DTS_FIXTURE_TIMEOUT_MS = 60_000;
const DTS_TEST_TIMEOUT_MS = 120_000;

const EXPECTED_WORKSPACE_PACKAGES = [
  '@keel/cli',
  '@keel/config',
  '@keel/e2e',
  '@keel/eslint-plugin',
  '@keel/runtime',
  '@keel/ui',
] as const;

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
  types: z.string().optional(),
  exports: z.record(z.string(), ExportTargetSchema).optional(),
});

type PackageManifest = z.infer<typeof PackageManifestSchema>;

const TsconfigPresetSchema = z.object({
  compilerOptions: z.record(z.string(), z.unknown()),
});

const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;

const normalizeRealPath = (targetPath: string): string => {
  const absolute = resolve(targetPath);
  const resolved = existsSync(absolute) ? realpathSync(absolute) : absolute;
  return resolved.split(sep).join('/');
};

const normalizeRootPrefix = (dirPath: string): string => {
  const normalized = normalizeRealPath(dirPath);
  return normalized.endsWith('/') ? normalized : `${normalized}/`;
};

const collectTypeTargets = (value: ExportTargetValue): readonly string[] => {
  if (value === null) {
    return [];
  }
  if (typeof value === 'string') {
    return DECLARATION_FILE_PATTERN.test(value) ? [value] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectTypeTargets(item));
  }
  return Object.entries(value).flatMap(([key, nested]) => {
    if (key === 'types' && typeof nested === 'string') {
      return [nested];
    }
    return collectTypeTargets(nested);
  });
};

const collectPackageDeclarationEntries = ({
  pkgDir,
  manifest,
}: {
  readonly pkgDir: string;
  readonly manifest: PackageManifest;
}): readonly string[] => {
  const rawTargets = [
    ...(manifest.types === undefined ? [] : [manifest.types]),
    ...Object.values(manifest.exports ?? {}).flatMap((entry) => collectTypeTargets(entry)),
  ];
  return [...new Set(rawTargets.map((target) => resolve(pkgDir, target)))].sort((a, b) =>
    a.localeCompare(b),
  );
};

const readCompilerOptions = (): ts.CompilerOptions => {
  const parsedPreset = TsconfigPresetSchema.safeParse(
    JSON.parse(readFileSync(tsconfigPresetPath, 'utf8')),
  );
  if (!parsedPreset.success) {
    throw new Error(
      `Invalid tsconfig preset at ${tsconfigPresetPath}: ${parsedPreset.error.message}`,
    );
  }
  const converted = ts.convertCompilerOptionsFromJson(parsedPreset.data.compilerOptions, repoRoot);
  if (converted.errors.length > 0) {
    const messages = converted.errors.map((d) =>
      ts.flattenDiagnosticMessageText(d.messageText, ' '),
    );
    throw new Error(`Failed to parse tsconfig preset compilerOptions: ${messages.join('; ')}`);
  }
  return {
    ...converted.options,
    skipLibCheck: false,
    noEmit: true,
    jsx: ts.JsxEmit.ReactJSX,
  };
};

const collectDeclarationDiagnostics = ({
  entryFiles,
  ownedRoots,
  baseDir,
  compilerOptions,
}: {
  readonly entryFiles: readonly string[];
  readonly ownedRoots: readonly string[];
  readonly baseDir: string;
  readonly compilerOptions: ts.CompilerOptions;
}): readonly string[] => {
  const missingEntries = entryFiles
    .filter((entryFile) => !existsSync(entryFile))
    .map(
      (entryFile) =>
        `${relative(baseDir, entryFile)}: 宣言ファイルが存在しません (pnpm build を先に実行してください)`,
    );
  if (missingEntries.length > 0) {
    return missingEntries.sort((a, b) => a.localeCompare(b));
  }

  const normalizedRoots = ownedRoots.map(normalizeRootPrefix);
  const normalizedBaseDir = normalizeRealPath(baseDir);
  const program = ts.createProgram([...entryFiles], compilerOptions);
  const diagnostics = ts.getPreEmitDiagnostics(program);

  return diagnostics
    .flatMap((diagnostic) => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
      if (diagnostic.file === undefined) {
        return [`<global> TS${String(diagnostic.code)}: ${message}`];
      }
      const normalizedFileName = normalizeRealPath(diagnostic.file.fileName);
      const isOwned = normalizedRoots.some((rootPrefix) =>
        normalizedFileName.startsWith(rootPrefix),
      );
      if (!isOwned) {
        return [];
      }
      const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      const displayPath = relative(normalizedBaseDir, normalizedFileName);
      return [
        `${displayPath}:${String(position.line + 1)}:${String(position.character + 1)} TS${String(diagnostic.code)}: ${message}`,
      ];
    })
    .sort((a, b) => a.localeCompare(b));
};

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

describe('dist 型定義検査ロジックの検出確認', () => {
  const compilerOptions = readCompilerOptions();

  const createFixtureDir = (files: Readonly<Record<string, string>>): string => {
    const root = mkdtempSync(join(tmpdir(), 'keel-dist-dts-'));
    onTestFinished(() => {
      rmSync(root, { recursive: true, force: true });
    });
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = join(root, relativePath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, 'utf8');
    }
    return root;
  };

  it(
    '未定義の型名を含む .d.ts を TS2304 として検出する',
    () => {
      const root = createFixtureDir({
        'dist/table.d.ts': 'export declare const makeTable: () => TTableName;\n',
      });

      const diagnostics = collectDeclarationDiagnostics({
        entryFiles: [join(root, 'dist/table.d.ts')],
        ownedRoots: [join(root, 'dist')],
        baseDir: root,
        compilerOptions,
      });

      expect(diagnostics).toEqual(["dist/table.d.ts:1:39 TS2304: Cannot find name 'TTableName'."]);
    },
    DTS_FIXTURE_TIMEOUT_MS,
  );

  it(
    '存在しない相対 import を含む .d.ts を TS2307 として検出する',
    () => {
      const root = createFixtureDir({
        'dist/index.d.ts':
          "import type { Missing } from './missing.ts';\nexport declare const value: Missing;\n",
      });

      const diagnostics = collectDeclarationDiagnostics({
        entryFiles: [join(root, 'dist/index.d.ts')],
        ownedRoots: [join(root, 'dist')],
        baseDir: root,
        compilerOptions,
      });

      expect(diagnostics).toEqual([
        "dist/index.d.ts:1:30 TS2307: Cannot find module './missing.ts' or its corresponding type declarations.",
      ]);
    },
    DTS_FIXTURE_TIMEOUT_MS,
  );

  it(
    'node_modules 配下の型定義エラーは除外し、自パッケージの dist/ が健全なら 0 件を返す',
    () => {
      const root = createFixtureDir({
        'node_modules/broken-peer/package.json': JSON.stringify({
          name: 'broken-peer',
          types: './index.d.ts',
        }),
        'node_modules/broken-peer/index.d.ts':
          'export interface PeerResult { readonly broken: UndefinedExternalType; }\nexport interface OkValue { readonly id: string; }\n',
        'dist/index.d.ts':
          "import type { OkValue } from 'broken-peer';\nexport declare const getValue: () => OkValue;\n",
      });

      const diagnostics = collectDeclarationDiagnostics({
        entryFiles: [join(root, 'dist/index.d.ts')],
        ownedRoots: [join(root, 'dist')],
        baseDir: root,
        compilerOptions,
      });

      expect(diagnostics).toEqual([]);
    },
    DTS_FIXTURE_TIMEOUT_MS,
  );

  it('入口の .d.ts ファイルが存在しない場合は黙って通さず失敗を返す', () => {
    const root = createFixtureDir({});

    const diagnostics = collectDeclarationDiagnostics({
      entryFiles: [join(root, 'dist/index.d.ts')],
      ownedRoots: [join(root, 'dist')],
      baseDir: root,
      compilerOptions,
    });

    expect(diagnostics).toEqual([
      'dist/index.d.ts: 宣言ファイルが存在しません (pnpm build を先に実行してください)',
    ]);
  });
});

describe('全ワークスペースパッケージの公開型定義 (.d.ts / .d.mts) 検査', () => {
  it(
    '各パッケージの exports が指す型定義を skipLibCheck: false で検査して自パッケージの診断が 0 件である',
    () => {
      const workspacePackages = listWorkspacePackages();
      expect(workspacePackages.map((pkg) => pkg.manifest.name)).toEqual([
        ...EXPECTED_WORKSPACE_PACKAGES,
      ]);

      const entryFiles = workspacePackages.flatMap((pkg) =>
        collectPackageDeclarationEntries({
          pkgDir: pkg.dir,
          manifest: pkg.manifest,
        }),
      );

      expect(entryFiles.map((file) => relative(repoRoot, file))).toEqual(
        expect.arrayContaining([
          'packages/cli/dist/index.d.ts',
          'packages/config/presets/eslint.config.d.mts',
          'packages/e2e/dist/index.d.ts',
          'packages/eslint-plugin/dist/index.d.ts',
          'packages/runtime/dist/index.d.ts',
          'packages/runtime/dist/table.d.ts',
          'packages/runtime/dist/testing.d.ts',
          'packages/ui/dist/index.d.ts',
        ]),
      );

      const ownedRoots = workspacePackages.flatMap((pkg) => {
        const distDir = join(pkg.dir, 'dist');
        const presetsDir = join(pkg.dir, 'presets');
        return [
          ...(existsSync(distDir) ? [distDir] : []),
          ...(existsSync(presetsDir) ? [presetsDir] : []),
        ];
      });

      const diagnostics = collectDeclarationDiagnostics({
        entryFiles,
        ownedRoots,
        baseDir: repoRoot,
        compilerOptions: readCompilerOptions(),
      });

      expect(diagnostics).toEqual([]);
    },
    DTS_TEST_TIMEOUT_MS,
  );
});
