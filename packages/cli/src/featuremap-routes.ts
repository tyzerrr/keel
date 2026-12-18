import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  Node,
  SyntaxKind,
  type CallExpression,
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

const isInsideRoot = (filePath: string, rootDir: string): boolean =>
  filePath === rootDir || filePath.startsWith(`${rootDir}${sep}`);

const inspectJsxTag = (
  tag: JsxOpeningElement | JsxSelfClosingElement,
  parentText: string | undefined,
): FeatureUiElement | null => {
  const kind = tag.getTagNameNode().getText();
  const attributes = tag.getAttributes().filter((attr) => Node.isJsxAttribute(attr));

  const testIdAttr = attributes.find((attr) => {
    const attrName = attr.getNameNode().getText();
    return attrName === 'testId' || attrName === 'data-testid';
  });
  const testId = testIdAttr ? extractStaticString(testIdAttr.getInitializer()) : null;
  if (!testId) {
    return null;
  }

  const labelAttr = attributes.find((attr) => attr.getNameNode().getText() === 'label');
  const attrLabel = labelAttr ? extractStaticString(labelAttr.getInitializer()) : null;
  const fallbackLabel =
    parentText && parentText.length <= MAX_INLINE_LABEL_LENGTH ? parentText : undefined;
  const resolvedLabel = attrLabel || fallbackLabel;

  return FeatureUiElementSchema.parse({
    testId,
    kind,
    ...(resolvedLabel ? { label: resolvedLabel } : {}),
  });
};

const extractUiElementsFromFile = (sourceFile: SourceFile): readonly FeatureUiElement[] => {
  const selfClosingElements = sourceFile
    .getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement)
    .flatMap((el) => {
      const ui = inspectJsxTag(el, undefined);
      return ui ? [ui] : [];
    });

  const jsxElements = sourceFile.getDescendantsOfKind(SyntaxKind.JsxElement).flatMap((el) => {
    const rawText = el
      .getJsxChildren()
      .filter((child) => Node.isJsxText(child))
      .map((child) => child.getText().trim())
      .filter((text) => text.length > 0)
      .join(' ');
    const ui = inspectJsxTag(el.getOpeningElement(), rawText || undefined);
    return ui ? [ui] : [];
  });

  return [...selfClosingElements, ...jsxElements];
};

const resolveLocalImport = (
  sourceFile: SourceFile,
  imp: ImportDeclaration,
  webSrcRoot: string,
): SourceFile | undefined => {
  const modSpec = imp.getModuleSpecifierValue();
  if (!modSpec.startsWith('.') && !modSpec.startsWith('@/')) {
    return undefined;
  }

  const direct = imp.getModuleSpecifierSourceFile();
  if (direct) {
    const targetPath = resolve(direct.getFilePath());
    return isInsideRoot(targetPath, webSrcRoot) ? direct : undefined;
  }

  const currentFilePath = resolve(sourceFile.getFilePath());
  const base = modSpec.startsWith('@/')
    ? join(webSrcRoot, modSpec.slice(2))
    : resolve(dirname(currentFilePath), modSpec.replace(/\.js$/, ''));

  const candidates = [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')];
  return candidates
    .map((candidate) => sourceFile.getProject().getSourceFile(candidate))
    .find((candidateFile): candidateFile is SourceFile =>
      candidateFile !== undefined && isInsideRoot(resolve(candidateFile.getFilePath()), webSrcRoot),
    );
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

  return sourceFile.getImportDeclarations().reduce<ReadonlyMap<string, SourceFile>>((acc, imp) => {
    const target = resolveLocalImport(sourceFile, imp, webSrcRoot);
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
  sourceFile: SourceFile,
  webSrcRoot: string,
): readonly FeatureUiElement[] => {
  const files = collectReachableFiles(sourceFile, webSrcRoot, new Set());
  const byTestId = [...files.values()]
    .flatMap((sf) => extractUiElementsFromFile(sf))
    .reduce<ReadonlyMap<string, FeatureUiElement>>(
      (acc, element) => new Map([...acc, [element.testId, element]]),
      new Map(),
    );

  return [...byTestId.values()].sort((a, b) => a.testId.localeCompare(b.testId));
};

const extractRouteEntryFromCall = (
  call: CallExpression,
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): ExtractedRouteEntry | null => {
  const inner = call.getExpression();
  if (!Node.isCallExpression(inner) || inner.getExpression().getText() !== 'createFileRoute') {
    return null;
  }

  const routePath = extractStaticString(inner.getArguments()[0]);
  const configObj = call.getArguments()[0];
  if (!routePath || !configObj || !Node.isObjectLiteralExpression(configObj)) {
    return null;
  }

  const staticDataInit = getObjectPropertyInitializer(configObj, 'staticData');
  if (!staticDataInit || !Node.isObjectLiteralExpression(staticDataInit)) {
    return null;
  }

  const featureId = extractStaticString(getObjectPropertyInitializer(staticDataInit, 'featureId'));
  const title = extractStaticString(getObjectPropertyInitializer(staticDataInit, 'title'));
  const seedScenario = extractStaticString(
    getObjectPropertyInitializer(staticDataInit, 'seedScenario'),
  );
  if (!featureId || !title || !seedScenario) {
    return null;
  }

  const allowedRoles = extractStringArray(
    getObjectPropertyInitializer(staticDataInit, 'allowedRoles'),
  );
  const ui = collectReachableUiElements(sourceFile, webSrcRoot);

  return ExtractedRouteEntrySchema.parse({
    id: featureId,
    title,
    route: routePath,
    allowedRoles,
    seedScenario,
    sourceFile: relative(cwd, sourceFile.getFilePath()).replaceAll('\\', '/'),
    ui,
  });
};

export const extractRouteEntries = (
  project: Project,
  cwd: string,
): readonly ExtractedRouteEntry[] => {
  const webSrcRoot = resolve(cwd, 'apps', 'web', 'src');
  if (!existsSync(webSrcRoot)) {
    return [];
  }

  project.addSourceFilesAtPaths(join(webSrcRoot, '**', '*.{ts,tsx}'));
  const routeFiles = project.getSourceFiles().filter((sf) => {
    const normalized = resolve(sf.getFilePath()).replaceAll('\\', '/');
    return normalized.includes('/apps/web/src/routes/') && !normalized.endsWith('/__root.tsx');
  });

  return routeFiles
    .flatMap((sf) =>
      sf.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap((call) => {
        const entry = extractRouteEntryFromCall(call, sf, cwd, webSrcRoot);
        return entry ? [entry] : [];
      }),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
};
