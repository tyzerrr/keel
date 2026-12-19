import { existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { newInvalidArgumentError, validate, type InvalidArgumentError } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import type { z } from 'zod';
import {
  Node,
  SyntaxKind,
  type CallExpression,
  type ExportDeclaration,
  type ImportDeclaration,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  type Project,
  type SourceFile,
} from 'ts-morph';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
} from './featuremap-ast.js';
import {
  ExtractedRouteEntrySchema,
  FeatureUiElementSchema,
  type ExtractedRouteEntry,
  type FeatureUiElement,
} from './featuremap.type.js';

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
  validate(schema, value).mapErr((error) => newFileError(relFilePath, error.message));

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

const extractAllowedRoles = (
  node: Node | undefined,
  relFilePath: string,
): Result<readonly string[], InvalidArgumentError> => {
  const roles = extractStringArray(node);
  return roles !== null && roles.length > 0
    ? ok(roles)
    : err(
        newFileError(
          relFilePath,
          'staticData.allowedRoles は空でない文字列リテラル配列で指定してください',
        ),
      );
};

const lazySiblingsOf = (sourceFile: SourceFile): readonly SourceFile[] => {
  const base = resolve(sourceFile.getFilePath()).replace(/\.tsx?$/, '');
  return [`${base}.lazy.tsx`, `${base}.lazy.ts`].flatMap((candidate) => {
    const sibling = sourceFile.getProject().getSourceFile(candidate);
    return sibling ? [sibling] : [];
  });
};

const extractRouteEntryFromCall = (
  call: CallExpression,
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): Result<ExtractedRouteEntry, InvalidArgumentError> => {
  const relFilePath = newRelativePath(cwd, sourceFile.getFilePath());
  const inner = call.getExpression();
  const routePath = Node.isCallExpression(inner)
    ? extractStaticString(inner.getArguments()[0])
    : null;
  if (routePath === null) {
    return err(
      newFileError(relFilePath, 'createFileRoute のパスは文字列リテラルで指定してください'),
    );
  }

  const configObj = call.getArguments()[0];
  const staticDataInit =
    configObj && Node.isObjectLiteralExpression(configObj)
      ? getObjectPropertyInitializer(configObj, 'staticData')
      : undefined;
  if (!staticDataInit || !Node.isObjectLiteralExpression(staticDataInit)) {
    return err(
      newFileError(
        relFilePath,
        'createFileRoute の staticData はオブジェクトリテラルで指定してください',
      ),
    );
  }

  const featureId = extractStaticString(getObjectPropertyInitializer(staticDataInit, 'featureId'));
  const title = extractStaticString(getObjectPropertyInitializer(staticDataInit, 'title'));
  const seedScenario = extractStaticString(
    getObjectPropertyInitializer(staticDataInit, 'seedScenario'),
  );
  if (featureId === null || title === null || seedScenario === null) {
    return err(
      newFileError(
        relFilePath,
        'staticData の featureId / title / seedScenario は文字列リテラルで指定してください',
      ),
    );
  }

  const uiRoots = [sourceFile, ...lazySiblingsOf(sourceFile)];
  return extractAllowedRoles(
    getObjectPropertyInitializer(staticDataInit, 'allowedRoles'),
    relFilePath,
  ).andThen((allowedRoles) =>
    collectReachableUiElements(uiRoots, webSrcRoot, cwd).andThen((ui) =>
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
    ),
  );
};

const extractRouteEntriesFromFile = (
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): Result<readonly ExtractedRouteEntry[], InvalidArgumentError> => {
  const calls = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => isCreateFileRouteCall(call));
  if (calls.length === 0) {
    return err(
      newFileError(
        newRelativePath(cwd, sourceFile.getFilePath()),
        'createFileRoute(...)({ staticData }) によるルート定義が見つかりません',
      ),
    );
  }
  return Result.combine(
    calls.map((call) => extractRouteEntryFromCall(call, sourceFile, cwd, webSrcRoot)),
  );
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

export const extractRouteEntries = (
  project: Project,
  cwd: string,
): Result<readonly ExtractedRouteEntry[], InvalidArgumentError> => {
  const webSrcRoot = resolve(cwd, 'apps', 'web', 'src');
  if (!existsSync(webSrcRoot)) {
    return ok([]);
  }

  project.addSourceFilesAtPaths(join(webSrcRoot, '**', '*.{ts,tsx}'));
  const routesRoot = join(webSrcRoot, 'routes');
  const routeFiles = project
    .getSourceFiles()
    .filter((sf) => isRouteFile(resolve(sf.getFilePath()), routesRoot) && !isPairedLazyRoute(sf))
    .toSorted((a, b) => compareStrings(a.getFilePath(), b.getFilePath()));

  return Result.combine(
    routeFiles.map((sf) => extractRouteEntriesFromFile(sf, cwd, webSrcRoot)),
  ).map((perFile) => perFile.flat().toSorted((a, b) => compareStrings(a.id, b.id)));
};
