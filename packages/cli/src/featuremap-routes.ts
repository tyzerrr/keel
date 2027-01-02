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
  type JsxAttribute,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type Project,
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';
import type { z } from 'zod';
import {
  type ExtractedRouteEntry,
  ExtractedRouteEntrySchema,
  type FeatureApiCall,
  type FeatureShell,
  type FeatureUiElement,
  FeatureUiElementSchema,
  type FeatureUnmappedRouteDiagnostic,
  FeatureUnmappedRouteDiagnosticSchema,
  RelativeFilePathSchema,
  type RouteExtraction,
} from './featuremap.type.ts';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
  unwrapExpression,
} from './featuremap-ast.ts';
import { extractImportedApiCalls } from './featuremap-web-api.ts';
import type { FeatureApiCallsResult } from './featuremap-web-api.type.ts';

const MAX_INLINE_LABEL_LENGTH = 60;

const NON_ROUTE_FILE_PATTERN = /\.(?:test|spec|type)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

const ROOT_ROUTE_FILE_PATTERN = /^__root\.(?:tsx?|[cm]ts)$/;

const LAZY_ROUTE_FILE_PATTERN = /\.lazy\.[cm]?tsx?$/;

const MODULE_EXTENSION_PATTERN = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;

const RESOURCE_QUERY_PATTERN = /\?.*$/;

