import {
  type InvalidArgumentError,
  newInvalidArgumentError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  type CallExpression,
  type ExportDeclaration,
  type Identifier,
  type ImportDeclaration,
  type ImportSpecifier,
  Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';
import { type FeatureApiCall, FeatureApiCallSchema } from './featuremap.type.ts';
import { extractStaticString } from './featuremap-ast.ts';
import type {
  FeatureApiCallsResult,
  WebApiCallName,
  WebApiFile,
  WebApiFileScope,
} from './featuremap-web-api.type.ts';

const KEEL_UI_MODULE = '@keel/ui';

const WEB_API_CALLS: readonly WebApiCallName[] = ['apiGet', 'apiMutation'];

const FEATURE_API_FILE_PATTERN = /(?:^|\/)apps\/web\/src\/features\/[^/]+\/api\.[cm]?tsx?$/;

const API_FUNCTION_FORM =
  "export const listClients = (...) => apiGet({ path: '/api/clients', ... }) のように、apiGet か apiMutation の呼び出し 1 つをそのまま返す関数";

export const isFeatureApiFile = (filePath: string): boolean =>
  FEATURE_API_FILE_PATTERN.test(filePath);

const newWebApiError = (filePath: string, reason: string): InvalidArgumentError =>
  newInvalidArgumentError(`${filePath}: ${reason}`);

const findCallName = (name: string): WebApiCallName | undefined =>
  WEB_API_CALLS.find((callName) => callName === name);

const unwrapParentheses = (node: Node | undefined): Node | undefined =>
  Node.isParenthesizedExpression(node) ? unwrapParentheses(node.getExpression()) : node;

const listKeelUiImports = (sourceFile: SourceFile): readonly ImportDeclaration[] =>
  sourceFile
    .getImportDeclarations()
    .filter(
      (declaration) =>
        !declaration.isTypeOnly() && declaration.getModuleSpecifierValue() === KEEL_UI_MODULE,
    );

const hasUnnamedBinding = (declaration: ImportDeclaration): boolean =>
  declaration.getNamespaceImport() !== undefined || declaration.getDefaultImport() !== undefined;

const listValueSpecifiers = (declaration: ImportDeclaration): readonly ImportSpecifier[] =>
  declaration.getNamedImports().filter((specifier) => !specifier.isTypeOnly());

const listImportedCallNames = (sourceFile: SourceFile): ReadonlySet<WebApiCallName> =>
  new Set(
    listKeelUiImports(sourceFile)
      .flatMap(listValueSpecifiers)
      .flatMap((specifier) => findCallName(specifier.getName()) ?? []),
  );

const readReturnedCall = (
  sourceFile: SourceFile,
  name: string,
): { readonly callName: WebApiCallName; readonly call: CallExpression } | null => {
  const declaration = sourceFile.getVariableDeclaration(name);
  const statement = declaration?.getVariableStatement();
  const fn = unwrapParentheses(declaration?.getInitializer());
  if (
    statement?.isExported() !== true ||
    !statement.getDeclarationKindKeywords().every((keyword) => keyword.getText() === 'const') ||
    !Node.isArrowFunction(fn) ||
    fn.isAsync()
  ) {
    return null;
  }
  const call = unwrapParentheses(fn.getBody());
  if (!Node.isCallExpression(call) || call.hasQuestionDotToken()) {
    return null;
  }
  const callName = findCallName(call.getExpression().getText());
  return callName !== undefined && listImportedCallNames(sourceFile).has(callName)
    ? { callName, call }
    : null;
};

const isReferenceExempt = (identifier: Identifier): boolean => {
  const parent = identifier.getParent();
  return (
    Node.isImportSpecifier(parent) ||
    Node.isTypeQuery(parent) ||
    ((Node.isPropertyAccessExpression(parent) || Node.isPropertyAssignment(parent)) &&
      parent.getNameNode() === identifier)
  );
};

const listCallReferences = (sourceFile: SourceFile): readonly Identifier[] => {
  const names = listImportedCallNames(sourceFile);
  return names.size === 0
    ? []
    : sourceFile.getDescendantsOfKind(SyntaxKind.Identifier).filter((identifier) => {
        const name = findCallName(identifier.getText());
        return name !== undefined && names.has(name) && !isReferenceExempt(identifier);
      });
};

const listApprovedCallees = (sourceFile: SourceFile): ReadonlySet<Node> =>
  new Set(
    sourceFile
      .getVariableDeclarations()
      .flatMap(
        (declaration) =>
          readReturnedCall(sourceFile, declaration.getName())?.call.getExpression() ?? [],
      ),
  );

const isKeelUiReexport = (declaration: ExportDeclaration): boolean =>
  !declaration.isTypeOnly() &&
  declaration.getModuleSpecifierValue() === KEEL_UI_MODULE &&
  (declaration.getNamedExports().length === 0 ||
    declaration
      .getNamedExports()
      .some(
        (specifier) => !specifier.isTypeOnly() && findCallName(specifier.getName()) !== undefined,
      ));

const findDynamicUiImport = (sourceFile: SourceFile): CallExpression | undefined =>
  sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find(
      (call) =>
        call.getExpression().getKind() === SyntaxKind.ImportKeyword &&
        extractStaticString(call.getArguments()[0]) === KEEL_UI_MODULE,
    );

const findUnreadableUiUsage = ({ sourceFile, filePath }: WebApiFile): string | undefined => {
  const imports = listKeelUiImports(sourceFile);
  const unnamed = imports.find(hasUnnamedBinding);
  if (unnamed !== undefined) {
    return `${KEEL_UI_MODULE} は名前空間 import にせず、使うものを名前つきで import してください: ${unnamed.getText()}`;
  }
  const dynamicImport = findDynamicUiImport(sourceFile);
  if (dynamicImport !== undefined) {
    return `${KEEL_UI_MODULE} は動的に import せず、使うものを名前つきで import してください: ${dynamicImport.getText()}`;
  }
  const aliased = imports
    .flatMap(listValueSpecifiers)
    .find(
      (specifier) =>
        specifier.getAliasNode() !== undefined && findCallName(specifier.getName()) !== undefined,
    );
  if (aliased !== undefined) {
    return `apiGet と apiMutation は別名で import しないでください: ${aliased.getText()}`;
  }
  const reexport = sourceFile.getExportDeclarations().find(isKeelUiReexport);
  if (reexport !== undefined) {
    return `apiGet と apiMutation を再エクスポートしないでください: ${reexport.getText()}`;
  }
  const references = listCallReferences(sourceFile);
  if (!isFeatureApiFile(filePath)) {
    const [misplaced] = references;
    return misplaced === undefined
      ? undefined
      : `apiGet と apiMutation の呼び出しは apps/web/src/features/<機能>/api.ts に書いてください: ${misplaced.getParentOrThrow().getText()}`;
  }
  const approved = references.length === 0 ? new Set<Node>() : listApprovedCallees(sourceFile);
  const unapproved = references.find((reference) => !approved.has(reference));
  return unapproved === undefined
    ? undefined
    : `apiGet と apiMutation は、${API_FUNCTION_FORM}の中だけで呼んでください: ${unapproved.getParentOrThrow().getText()}`;
};

const isDynamicMember = (property: ObjectLiteralElementLike): boolean =>
  Node.isSpreadAssignment(property) || Node.isComputedPropertyName(property.getNameNode());

const readPropertyName = (property: ObjectLiteralElementLike): string | null => {
  if (Node.isSpreadAssignment(property)) {
    return null;
  }
  const nameNode = property.getNameNode();
  return Node.isStringLiteral(nameNode) ? nameNode.getLiteralValue() : nameNode.getText();
};

const readLiteralProperty = (request: ObjectLiteralExpression, name: string): string | null => {
  const matched = request.getProperties().filter((property) => readPropertyName(property) === name);
  const [property] = matched;
  if (matched.length !== 1 || !Node.isPropertyAssignment(property)) {
    return null;
  }
  const initializer = unwrapParentheses(property.getInitializer());
  return Node.isStringLiteral(initializer) ? initializer.getLiteralValue() : null;
};

const readApiCall = (
  callName: WebApiCallName,
  call: CallExpression,
  filePath: string,
): Result<FeatureApiCall, InvalidArgumentError> => {
  const args = call.getArguments();
  const request = unwrapParentheses(args[0]);
  if (
    args.length !== 1 ||
    !Node.isObjectLiteralExpression(request) ||
    request.getProperties().some(isDynamicMember)
  ) {
    return err(
      newWebApiError(
        filePath,
        `${callName} には、スプレッド構文と計算プロパティ名のないオブジェクトリテラルを直接渡してください: ${call.getText()}`,
      ),
    );
  }
  const path = readLiteralProperty(request, 'path');
  const method = callName === 'apiGet' ? 'GET' : readLiteralProperty(request, 'method');
  if (path === null || method === null) {
    return err(
      newWebApiError(
        filePath,
        `${callName} の path と method は、その場に書いた文字列リテラルにしてください: ${call.getText()}`,
      ),
    );
  }
  return validateZodSchema(FeatureApiCallSchema, {
    method,
    path,
    kind: callName === 'apiGet' ? 'query' : 'mutation',
  }).mapErr((error) => newWebApiError(filePath, error.message));
};

const listRenamedExportNames = (sourceFile: SourceFile): readonly string[] =>
  sourceFile
    .getExportDeclarations()
    .filter((declaration) => !declaration.isTypeOnly())
    .flatMap((declaration) => declaration.getNamedExports())
    .filter((specifier) => !specifier.isTypeOnly())
    .flatMap((specifier) => {
      const alias = specifier.getAliasNode();
      if (alias === undefined) {
        return [];
      }
      return [Node.isStringLiteral(alias) ? alias.getLiteralValue() : alias.getText()];
    });

const isExportedValue = (sourceFile: SourceFile, name: string): boolean =>
  [
    sourceFile.getVariableDeclaration(name),
    sourceFile.getFunction(name),
    sourceFile.getClass(name),
    sourceFile.getEnum(name),
  ].some((declaration) => declaration?.isExported() === true) ||
  listRenamedExportNames(sourceFile).includes(name);

const isTypeOnlyExport = (sourceFile: SourceFile, name: string): boolean =>
  [sourceFile.getTypeAlias(name), sourceFile.getInterface(name)].some(
    (declaration) => declaration?.isExported() === true,
  ) && !isExportedValue(sourceFile, name);

const readImportedCalls = (
  { sourceFile, filePath }: WebApiFile,
  declaration: ImportDeclaration,
  importerPath: string,
): FeatureApiCallsResult => {
  if (hasUnnamedBinding(declaration)) {
    return err(
      newWebApiError(
        importerPath,
        `API 関数は名前空間 import や default import にせず、使う関数を名前つきで import してください: ${declaration.getText()}`,
      ),
    );
  }
  return Result.combine(
    listValueSpecifiers(declaration)
      .map((specifier) => specifier.getName())
      .filter((name) => !isTypeOnlyExport(sourceFile, name))
      .map((name) => {
        const returned = readReturnedCall(sourceFile, name);
        return returned === null
          ? err(newWebApiError(filePath, `${name} は、${API_FUNCTION_FORM}として書いてください`))
          : readApiCall(returned.callName, returned.call, filePath);
      }),
  );
};

const checkApiReexport = (
  scope: WebApiFileScope,
  declaration: ExportDeclaration,
): FeatureApiCallsResult =>
  scope
    .resolveApiFile(declaration)
    .andThen((apiFile) =>
      apiFile === undefined || !isFeatureApiFile(apiFile.filePath)
        ? ok([])
        : err(
            newWebApiError(
              scope.filePath,
              `API 関数を再エクスポートせず、使うファイルで直接 import してください: ${declaration.getText()}`,
            ),
          ),
    );

export const extractImportedApiCalls = (scope: WebApiFileScope): FeatureApiCallsResult => {
  const unreadable = findUnreadableUiUsage(scope);
  if (unreadable !== undefined) {
    return err(newWebApiError(scope.filePath, unreadable));
  }
  return Result.combine([
    ...scope.sourceFile
      .getExportDeclarations()
      .map((declaration) => checkApiReexport(scope, declaration)),
    ...scope.sourceFile
      .getImportDeclarations()
      .filter((declaration) => !declaration.isTypeOnly())
      .map((declaration) =>
        scope
          .resolveApiFile(declaration)
          .andThen((apiFile) =>
            apiFile === undefined || !isFeatureApiFile(apiFile.filePath)
              ? ok([])
              : readImportedCalls(apiFile, declaration, scope.filePath),
          ),
      ),
  ]).map((calls) => calls.flat());
};
