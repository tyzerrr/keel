import { existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  type InvalidArgumentError,
  newInvalidArgumentError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  type CallExpression,
  type ExportDeclaration,
  type ImportDeclaration,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  type Project,
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';
import type { z } from 'zod';
import {
  type ExtractedRouteEntry,
  ExtractedRouteEntrySchema,
  type FeatureUiElement,
  FeatureUiElementSchema,
  type FeatureUnmappedRouteDiagnostic,
  FeatureUnmappedRouteDiagnosticSchema,
  type RouteCallOutcome,
  type RouteExtraction,
} from './featuremap.type.ts';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
} from './featuremap-ast.ts';

const MAX_INLINE_LABEL_LENGTH = 60;

const NON_ROUTE_FILE_PATTERN = /\.(?:test|spec|type)\.tsx?$|\.d\.ts$/;

const ROOT_ROUTE_FILE_PATTERN = /^__root\.tsx?$/;

const LAZY_ROUTE_FILE_PATTERN = /\.lazy\.tsx?$/;

const MODULE_EXTENSION_PATTERN = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isInsideRoot = (filePath: string, rootDir: string): boolean =>
  filePath === rootDir || filePath.startsWith(`${rootDir}${sep}`);

const newRelativePath = (cwd: string, filePath: string): string =>
  relative(cwd, filePath).replaceAll('\\', '/');

const newFileError = (relFilePath: string, message: string): InvalidArgumentError =>
  newInvalidArgumentError(`${relFilePath}: ${message}`);

const validateInFile = <T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  value: unknown,
  relFilePath: string,
): Result<T, InvalidArgumentError> =>
  validateZodSchema(schema, value).mapErr((error) => newFileError(relFilePath, error.message));

const inspectJsxTag = (
  tag: JsxOpeningElement | JsxSelfClosingElement,
  parentText: string | undefined,
  relFilePath: string,
): Result<readonly FeatureUiElement[], InvalidArgumentError> => {
  const kind = tag.getTagNameNode().getText();
  const attributes = tag.getAttributes().filter((attr) => Node.isJsxAttribute(attr));

  const testIdAttr = attributes.find((attr) => {
    const attrName = attr.getNameNode().getText();
    return attrName === 'testId' || attrName === 'data-testid';
  });
  if (!testIdAttr) {
    return ok([]);
  }
  const testId = extractStaticString(testIdAttr.getInitializer());
  if (testId === null || testId.trim().length === 0) {
    return err(
      newFileError(
        relFilePath,
        `<${kind}> の testId は空でない静的文字列リテラルで指定してください`,
      ),
    );
  }

  const labelAttr = attributes.find((attr) => attr.getNameNode().getText() === 'label');
  const attrLabel = labelAttr ? extractStaticString(labelAttr.getInitializer()) : null;
  const fallbackLabel =
    parentText && parentText.length <= MAX_INLINE_LABEL_LENGTH ? parentText : undefined;
  const resolvedLabel = attrLabel || fallbackLabel;

  return validateInFile(
    FeatureUiElementSchema,
    {
      testId,
      kind,
      ...(resolvedLabel ? { label: resolvedLabel } : {}),
    },
    relFilePath,
  ).map((element) => [element]);
};

const extractUiElementsFromFile = (
  sourceFile: SourceFile,
  cwd: string,
): Result<readonly FeatureUiElement[], InvalidArgumentError> => {
  const relFilePath = newRelativePath(cwd, sourceFile.getFilePath());
  const selfClosingElements = sourceFile
    .getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement)
    .map((el) => inspectJsxTag(el, undefined, relFilePath));

  const jsxElements = sourceFile.getDescendantsOfKind(SyntaxKind.JsxElement).map((el) => {
    const rawText = el
      .getJsxChildren()
      .filter((child) => Node.isJsxText(child))
      .map((child) => child.getText().trim())
      .filter((text) => text.length > 0)
      .join(' ');
    return inspectJsxTag(el.getOpeningElement(), rawText || undefined, relFilePath);
  });

  return Result.combine([...selfClosingElements, ...jsxElements]).map((perTag) => perTag.flat());
};

