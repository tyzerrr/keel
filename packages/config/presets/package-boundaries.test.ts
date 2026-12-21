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
  z.object({
    types: z.string().optional(),
    import: z.string().optional(),
    default: z.string().optional(),
  }),
]);

const PackageManifestSchema = z.object({
  name: z.string(),
  engines: z
    .object({
      node: z.string().optional(),
    })
    .optional(),
  exports: z.record(z.string(), ExportEntrySchema).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.object({ optional: z.boolean().optional() }))
    .optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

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
});
