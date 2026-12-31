import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rules as registeredKeelRules } from '@keel/eslint-plugin';
import ts from 'typescript';
import { z } from 'zod';
import type {
  DocumentKeelReference,
  DocumentText,
  TargetDocCollection,
  TemplateReplacementResolution,
  TemplateReplacementSource,
  WorkspaceModuleExportEntry,
  WorkspaceModuleExportsCollection,
  WorkspacePackageInfo,
  WorkspacePackagesCollection,
  WorkspacePublicMembersCollection,
} from './docs-ratchet-shared.type.ts';

export const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export const TARGET_DOC_GLOB_PATTERNS: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'README.ja.md',
  'docs/blueprint.md',
  '.claude/skills/**/*.md',
];

export const ANTIPATTERNS_DOC_PATH = '.claude/skills/keel-review/antipatterns.md';

export const DEFAULT_PUBLIC_MEMBER_SOURCE_DIRS: readonly string[] = [
  'packages/runtime/src',
  'packages/ui/src',
  'packages/e2e/src',
];

const KEEL_TOKEN_PATTERN = /@keel\/(?:<[^>\s`]+>|[a-zA-Z0-9_/*-]+(?:\.[a-zA-Z0-9_/*-]+)*)/g;

const PackageJsonSchema = z.object({
  name: z.string().min(1),
  exports: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
});

const ExportTargetSchema = z.union([
  z.string(),
  z
    .object({
      types: z.string().optional(),
      import: z.string().optional(),
      default: z.string().optional(),
    })
    .strict(),
]);

const SOURCE_EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs'];
const RUNTIME_SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]sx?)$/;
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;
const NON_PRODUCTION_SOURCE_FILE_PATTERN =
  /(?:^|\/)(?:__tests__\/|.*\.(?:test|spec)\.[cm]?[jt]sx?$|.*\.d\.[cm]?ts$)/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const resolveExportTargetString = (
  target: z.infer<typeof ExportTargetSchema>,
): string | undefined =>
  typeof target === 'string' ? target : (target.import ?? target.default ?? target.types);

const resolveRelativeSourceFile = ({
  fromFile,
  specifier,
}: {
  readonly fromFile: string;
  readonly specifier: string;
}): string | null => {
  if (!specifier.startsWith('.')) {
    return null;
  }
  const basePath = resolve(dirname(fromFile), specifier);
  if (existsSync(basePath)) {
    return basePath;
  }
  const withExtension = SOURCE_EXTENSIONS.map((ext) => `${basePath}${ext}`).find((candidate) =>
    existsSync(candidate),
  );
  return withExtension ?? null;
};

const resolveExportSourceFile = ({
  packageDir,
  targetPath,
}: {
  readonly packageDir: string;
  readonly targetPath: string;
}):
  | { readonly ok: true; readonly sourceFile: string | null }
  | { readonly ok: false; readonly error: string } => {
  if (targetPath.startsWith('./dist/')) {
    const stem = targetPath.slice('./dist/'.length).replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '');
    const resolved = SOURCE_EXTENSIONS.map((ext) =>
      resolve(packageDir, 'src', `${stem}${ext}`),
    ).find((candidate) => existsSync(candidate));
    return resolved === undefined
      ? {
          ok: false,
          error: `${packageDir} の exports 先 ${targetPath} に対応する src ファイルが見つかりません`,
        }
      : { ok: true, sourceFile: resolved };
  }
  const direct = resolve(packageDir, targetPath);
  if (
    existsSync(direct) &&
    RUNTIME_SOURCE_FILE_PATTERN.test(direct) &&
    !DECLARATION_FILE_PATTERN.test(direct)
  ) {
    return { ok: true, sourceFile: direct };
  }
  return { ok: true, sourceFile: null };
};

const hasExportModifier = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);

const collectBindingNames = (name: ts.BindingName): readonly string[] => {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }
  if (ts.isObjectBindingPattern(name)) {
    return name.elements.flatMap((element) => collectBindingNames(element.name));
  }
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : collectBindingNames(element.name),
  );
};

const collectExportedNamesFromSource = ({
  filePath,
  visited,
}: {
  readonly filePath: string;
  readonly visited: ReadonlySet<string>;
}): readonly string[] => {
  if (visited.has(filePath) || !existsSync(filePath)) {
    return [];
  }
  const nextVisited = new Set([...visited, filePath]);
  const sourceFile = ts.createSourceFile(
    filePath,
    readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );

  const names = sourceFile.statements.flatMap((statement): readonly string[] => {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
        return statement.exportClause.elements.map((element) => element.name.text);
      }
      if (statement.exportClause !== undefined && ts.isNamespaceExport(statement.exportClause)) {
        return [statement.exportClause.name.text];
      }
      if (
        statement.exportClause === undefined &&
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const subFile = resolveRelativeSourceFile({
          fromFile: filePath,
          specifier: statement.moduleSpecifier.text,
        });
        return subFile === null
          ? []
          : collectExportedNamesFromSource({ filePath: subFile, visited: nextVisited });
      }
      return [];
    }
    if (!hasExportModifier(statement)) {
      return [];
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap((declaration) =>
        collectBindingNames(declaration.name),
      );
    }
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      return [statement.name.text];
    }
    return [];
  });

  return sortStrings([...new Set(names)]);
};

export const loadWorkspaceModuleExports = ({
  rootDir = REPOSITORY_ROOT,
}: {
  readonly rootDir?: string;
} = {}): WorkspaceModuleExportsCollection => {
  const manifestPaths = sortStrings(
    globSync('packages/*/package.json', { cwd: rootDir }).map((entry) =>
      entry.replaceAll('\\', '/'),
    ),
  );
  if (manifestPaths.length === 0) {
    return {
      modules: [],
      errors: ['packages/*/package.json が 1 件も見つかりませんでした'],
    };
  }

  const results = manifestPaths.flatMap((manifestPath) => {
    const absManifestPath = resolve(rootDir, manifestPath);
    const packageDir = dirname(absManifestPath);
    const parsed = PackageJsonSchema.safeParse(JSON.parse(readFileSync(absManifestPath, 'utf8')));
    if (!parsed.success) {
      return [
        { ok: false as const, error: `${manifestPath} の形式が不正です: ${parsed.error.message}` },
      ];
    }
    const exportsField = parsed.data.exports;
    if (exportsField === undefined) {
      return [];
    }
    const rawExportEntries: readonly (readonly [string, unknown])[] =
      typeof exportsField === 'string'
        ? [['.', exportsField]]
        : sortStrings(Object.keys(exportsField)).map((key) => [key, exportsField[key]] as const);

    return rawExportEntries.map(([subpathKey, rawTarget]) => {
      const targetParsed = ExportTargetSchema.safeParse(rawTarget);
      if (!targetParsed.success) {
        return {
          ok: false as const,
          error: `${manifestPath}（${parsed.data.name}）の exports['${subpathKey}'] は読み取れない形式です: ${targetParsed.error.message}`,
        };
      }
      const specifier =
        subpathKey === '.' ? parsed.data.name : `${parsed.data.name}/${subpathKey.slice(2)}`;
      const targetPath = resolveExportTargetString(targetParsed.data);
      if (targetPath === undefined) {
        return {
          ok: false as const,
          error: `${manifestPath}（${parsed.data.name}）の exports['${subpathKey}'] に参照先パスがありません`,
        };
      }
      const sourceResult = resolveExportSourceFile({ packageDir, targetPath });
      if (!sourceResult.ok) {
        return { ok: false as const, error: sourceResult.error };
      }
      const entry: WorkspaceModuleExportEntry = {
        specifier,
        sourceFile:
          sourceResult.sourceFile === null
            ? null
            : sourceResult.sourceFile.slice(rootDir.length + 1).replaceAll('\\', '/'),
        exportedNames:
          sourceResult.sourceFile === null
            ? []
            : collectExportedNamesFromSource({
                filePath: sourceResult.sourceFile,
                visited: new Set(),
              }),
      };
      return { ok: true as const, entry };
    });
  });

  return {
    modules: results.flatMap((result) => (result.ok ? [result.entry] : [])),
    errors: results.flatMap((result) => (result.ok ? [] : [result.error])),
  };
};

const collectTypeDeclarationMembers = (node: ts.Node, members: Set<string>): void => {
  if (ts.isPropertySignature(node) || ts.isMethodSignature(node)) {
    if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) {
      members.add(node.name.text);
    }
  }
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    members.add(node.literal.text);
  }
  ts.forEachChild(node, (child) => collectTypeDeclarationMembers(child, members));
};

export const loadWorkspacePublicMemberNames = ({
  rootDir = REPOSITORY_ROOT,
  sourceDirs = DEFAULT_PUBLIC_MEMBER_SOURCE_DIRS,
}: {
  readonly rootDir?: string;
  readonly sourceDirs?: readonly string[];
} = {}): WorkspacePublicMembersCollection => {
  const members = new Set<string>();
  const errors: string[] = [];

  for (const sourceDir of sourceDirs) {
    const matchedFiles = sortStrings(
      globSync(`${sourceDir}/**/*.{ts,tsx,mts,cts}`, { cwd: rootDir })
        .map((entry) => entry.replaceAll('\\', '/'))
        .filter((entry) => !NON_PRODUCTION_SOURCE_FILE_PATTERN.test(entry)),
    );

    if (matchedFiles.length === 0) {
      errors.push(`${sourceDir} に本番ソースファイルが 1 件も見つかりませんでした`);
      continue;
    }

    for (const relativePath of matchedFiles) {
      const absPath = resolve(rootDir, relativePath);
      const sourceFile = ts.createSourceFile(
        absPath,
        readFileSync(absPath, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      for (const statement of sourceFile.statements) {
        if (
          hasExportModifier(statement) &&
          (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement))
        ) {
          collectTypeDeclarationMembers(statement, members);
        }
      }
    }
  }

  return {
    members: sortStrings([...members]),
    errors,
  };
};

const resolveStringLiteralTypeNode = ({
  node,
  typeAliases,
  visited,
  filePath,
}: {
  readonly node: ts.TypeNode;
  readonly typeAliases: ReadonlyMap<string, ts.TypeNode>;
  readonly visited: ReadonlySet<string>;
  readonly filePath: string;
}): TemplateReplacementResolution => {
  if (ts.isParenthesizedTypeNode(node)) {
    return resolveStringLiteralTypeNode({
      node: node.type,
      typeAliases,
      visited,
      filePath,
    });
  }
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return { ok: true, names: [node.literal.text] };
  }
  if (ts.isUnionTypeNode(node)) {
    const childResults = node.types.map((member) =>
      resolveStringLiteralTypeNode({
        node: member,
        typeAliases,
        visited,
        filePath,
      }),
    );
    const failed = childResults.find((result) => !result.ok);
    if (failed !== undefined && !failed.ok) {
      return failed;
    }
    const names = childResults.flatMap((result) => (result.ok ? result.names : []));
    return { ok: true, names };
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const refName = node.typeName.text;
    if (visited.has(refName)) {
      return { ok: false, error: `${filePath} の型エイリアス ${refName} が循環参照しています` };
    }
    const target = typeAliases.get(refName);
    if (target === undefined) {
      return {
        ok: false,
        error: `${filePath} の型参照 ${refName} の宣言を同一ファイル内で解決できませんでした`,
      };
    }
    return resolveStringLiteralTypeNode({
      node: target,
      typeAliases,
      visited: new Set([...visited, refName]),
      filePath,
    });
  }
  return {
    ok: false,
    error: `${filePath} に文字列リテラル型以外（${ts.SyntaxKind[node.kind]}）が含まれています`,
  };
};

export const readTemplateReplacementCandidates = ({
  rootDir = REPOSITORY_ROOT,
  source,
}: {
  readonly rootDir?: string;
  readonly source: TemplateReplacementSource;
}): TemplateReplacementResolution => {
  const absPath = resolve(rootDir, source.filePath);
  if (!existsSync(absPath)) {
    return {
      ok: false,
      error: `テンプレート差し込みの参照先ファイル ${source.filePath} が見つかりません`,
    };
  }
  const sourceFile = ts.createSourceFile(
    absPath,
    readFileSync(absPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );

  if (source.kind === 'string-literal-type-alias') {
    const typeAliases = new Map<string, ts.TypeNode>();
    for (const statement of sourceFile.statements) {
      if (ts.isTypeAliasDeclaration(statement)) {
        typeAliases.set(statement.name.text, statement.type);
      }
    }
    const target = typeAliases.get(source.typeName);
    if (target === undefined) {
      return {
        ok: false,
        error: `${source.filePath} に型エイリアス ${source.typeName} が見つかりません`,
      };
    }
    const resolved = resolveStringLiteralTypeNode({
      node: target,
      typeAliases,
      visited: new Set([source.typeName]),
      filePath: source.filePath,
    });
    if (!resolved.ok) {
      return resolved;
    }
    const uniqueNames = sortStrings([...new Set(resolved.names)]);
    return uniqueNames.length > 0
      ? { ok: true, names: uniqueNames }
      : {
          ok: false,
          error: `${source.filePath} の型エイリアス ${source.typeName} から候補名を 1 件も取得できませんでした`,
        };
  }

  const declaration = sourceFile.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find((decl) => ts.isIdentifier(decl.name) && decl.name.text === source.constName);

  if (declaration?.initializer === undefined) {
    return {
      ok: false,
      error: `${source.filePath} に定数 ${source.constName} が見つかりません`,
    };
  }
  const initializer = declaration.initializer;
  if (!ts.isStringLiteral(initializer) && !ts.isNoSubstitutionTemplateLiteral(initializer)) {
    return {
      ok: false,
      error: `${source.filePath} の定数 ${source.constName} は静的文字列リテラルではありません`,
    };
  }
  const parts = initializer.text
    .split(source.separator)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0 || parts.some((part) => !IDENTIFIER_PATTERN.test(part))) {
    return {
      ok: false,
      error: `${source.filePath} の定数 ${source.constName} から有効な識別子一覧を読み取れませんでした`,
    };
  }
  return { ok: true, names: sortStrings([...new Set(parts)]) };
};

export const sortStrings = (values: readonly string[]): readonly string[] =>
  values.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));

export const loadRegisteredKeelRuleNames = (): readonly string[] =>
  sortStrings(Object.keys(registeredKeelRules));

export const collectTargetDocPaths = ({
  rootDir = REPOSITORY_ROOT,
  patterns = TARGET_DOC_GLOB_PATTERNS,
}: {
  readonly rootDir?: string;
  readonly patterns?: readonly string[];
} = {}): TargetDocCollection => {
  const results = patterns.map((pattern) => {
    const matched = sortStrings(
      globSync(pattern, { cwd: rootDir }).map((entry) => entry.replaceAll('\\', '/')),
    );
    return { pattern, matched };
  });

  const emptyPatterns = results
    .filter(({ matched }) => matched.length === 0)
    .map(({ pattern }) => pattern);
  const paths = sortStrings([...new Set(results.flatMap(({ matched }) => matched))]);

  return { paths, emptyPatterns };
};

export const readDocumentTexts = ({
  rootDir = REPOSITORY_ROOT,
  paths,
}: {
  readonly rootDir?: string;
  readonly paths: readonly string[];
}): readonly DocumentText[] =>
  paths.map((file) => ({
    file,
    content: readFileSync(resolve(rootDir, file), 'utf8'),
  }));

export const loadWorkspacePackages = ({
  rootDir = REPOSITORY_ROOT,
}: {
  readonly rootDir?: string;
} = {}): WorkspacePackagesCollection => {
  const manifestPaths = sortStrings(
    globSync('packages/*/package.json', { cwd: rootDir }).map((entry) =>
      entry.replaceAll('\\', '/'),
    ),
  );

  if (manifestPaths.length === 0) {
    return {
      packages: [],
      errors: ['packages/*/package.json が 1 件も見つかりませんでした'],
    };
  }

  const parsedEntries = manifestPaths.map((manifestPath) => {
    const rawText = readFileSync(resolve(rootDir, manifestPath), 'utf8');
    const parsed = PackageJsonSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success) {
      return {
        ok: false as const,
        error: `${manifestPath} の形式が不正です: ${parsed.error.message}`,
      };
    }
    const exportsField = parsed.data.exports;
    const exportsKeys =
      exportsField === undefined
        ? []
        : typeof exportsField === 'string'
          ? ['.']
          : sortStrings(Object.keys(exportsField));
    const info: WorkspacePackageInfo = {
      name: parsed.data.name,
      exportsKeys,
    };
    return { ok: true as const, info };
  });

  const errors = parsedEntries.flatMap((entry) => (entry.ok ? [] : [entry.error]));
  const packages = parsedEntries.flatMap((entry) => (entry.ok ? [entry.info] : []));
  return { packages, errors };
};

export const extractKeelReferencesFromDocument = ({
  file,
  content,
}: DocumentText): readonly DocumentKeelReference[] =>
  content
    .replaceAll('\r\n', '\n')
    .split('\n')
    .flatMap((lineText, index) =>
      [...lineText.matchAll(KEEL_TOKEN_PATTERN)].map((match) => {
        const token = match[0];
        return {
          file,
          line: index + 1,
          token,
          name: token.slice('@keel/'.length),
        };
      }),
    );