const resolveLocalModule = (
  sourceFile: SourceFile,
  decl: ImportDeclaration | ExportDeclaration,
  webSrcRoot: string,
): SourceFile | undefined => {
  if (decl.isTypeOnly()) {
    return undefined;
  }
  const modSpec = decl.getModuleSpecifierValue();
  if (!modSpec || (!modSpec.startsWith('.') && !modSpec.startsWith('@/'))) {
    return undefined;
  }

  const direct = decl.getModuleSpecifierSourceFile();
  if (direct) {
    const targetPath = resolve(direct.getFilePath());
    return isInsideRoot(targetPath, webSrcRoot) ? direct : undefined;
  }

  const strippedSpec = modSpec.replace(MODULE_EXTENSION_PATTERN, '');
  const currentFilePath = resolve(sourceFile.getFilePath());
  const base = strippedSpec.startsWith('@/')
    ? join(webSrcRoot, strippedSpec.slice(2))
    : resolve(dirname(currentFilePath), strippedSpec);

  const candidates = [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')];
  return candidates
    .flatMap((candidate) => {
      const candidateFile = sourceFile.getProject().getSourceFile(candidate);
      return candidateFile ? [candidateFile] : [];
    })
    .find((candidateFile) => isInsideRoot(resolve(candidateFile.getFilePath()), webSrcRoot));
};

const collectReachableFiles = (
  sourceFile: SourceFile,
  webSrcRoot: string,
  visited: ReadonlySet<string>,
): ReadonlyMap<string, SourceFile> => {
  const filePath = resolve(sourceFile.getFilePath());
  if (visited.has(filePath)) {
    return new Map();
  }
  const nextVisited = new Set([...visited, filePath]);
  const initial = new Map<string, SourceFile>([[filePath, sourceFile]]);
  const declarations: readonly (ImportDeclaration | ExportDeclaration)[] = [
    ...sourceFile.getImportDeclarations(),
    ...sourceFile.getExportDeclarations(),
  ];

  return declarations.reduce<ReadonlyMap<string, SourceFile>>((acc, decl) => {
    const target = resolveLocalModule(sourceFile, decl, webSrcRoot);
    if (!target) {
      return acc;
    }
    const targetPath = resolve(target.getFilePath());
    if (acc.has(targetPath) || nextVisited.has(targetPath)) {
      return acc;
    }
    const nested = collectReachableFiles(
      target,
      webSrcRoot,
      new Set([...nextVisited, ...acc.keys()]),
    );
    return new Map([...acc, ...nested]);
  }, initial);
};

export const collectReachableUiElements = (
  roots: readonly SourceFile[],
  webSrcRoot: string,
  cwd: string,
): Result<readonly FeatureUiElement[], InvalidArgumentError> => {
  const reachable = new Map(
    roots.flatMap((root) => [...collectReachableFiles(root, webSrcRoot, new Set()).entries()]),
  );
  const files = [...reachable.entries()]
    .toSorted(([pathA], [pathB]) => compareStrings(pathA, pathB))
    .map(([, file]) => file);

  return Result.combine(files.map((file) => extractUiElementsFromFile(file, cwd))).map(
    (perFile) => {
      const byTestId = perFile
        .flat()
        .reduce<ReadonlyMap<string, FeatureUiElement>>(
          (acc, element) => new Map([...acc, [element.testId, element]]),
          new Map(),
        );
      return [...byTestId.values()].toSorted((a, b) => compareStrings(a.testId, b.testId));
    },
  );
};

const isCreateFileRouteCall = (call: CallExpression): boolean => {
  const inner = call.getExpression();
  return Node.isCallExpression(inner) && inner.getExpression().getText() === 'createFileRoute';
};

const lazySiblingsOf = (sourceFile: SourceFile): readonly SourceFile[] => {
  const base = resolve(sourceFile.getFilePath()).replace(/\.tsx?$/, '');
  return [`${base}.lazy.tsx`, `${base}.lazy.ts`].flatMap((candidate) => {
    const sibling = sourceFile.getProject().getSourceFile(candidate);
    return sibling ? [sibling] : [];
  });
};

const newUnmappedOutcome = (
  relFilePath: string,
  reason: string,
): Result<RouteCallOutcome, InvalidArgumentError> =>
  validateInFile(
    FeatureUnmappedRouteDiagnosticSchema,
    { sourceFile: relFilePath, reason },
    relFilePath,
  ).map((diagnostic): RouteCallOutcome => ({ kind: 'unmapped', diagnostic }));

const ALLOWED_ROLES_REASON =
  'staticData.allowedRoles は空でない文字列リテラル配列で指定してください';

const extractRouteOutcomeFromCall = (
  call: CallExpression,
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): Result<RouteCallOutcome, InvalidArgumentError> => {
  const relFilePath = newRelativePath(cwd, sourceFile.getFilePath());
  const inner = call.getExpression();
  const routePath = Node.isCallExpression(inner)
    ? extractStaticString(inner.getArguments()[0])
    : null;
  if (routePath === null) {
    return newUnmappedOutcome(
      relFilePath,
      'createFileRoute のパスは文字列リテラルで指定してください',
    );
  }

  const configObj = call.getArguments()[0];
  const staticDataInit =
    configObj && Node.isObjectLiteralExpression(configObj)
      ? getObjectPropertyInitializer(configObj, 'staticData')
      : undefined;
  if (!staticDataInit || !Node.isObjectLiteralExpression(staticDataInit)) {
    return newUnmappedOutcome(
      relFilePath,
      'createFileRoute の staticData はオブジェクトリテラルで指定してください',
    );
  }

  const featureId = extractStaticString(getObjectPropertyInitializer(staticDataInit, 'featureId'));
  const title = extractStaticString(getObjectPropertyInitializer(staticDataInit, 'title'));
  const seedScenario = extractStaticString(
    getObjectPropertyInitializer(staticDataInit, 'seedScenario'),
  );
  if (featureId === null || title === null || seedScenario === null) {
    return newUnmappedOutcome(
      relFilePath,
      'staticData の featureId / title / seedScenario は文字列リテラルで指定してください',
    );
  }

  const allowedRoles = extractStringArray(
    getObjectPropertyInitializer(staticDataInit, 'allowedRoles'),
  );
  if (allowedRoles === null) {
    return newUnmappedOutcome(relFilePath, ALLOWED_ROLES_REASON);
  }
  if (allowedRoles.length === 0) {
    return err(newFileError(relFilePath, ALLOWED_ROLES_REASON));
  }

  const uiRoots = [sourceFile, ...lazySiblingsOf(sourceFile)];
  return collectReachableUiElements(uiRoots, webSrcRoot, cwd)
    .andThen((ui) =>
      validateInFile(
        ExtractedRouteEntrySchema,
        {
          id: featureId,
          title,
          route: routePath,
          allowedRoles,
          seedScenario,
          sourceFile: relFilePath,
          ui,
        },
        relFilePath,
      ),
    )
    .map((entry): RouteCallOutcome => ({ kind: 'mapped', entry }));
};

const MISSING_ROUTE_REASON =
  'createFileRoute(...)({ staticData }) によるルート定義が見つかりません';

const extractRouteOutcomesFromFile = (
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): readonly Result<RouteCallOutcome, InvalidArgumentError>[] => {
  const relFilePath = newRelativePath(cwd, sourceFile.getFilePath());
  const calls = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => isCreateFileRouteCall(call));
  if (calls.length > 0) {
    return calls.map((call) => extractRouteOutcomeFromCall(call, sourceFile, cwd, webSrcRoot));
  }
  return LAZY_ROUTE_FILE_PATTERN.test(sourceFile.getFilePath())
    ? [err(newFileError(relFilePath, MISSING_ROUTE_REASON))]
    : [newUnmappedOutcome(relFilePath, MISSING_ROUTE_REASON)];
};