const LOCAL_DYNAMIC_IMPORT_PATTERN = /^(?:[./~#]|@\/)/;

const NON_CODE_ASSET_PATTERN =
  /\.(?:css|scss|sass|less|pcss|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp[34]|webm|ogg|wav|pdf|csv|json|txt|md|wasm|webmanifest|graphql|gql)$/i;

const CREATE_FILE_ROUTE = 'createFileRoute';

const SHELL_TEST_ID_PREFIX = 'shell.';

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isInsideRoot = (filePath: string, rootDir: string): boolean =>
  filePath === rootDir || filePath.startsWith(`${rootDir}${sep}`);

const newRelativePath = (cwd: string, filePath: string): string =>
  relative(cwd, filePath).replaceAll('\\', '/');

const newFileError = (relFilePath: string, message: string): InvalidArgumentError =>
  newInvalidArgumentError(`${relFilePath}: ${message}`);

export const validateInFile = <TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  value: unknown,
  relFilePath: string,
): Result<z.output<TSchema>, InvalidArgumentError> =>
  validateZodSchema(schema, value).mapErr((error) => newFileError(relFilePath, error.message));

const resolveTestIdAttributeState = (
  tag: JsxOpeningElement | JsxSelfClosingElement,
):
  | { readonly kind: 'missing' }
  | { readonly kind: 'overwritten' }
  | { readonly kind: 'found'; readonly attr: JsxAttribute } =>
  tag
    .getAttributes()
    .reduce<
      | { readonly kind: 'missing' }
      | { readonly kind: 'overwritten' }
      | { readonly kind: 'found'; readonly attr: JsxAttribute }
    >(
      (state, attr) => {
        if (Node.isJsxSpreadAttribute(attr)) {
          return state.kind === 'missing' ? state : { kind: 'overwritten' };
        }
        if (Node.isJsxAttribute(attr)) {
          const attrName = attr.getNameNode().getText();
          if (attrName === 'testId' || attrName === 'data-testid') {
            return { kind: 'found', attr };
          }
        }
        return state;
      },
      { kind: 'missing' },
    );

const inspectJsxTag = (
  tag: JsxOpeningElement | JsxSelfClosingElement,
  parentText: string | undefined,
  relFilePath: string,
): Result<readonly FeatureUiElement[], InvalidArgumentError> => {
  const kind = tag.getTagNameNode().getText();
  const testIdState = resolveTestIdAttributeState(tag);
  if (testIdState.kind === 'missing') {
    return ok([]);
  }
  if (testIdState.kind === 'overwritten') {
    return err(
      newFileError(
        relFilePath,
        `<${kind}> の testId がスプレッド属性で上書きされる可能性があります。スプレッド属性より後ろに静的な testId を指定してください`,
      ),
    );
  }
  const testId = extractStaticString(testIdState.attr.getInitializer());
  if (testId === null || testId.trim().length === 0) {
    return err(
      newFileError(
        relFilePath,
        `<${kind}> の testId は空でない静的文字列リテラルで指定してください`,
      ),
    );
  }

  const labelAttr = tag
    .getAttributes()
    .filter((attr) => Node.isJsxAttribute(attr))
    .toReversed()
    .find((attr) => attr.getNameNode().getText() === 'label');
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

const isTypeOnlyDeclaration = (decl: ImportDeclaration | ExportDeclaration): boolean => {
  if (decl.isTypeOnly()) {
    return true;
  }
  if (Node.isImportDeclaration(decl)) {
    const namedImports = decl.getNamedImports();
    return (
      namedImports.length > 0 &&
      decl.getDefaultImport() === undefined &&
      decl.getNamespaceImport() === undefined &&
      namedImports.every((spec) => spec.isTypeOnly())
    );
  }
  const namedExports = decl.getNamedExports();
  return namedExports.length > 0 && namedExports.every((spec) => spec.isTypeOnly());
};

const resolveLocalModule = (
  sourceFile: SourceFile,
  decl: ImportDeclaration | ExportDeclaration,
  webSrcRoot: string,
  cwd: string,
): Result<SourceFile | undefined, InvalidArgumentError> => {
  if (isTypeOnlyDeclaration(decl)) {
    return ok(undefined);
  }
  const rawModSpec = decl.getModuleSpecifierValue();
  const modSpec = rawModSpec?.replace(RESOURCE_QUERY_PATTERN, '');
  if (!modSpec || (!modSpec.startsWith('.') && !modSpec.startsWith('@/'))) {
    return ok(undefined);
  }

  const direct = decl.getModuleSpecifierSourceFile();
  if (direct) {
    const targetPath = resolve(direct.getFilePath());
    return ok(isInsideRoot(targetPath, webSrcRoot) ? direct : undefined);
  }

  const strippedSpec = modSpec.replace(MODULE_EXTENSION_PATTERN, '');
  const currentFilePath = resolve(sourceFile.getFilePath());
  const base = strippedSpec.startsWith('@/')
    ? join(webSrcRoot, strippedSpec.slice(2))
    : resolve(dirname(currentFilePath), strippedSpec);

  const candidates = [
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.mts`,
    `${base}.cts`,
    join(base, 'index.tsx'),
    join(base, 'index.ts'),
    join(base, 'index.mts'),
    join(base, 'index.cts'),
  ];
  const resolved = candidates
    .flatMap((candidate) => {
      const candidateFile = sourceFile.getProject().getSourceFile(candidate);
      return candidateFile ? [candidateFile] : [];
    })
    .find((candidateFile) => isInsideRoot(resolve(candidateFile.getFilePath()), webSrcRoot));
  if (resolved) {
    return ok(resolved);
  }
  if (!isInsideRoot(base, webSrcRoot) || NON_CODE_ASSET_PATTERN.test(modSpec)) {
    return ok(undefined);
  }
  return err(
    newFileError(
      newRelativePath(cwd, sourceFile.getFilePath()),
      `インポート先モジュール '${rawModSpec ?? modSpec}' を解決できません`,
    ),
  );
};

const collectReachableFiles = (
  sourceFile: SourceFile,
  webSrcRoot: string,
  cwd: string,
  visited: ReadonlySet<string>,
): Result<ReadonlyMap<string, SourceFile>, InvalidArgumentError> => {
  const filePath = resolve(sourceFile.getFilePath());
  if (visited.has(filePath)) {
    return ok(new Map());
  }
  const nextVisited = new Set([...visited, filePath]);
  const initial: ReadonlyMap<string, SourceFile> = new Map([[filePath, sourceFile]]);
  const declarations: readonly (ImportDeclaration | ExportDeclaration)[] = [
    ...sourceFile.getImportDeclarations(),
    ...sourceFile.getExportDeclarations(),
  ];

  return declarations.reduce<Result<ReadonlyMap<string, SourceFile>, InvalidArgumentError>>(
    (accResult, decl) =>
      accResult.andThen((acc) =>
        resolveLocalModule(sourceFile, decl, webSrcRoot, cwd).andThen((target) => {
          if (!target) {
            return ok(acc);
          }
          const targetPath = resolve(target.getFilePath());
          if (acc.has(targetPath) || nextVisited.has(targetPath)) {
            return ok(acc);
          }
          return collectReachableFiles(
            target,
            webSrcRoot,
            cwd,
            new Set([...nextVisited, ...acc.keys()]),
          ).map((nested) => new Map([...acc, ...nested]));
        }),
      ),
    ok(initial),
  );
};

const isPackageDynamicImport = (call: CallExpression): boolean => {
  const specifier = extractStaticString(call.getArguments()[0]);
  return (
    specifier !== null && specifier.length > 0 && !LOCAL_DYNAMIC_IMPORT_PATTERN.test(specifier)
  );
};

const checkDynamicImportsInFile = (
  sourceFile: SourceFile,
  cwd: string,
): Result<void, InvalidArgumentError> => {
  const dynamicImport = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find(
      (call) =>
        call.getExpression().getKind() === SyntaxKind.ImportKeyword &&
        !isPackageDynamicImport(call),
    );
  return dynamicImport === undefined
    ? ok(undefined)
    : err(
        newFileError(
          newRelativePath(cwd, sourceFile.getFilePath()),
          `動的 import() は Feature Map で静的解析できないため使用しないでください: ${dynamicImport.getText()}`,
        ),
      );
};

const extractApiCallsFromFile = (
  sourceFile: SourceFile,
  webSrcRoot: string,
  cwd: string,
): FeatureApiCallsResult =>
  extractImportedApiCalls({
    sourceFile,
    filePath: newRelativePath(cwd, sourceFile.getFilePath()),
    resolveApiFile: (declaration) =>
      resolveLocalModule(sourceFile, declaration, webSrcRoot, cwd).map((apiFile) =>
        apiFile === undefined
          ? undefined
          : { sourceFile: apiFile, filePath: newRelativePath(cwd, apiFile.getFilePath()) },
      ),
  });

const newCallKey = ({ path, method, kind }: FeatureApiCall): string => `${path} ${method} ${kind}`;

const newUniqueCalls = (calls: readonly FeatureApiCall[]): readonly FeatureApiCall[] =>
  [...new Map(calls.map((call) => [newCallKey(call), call])).values()].toSorted(
    (a, b) => compareStrings(a.path, b.path) || compareStrings(a.method, b.method),
  );

const collectReachableUiElementsWithFiles = (
  roots: readonly SourceFile[],
  webSrcRoot: string,
  cwd: string,
): Result<
  {
    readonly ui: readonly FeatureUiElement[];
    readonly calls: readonly FeatureApiCall[];
    readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
  },
  InvalidArgumentError
> =>
  Result.combine(
    roots.map((root) => collectReachableFiles(root, webSrcRoot, cwd, new Set())),
  ).andThen((maps) => {
    const reachable = new Map(maps.flatMap((map) => [...map.entries()]));
    const files = [...reachable.entries()]
      .toSorted(([pathA], [pathB]) => compareStrings(pathA, pathB))
      .map(([, file]) => file);

    return Result.combine(
      files.map((file) => {
        const relFilePath = newRelativePath(cwd, file.getFilePath());
        return checkDynamicImportsInFile(file, cwd)
          .andThen(() => extractUiElementsFromFile(file, cwd))
          .andThen((elements) =>
            extractApiCallsFromFile(file, webSrcRoot, cwd).map((calls) => ({
              calls,
              entries: elements.map((element) => ({ element, relFilePath })),
            })),
          );
      }),
    ).map((perFile) => {
      const entries = perFile.flatMap((file) => file.entries);
      const byTestId = entries.reduce<ReadonlyMap<string, FeatureUiElement>>(
        (acc, { element }) => new Map([...acc, [element.testId, element]]),
        new Map(),
      );
      const definingFilesByTestId = entries.reduce<ReadonlyMap<string, readonly string[]>>(
        (acc, { element, relFilePath }) => {
          const existing = acc.get(element.testId) ?? [];
          const next = existing.includes(relFilePath)
            ? existing
            : [...existing, relFilePath].toSorted(compareStrings);
          return new Map([...acc, [element.testId, next]]);
        },
        new Map(),
      );
      return {
        ui: [...byTestId.values()].toSorted((a, b) => compareStrings(a.testId, b.testId)),
        calls: newUniqueCalls(perFile.flatMap(({ calls }) => calls)),
        definingFilesByTestId,
      };
    });
  });

export const collectReachableUiElements = (
  roots: readonly SourceFile[],
  webSrcRoot: string,
  cwd: string,
): Result<readonly FeatureUiElement[], InvalidArgumentError> =>
  collectReachableUiElementsWithFiles(roots, webSrcRoot, cwd).map(({ ui }) => ui);

const readImportedName = (identifier: Node): string | null => {
  if (!Node.isIdentifier(identifier)) {
    return null;
  }
  const importSpec = identifier.getSymbol()?.getDeclarations().find(Node.isImportSpecifier);
  return importSpec ? importSpec.getName() : null;
};

const classifyCreateFileRouteCallee = (callee: Node): 'direct' | 'aliased' | 'none' => {
  const target = unwrapExpression(callee);
  if (!target) {
    return 'none';
  }
  if (Node.isIdentifier(target)) {
    const importedName = readImportedName(target);
    if (importedName === CREATE_FILE_ROUTE) {
      return target.getText() === CREATE_FILE_ROUTE ? 'direct' : 'aliased';
    }
    return target.getText() === CREATE_FILE_ROUTE ? 'direct' : 'none';
  }
  if (Node.isPropertyAccessExpression(target) && target.getName() === CREATE_FILE_ROUTE) {
    return 'aliased';
  }
  if (
    Node.isElementAccessExpression(target) &&
    extractStaticString(target.getArgumentExpression()) === CREATE_FILE_ROUTE
  ) {
    return 'aliased';
  }
  return 'none';
};

const findCurriedOuterCall = (innerCall: CallExpression): CallExpression | undefined => {
  const climb = (node: Node): Node => {
    const parent = node.getParent();
    return parent !== undefined &&
      (Node.isParenthesizedExpression(parent) || Node.isSatisfiesExpression(parent))
      ? climb(parent)
      : node;
  };
  const outermost = climb(innerCall);
  const parent = outermost.getParent();
  return parent !== undefined &&
    Node.isCallExpression(parent) &&
    parent.getExpression() === outermost
    ? parent
    : undefined;
};

const lazySiblingsOf = (sourceFile: SourceFile): readonly SourceFile[] => {
  const base = resolve(sourceFile.getFilePath()).replace(/\.[cm]?tsx?$/, '');
  return [`${base}.lazy.tsx`, `${base}.lazy.ts`, `${base}.lazy.mts`, `${base}.lazy.cts`].flatMap(
    (candidate) => {
      const sibling = sourceFile.getProject().getSourceFile(candidate);
      return sibling ? [sibling] : [];
    },
  );
};

const newUnmappedOutcome = (
  relFilePath: string,
  reason: string,
): Result<
  { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic },
  InvalidArgumentError
> =>
  validateInFile(
    FeatureUnmappedRouteDiagnosticSchema,
    { sourceFile: relFilePath, reason },
    relFilePath,
  ).map(
    (
      diagnostic,
    ): { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic } => ({
      kind: 'unmapped',
      diagnostic,
    }),
  );

const ALLOWED_ROLES_REASON =
  'staticData.allowedRoles は空でない文字列リテラル配列で指定してください';

const isDynamicObjectMember = (prop: ObjectLiteralElementLike): boolean =>
  Node.isSpreadAssignment(prop) || Node.isComputedPropertyName(prop.getNameNode());

const isUnsupportedStaticDataMember = (prop: ObjectLiteralElementLike): boolean =>
  isDynamicObjectMember(prop) || !Node.isPropertyAssignment(prop);

const readPlainPropertyName = (prop: ObjectLiteralElementLike): string | null => {
  if (Node.isSpreadAssignment(prop)) {
    return null;
  }
  const nameNode = prop.getNameNode();
  if (Node.isComputedPropertyName(nameNode)) {
    return null;
  }
  if (Node.isIdentifier(nameNode)) {
    return nameNode.getText();
  }
  if (Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.getLiteralValue();
  }
  return null;
};

const resolveStaticDataObject = (
  configObj: ObjectLiteralExpression,
):
  | { readonly kind: 'ok'; readonly object: ObjectLiteralExpression }
  | { readonly kind: 'invalid'; readonly reason: string } => {
  const properties = configObj.getProperties();
  const staticDataIndex = properties.findLastIndex(
    (prop) => readPlainPropertyName(prop) === 'staticData',
  );
  if (staticDataIndex === -1) {
    return {
      kind: 'invalid',
      reason: 'createFileRoute の staticData はオブジェクトリテラルで指定してください',
    };
  }
  const staticDataProp = properties[staticDataIndex];
  if (!staticDataProp || !Node.isPropertyAssignment(staticDataProp)) {
    return {
      kind: 'invalid',
      reason: 'createFileRoute の staticData はオブジェクトリテラルで指定してください',
    };
  }
  if (properties.slice(staticDataIndex + 1).some(isDynamicObjectMember)) {
    return {
      kind: 'invalid',
      reason: 'createFileRoute の staticData はスプレッド構文や計算プロパティ名で上書きできません',
    };
  }
  const staticDataInit = unwrapExpression(staticDataProp.getInitializer());
  if (!staticDataInit || !Node.isObjectLiteralExpression(staticDataInit)) {
    return {
      kind: 'invalid',
      reason: 'createFileRoute の staticData はオブジェクトリテラルで指定してください',
    };
  }
  if (staticDataInit.getProperties().some(isUnsupportedStaticDataMember)) {
    return {
      kind: 'invalid',
      reason: 'staticData 内ではスプレッド構文・計算プロパティ名・省略記法を使用しないでください',
    };
  }
  return { kind: 'ok', object: staticDataInit };
};

const extractRouteOutcomeFromCall = (
  call: CallExpression,
  innerCall: CallExpression,
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): Result<
  | {
      readonly kind: 'mapped';
      readonly entry: ExtractedRouteEntry;
      readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic },
  InvalidArgumentError
> => {
  const relFilePath = newRelativePath(cwd, sourceFile.getFilePath());
  const routePath = extractStaticString(innerCall.getArguments()[0]);
  if (routePath === null) {
    return newUnmappedOutcome(
      relFilePath,
      'createFileRoute のパスは文字列リテラルで指定してください',
    );
  }

  const configObj = unwrapExpression(call.getArguments()[0]);
  if (!configObj || !Node.isObjectLiteralExpression(configObj)) {
    return newUnmappedOutcome(
      relFilePath,
      'createFileRoute の staticData はオブジェクトリテラルで指定してください',
    );
  }

  const staticDataResolution = resolveStaticDataObject(configObj);
  if (staticDataResolution.kind === 'invalid') {
    return newUnmappedOutcome(relFilePath, staticDataResolution.reason);
  }
  const staticDataInit = staticDataResolution.object;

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
  return collectReachableUiElementsWithFiles(uiRoots, webSrcRoot, cwd).andThen(
    ({ ui, calls, definingFilesByTestId }) =>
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
          calls,
        },
        relFilePath,
      ).map(
        (
          entry,
        ): {
          readonly kind: 'mapped';
          readonly entry: ExtractedRouteEntry;
          readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
        } => ({ kind: 'mapped', entry, definingFilesByTestId }),
      ),
  );
};

const MISSING_ROUTE_REASON =
  'createFileRoute(...)({ staticData }) によるルート定義が見つかりません';

const extractRouteOutcomesFromFile = (
  sourceFile: SourceFile,
  cwd: string,
  webSrcRoot: string,
): readonly Result<
  | {
      readonly kind: 'mapped';
      readonly entry: ExtractedRouteEntry;
      readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic },
  InvalidArgumentError
>[] => {
  const relFilePath = newRelativePath(cwd, sourceFile.getFilePath());
  const routeCalls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap((call) => {
    const kind = classifyCreateFileRouteCallee(call.getExpression());
    return kind === 'none' ? [] : [{ call, kind }];
  });
  if (routeCalls.length > 0) {
    return routeCalls.map(({ call, kind }) => {
      if (kind === 'aliased') {
        return newUnmappedOutcome(
          relFilePath,
          'createFileRoute は別名 import や名前空間経由にせず直接呼び出してください',
        );
      }
      const outerCall = findCurriedOuterCall(call);
      return outerCall === undefined
        ? newUnmappedOutcome(
            relFilePath,
            'createFileRoute(...)({ staticData }) を同じ式のカリー化呼び出しで記述してください',
          )
        : extractRouteOutcomeFromCall(outerCall, call, sourceFile, cwd, webSrcRoot);
    });
  }
  return LAZY_ROUTE_FILE_PATTERN.test(sourceFile.getFilePath())
    ? [err(newFileError(relFilePath, MISSING_ROUTE_REASON))]
    : [newUnmappedOutcome(relFilePath, MISSING_ROUTE_REASON)];
};

const isRootRouteFile = (filePath: string, routesRoot: string): boolean =>
  dirname(filePath) === routesRoot && ROOT_ROUTE_FILE_PATTERN.test(basename(filePath));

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
  return [`${base}.tsx`, `${base}.ts`, `${base}.mts`, `${base}.cts`].some(
    (candidate) => sourceFile.getProject().getSourceFile(candidate) !== undefined,
  );
};

const loadWebSourceFiles = (project: Project, cwd: string): string | undefined => {
  const webSrcRoot = resolve(cwd, 'apps', 'web', 'src');
  if (!existsSync(webSrcRoot)) {
    return undefined;
  }

  project.addSourceFilesAtPaths(join(webSrcRoot, '**', '*.{ts,tsx,mts,cts}'));
  return webSrcRoot;
};

const extractShellFromLoadedProject = (
  project: Project,
  cwd: string,
  webSrcRoot: string,
): Result<
  {
    readonly shell: FeatureShell;
    readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
  } | null,
  InvalidArgumentError
> => {
  const routesRoot = join(webSrcRoot, 'routes');
  const rootFiles = project
    .getSourceFiles()
    .filter((sf) => isRootRouteFile(resolve(sf.getFilePath()), routesRoot))
    .toSorted((a, b) => compareStrings(a.getFilePath(), b.getFilePath()));
  if (rootFiles.length === 0) {
    return ok(null);
  }
  if (rootFiles.length > 1) {
    const paths = rootFiles.map((sf) => newRelativePath(cwd, sf.getFilePath())).join(', ');
    return err(
      newInvalidArgumentError(
        `apps/web/src/routes に複数の __root ルートファイルが存在します: ${paths}`,
      ),
    );
  }
  const [rootFile] = rootFiles;
  if (rootFile === undefined) {
    return ok(null);
  }
  const relFilePath = newRelativePath(cwd, rootFile.getFilePath());
  const uiRoots = [rootFile, ...lazySiblingsOf(rootFile)];
  return collectReachableUiElementsWithFiles(uiRoots, webSrcRoot, cwd).andThen(
    ({ ui, calls, definingFilesByTestId }) =>
      validateInFile(RelativeFilePathSchema, relFilePath, relFilePath).map((shellFile) => {
        const shell: FeatureShell = { sourceFile: shellFile, ui, calls };
        return { shell, definingFilesByTestId };
      }),
  );
};

const collectRouteOutcomesFromLoadedProject = (
  project: Project,
  cwd: string,
  webSrcRoot: string,
): readonly Result<
  | {
      readonly kind: 'mapped';
      readonly entry: ExtractedRouteEntry;
      readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic },
  InvalidArgumentError
>[] => {
  const routesRoot = join(webSrcRoot, 'routes');
  return project
    .getSourceFiles()
    .filter((sf) => isRouteFile(resolve(sf.getFilePath()), routesRoot) && !isPairedLazyRoute(sf))
    .toSorted((a, b) => compareStrings(a.getFilePath(), b.getFilePath()))
    .flatMap((sf) => extractRouteOutcomesFromFile(sf, cwd, webSrcRoot));
};

const collectRouteOutcomes = (
  project: Project,
  cwd: string,
): readonly Result<
  | {
      readonly kind: 'mapped';
      readonly entry: ExtractedRouteEntry;
      readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic },
  InvalidArgumentError
>[] => {
  const webSrcRoot = loadWebSourceFiles(project, cwd);
  return webSrcRoot === undefined
    ? []
    : collectRouteOutcomesFromLoadedProject(project, cwd, webSrcRoot);
};

const compareRouteEntries = (a: ExtractedRouteEntry, b: ExtractedRouteEntry): number =>
  compareStrings(a.id, b.id) || compareStrings(a.sourceFile, b.sourceFile);

const compareUnmapped = (
  a: FeatureUnmappedRouteDiagnostic,
  b: FeatureUnmappedRouteDiagnostic,
): number => compareStrings(a.sourceFile, b.sourceFile) || compareStrings(a.reason, b.reason);

const formatShellTestIdLocation = (
  shell: FeatureShell,
  definingFilesByTestId: ReadonlyMap<string, readonly string[]>,
  testId: string,
): string => {
  const files = definingFilesByTestId.get(testId) ?? [shell.sourceFile];
  return files.length === 1 && files[0] === shell.sourceFile
    ? shell.sourceFile
    : `${files.join(', ')} (ルート: ${shell.sourceFile})`;
};

const formatFeatureTestIdLocation = (
  entry: ExtractedRouteEntry,
  definingFilesByTestId: ReadonlyMap<string, readonly string[]>,
  testId: string,
): string => {
  const files = definingFilesByTestId.get(testId) ?? [entry.sourceFile];
  return files.length === 1 && files[0] === entry.sourceFile
    ? `${entry.sourceFile} [${entry.id}]`
    : `${files.join(', ')} (ルート: ${entry.sourceFile}, 機能: ${entry.id})`;
};

const validateShellAndFeatureTestIds = (
  shellWithFiles: {
    readonly shell: FeatureShell;
    readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
  } | null,
  mappedEntries: readonly {
    readonly entry: ExtractedRouteEntry;
    readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
  }[],
): Result<void, InvalidArgumentError> => {
  const shellTestIds =
    shellWithFiles === null
      ? []
      : shellWithFiles.shell.ui.map((element) => element.testId).toSorted(compareStrings);

  const featureEntriesByTestId = mappedEntries.reduce<
    ReadonlyMap<
      string,
      readonly {
        readonly entry: ExtractedRouteEntry;
        readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
      }[]
    >
  >(
    (acc, item) =>
      item.entry.ui.reduce((inner, element) => {
        const existing = inner.get(element.testId) ?? [];
        return new Map([...inner, [element.testId, [...existing, item]]]);
      }, acc),
    new Map(),
  );

  const collisionLines =
    shellWithFiles === null
      ? []
      : shellTestIds.flatMap((testId) => {
          const matchedFeatures = featureEntriesByTestId.get(testId);
          if (matchedFeatures === undefined || matchedFeatures.length === 0) {
            return [];
          }
          const shellLocation = formatShellTestIdLocation(
            shellWithFiles.shell,
            shellWithFiles.definingFilesByTestId,
            testId,
          );
          const featureLocations = matchedFeatures
            .map((item) =>
              formatFeatureTestIdLocation(item.entry, item.definingFilesByTestId, testId),
            )
            .join(' / ');
          return [
            `- [衝突] '${testId}': 共有レイアウト (${shellLocation}) と画面 (${featureLocations}) の両方で定義されています`,
          ];
        });

  const sharedFilesByTestId: ReadonlyMap<string, readonly string[]> = new Map(
    shellTestIds.flatMap((testId): readonly (readonly [string, readonly string[]])[] => {
      const featureItems = featureEntriesByTestId.get(testId) ?? [];
      const files = (shellWithFiles?.definingFilesByTestId.get(testId) ?? [])
        .filter((file) =>
          featureItems.some((item) => item.definingFilesByTestId.get(testId)?.includes(file)),
        )
        .toSorted(compareStrings);
      return files.length === 0 ? [] : [[testId, files]];
    }),
  );

  const sharedFileLines = [...sharedFilesByTestId].map(
    ([testId, files]) =>
      `- [共有ファイル] '${testId}': ${files.join(', ')} が共有レイアウトと画面の両方から import されています。testId の変更では直りません。共有レイアウト用と画面用の部品を別ファイルに分け、再 export を経由せず、それぞれのファイルから直接 import してください`,
  );

  const shellPrefixLines =
    shellWithFiles === null
      ? []
      : shellTestIds
          .filter(
            (testId) =>
              !sharedFilesByTestId.has(testId) && !testId.startsWith(SHELL_TEST_ID_PREFIX),
          )
          .map((testId) => {
            const shellLocation = formatShellTestIdLocation(
              shellWithFiles.shell,
              shellWithFiles.definingFilesByTestId,
              testId,
            );
            return `- [共有レイアウト接頭辞] '${testId}': 共有レイアウト (${shellLocation}) の要素は '${SHELL_TEST_ID_PREFIX}' で始めてください`;
          });

  const featurePrefixLines = [...featureEntriesByTestId.keys()]
    .toSorted(compareStrings)
    .filter((testId) => !sharedFilesByTestId.has(testId) && testId.startsWith(SHELL_TEST_ID_PREFIX))
    .map((testId) => {
      const featureLocations = (featureEntriesByTestId.get(testId) ?? [])
        .map((item) => formatFeatureTestIdLocation(item.entry, item.definingFilesByTestId, testId))
        .join(' / ');
      return `- [画面接頭辞] '${testId}': 画面 (${featureLocations}) の要素は '${SHELL_TEST_ID_PREFIX}' で始めず機能名で始めてください`;
    });

  const violations = [
    ...collisionLines,
    ...sharedFileLines,
    ...shellPrefixLines,
    ...featurePrefixLines,
  ];
  if (violations.length === 0) {
    return ok(undefined);
  }
  return err(
    newInvalidArgumentError(
      [
        `共有レイアウトと画面の testId 規約に違反しています。共有レイアウトの要素は '${SHELL_TEST_ID_PREFIX}' で始め、画面の要素は機能名で始めてください。`,
        ...violations,
      ].join('\n'),
    ),
  );
};

const requireMapped = (
  outcome:
    | {
        readonly kind: 'mapped';
        readonly entry: ExtractedRouteEntry;
        readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
      }
    | { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic },
): Result<
  {
    readonly entry: ExtractedRouteEntry;
    readonly definingFilesByTestId: ReadonlyMap<string, readonly string[]>;
  },
  InvalidArgumentError
> =>
  outcome.kind === 'mapped'
    ? ok({ entry: outcome.entry, definingFilesByTestId: outcome.definingFilesByTestId })
    : err(newFileError(outcome.diagnostic.sourceFile, outcome.diagnostic.reason));

export const extractRouteEntries = (
  project: Project,
  cwd: string,
): Result<readonly ExtractedRouteEntry[], InvalidArgumentError> =>
  Result.combine(
    collectRouteOutcomes(project, cwd).map((outcome) => outcome.andThen(requireMapped)),
  ).andThen((items) => {
    const sorted = items.toSorted((a, b) => compareRouteEntries(a.entry, b.entry));
    return validateShellAndFeatureTestIds(null, sorted).map(() => sorted.map(({ entry }) => entry));
  });

export const extractRoutesWithDiagnostics = (
  project: Project,
  cwd: string,
): Result<RouteExtraction, InvalidArgumentError> => {
  const webSrcRoot = loadWebSourceFiles(project, cwd);
  if (webSrcRoot === undefined) {
    return ok({ shell: null, routeEntries: [], unmapped: [] });
  }
  return extractShellFromLoadedProject(project, cwd, webSrcRoot).andThen((shellWithFiles) =>
    Result.combine(collectRouteOutcomesFromLoadedProject(project, cwd, webSrcRoot)).andThen(
      (outcomes) => {
        const mapped = outcomes
          .flatMap((outcome) =>
            outcome.kind === 'mapped'
              ? [{ entry: outcome.entry, definingFilesByTestId: outcome.definingFilesByTestId }]
              : [],
          )
          .toSorted((a, b) => compareRouteEntries(a.entry, b.entry));
        const unmapped = outcomes
          .flatMap((outcome) => (outcome.kind === 'unmapped' ? [outcome.diagnostic] : []))
          .toSorted(compareUnmapped);
        return validateShellAndFeatureTestIds(shellWithFiles, mapped).map(() => ({
          shell: shellWithFiles?.shell ?? null,
          routeEntries: mapped.map(({ entry }) => entry),
          unmapped,
        }));
      },
    ),
  );
};