const isRouteFile = (filePath: string, routesRoot: string): boolean =>
  isInsideRoot(filePath, routesRoot) &&
  !relative(routesRoot, filePath)
    .split(sep)
    .some((segment) => segment.startsWith('-')) &&
  !ROOT_ROUTE_FILE_PATTERN.test(basename(filePath)) &&
  !NON_ROUTE_FILE_PATTERN.test(filePath);

const isPairedLazyRoute = (sourceFile: SourceFile): boolean => {
  const filePath = resolve(sourceFile.getFilePath());
  if (!LAZY_ROUTE_FILE_PATTERN.test(filePath)) {
    return false;
  }
  const base = filePath.replace(LAZY_ROUTE_FILE_PATTERN, '');
  return [`${base}.tsx`, `${base}.ts`].some(
    (candidate) => sourceFile.getProject().getSourceFile(candidate) !== undefined,
  );
};

const collectRouteOutcomes = (
  project: Project,
  cwd: string,
): readonly Result<RouteCallOutcome, InvalidArgumentError>[] => {
  const webSrcRoot = resolve(cwd, 'apps', 'web', 'src');
  if (!existsSync(webSrcRoot)) {
    return [];
  }

  project.addSourceFilesAtPaths(join(webSrcRoot, '**', '*.{ts,tsx}'));
  const routesRoot = join(webSrcRoot, 'routes');
  return project
    .getSourceFiles()
    .filter((sf) => isRouteFile(resolve(sf.getFilePath()), routesRoot) && !isPairedLazyRoute(sf))
    .toSorted((a, b) => compareStrings(a.getFilePath(), b.getFilePath()))
    .flatMap((sf) => extractRouteOutcomesFromFile(sf, cwd, webSrcRoot));
};

const compareRouteEntries = (a: ExtractedRouteEntry, b: ExtractedRouteEntry): number =>
  compareStrings(a.id, b.id);

const compareUnmapped = (
  a: FeatureUnmappedRouteDiagnostic,
  b: FeatureUnmappedRouteDiagnostic,
): number => compareStrings(a.sourceFile, b.sourceFile) || compareStrings(a.reason, b.reason);

const requireMapped = (
  outcome: RouteCallOutcome,
): Result<ExtractedRouteEntry, InvalidArgumentError> =>
  outcome.kind === 'mapped'
    ? ok(outcome.entry)
    : err(newFileError(outcome.diagnostic.sourceFile, outcome.diagnostic.reason));

export const extractRouteEntries = (
  project: Project,
  cwd: string,
): Result<readonly ExtractedRouteEntry[], InvalidArgumentError> =>
  Result.combine(
    collectRouteOutcomes(project, cwd).map((outcome) => outcome.andThen(requireMapped)),
  ).map((entries) => entries.toSorted(compareRouteEntries));

export const extractRoutesWithDiagnostics = (
  project: Project,
  cwd: string,
): Result<RouteExtraction, InvalidArgumentError> =>
  Result.combine(collectRouteOutcomes(project, cwd)).map((outcomes) => ({
    routeEntries: outcomes
      .flatMap((outcome) => (outcome.kind === 'mapped' ? [outcome.entry] : []))
      .toSorted(compareRouteEntries),
    unmapped: outcomes
      .flatMap((outcome) => (outcome.kind === 'unmapped' ? [outcome.diagnostic] : []))
      .toSorted(compareUnmapped),
  }));
