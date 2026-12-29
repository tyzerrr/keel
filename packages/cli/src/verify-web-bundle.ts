import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  type InvalidArgumentError,
  newInternalError,
  newInvalidArgumentError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  type ArrowFunction,
  type Block,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Identifier,
  Node,
  type ObjectLiteralExpression,
  type ReturnStatement,
} from 'ts-morph';
import { extractStaticString, newTsProject, unwrapExpression } from './featuremap-ast.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';
import {
  DiagnosticMessageSchema,
  type PackageJsonDependencies,
  PackageJsonDependenciesSchema,
  PackageJsonPeerDependenciesSchema,
  type PackageName,
  PackageNameSchema,
  type PackageType,
  PackageTypeSchema,
  type SkippedApplicability,
  SkipReasonSchema,
  type VerifyCheckResult,
  VerifyCheckResultSchema,
  type VerifyError,
  type ViteConfigFileName,
  ViteConfigFileNameSchema,
  type ViteConfigInspection,
  type WebBundleApplicability,
} from './verify.type.ts';

const WEB_BUNDLE_CHECK = 'web-bundle';
const WEB_DIR = 'apps/web';
const WEB_PACKAGE_JSON = `${WEB_DIR}/package.json`;
const WEB_VITE_CONFIG_TS = `${WEB_DIR}/vite.config.ts`;
const VITE_CONFIG_PREFIX = 'vite.config.';
const UI_PACKAGE = '@keel/ui';
const KEEL_VITE_MODULE = '@keel/config/vite';
const KEEL_VITE_EXPORT = 'keelVite';
const DEFINE_CONFIG_EXPORT = 'defineConfig';
const DEFINE_CONFIG_MODULES: ReadonlySet<string> = new Set(['vite', 'vitest/config']);
const PACKAGE_JSON = 'package.json';
const NODE_MODULES = 'node_modules';
const CHECK_FAILURE_EXIT_CODE = 1;
const SETUP_FAILURE_EXIT_CODE = 2;
const VITE_CONFIG_CANDIDATES: readonly ViteConfigFileName[] = ViteConfigFileNameSchema.options;

const formatViteConfigCandidates = (candidates: readonly ViteConfigFileName[]): string =>
  candidates.every((fileName) => fileName.startsWith(VITE_CONFIG_PREFIX))
    ? `${WEB_DIR}/${VITE_CONFIG_PREFIX}{${candidates
        .map((fileName) => fileName.slice(VITE_CONFIG_PREFIX.length))
        .join(',')}}`
    : candidates.map((fileName) => `${WEB_DIR}/${fileName}`).join(', ');

const VITE_CONFIG_CANDIDATES_LABEL = formatViteConfigCandidates(VITE_CONFIG_CANDIDATES);

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const describeError = (label: string, error: VerifyError): string =>
  error.kind === 'Internal'
    ? `${label} を読み込めません: ${describeCause(error.cause)}`
    : `${label} の形式が不正です: ${error.message}`;

const readJsonFile = Result.fromThrowable(
  (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8')),
  (cause) => newInternalError(cause),
);

const readTextFile = Result.fromThrowable(
  (filePath: string): string => readFileSync(filePath, 'utf8'),
  (cause) => newInternalError(cause),
);

const readRealPath = Result.fromThrowable(
  (targetPath: string): string => realpathSync(targetPath),
  (cause) => newInternalError(cause),
);

const listModuleLookupPaths = Result.fromThrowable(
  (fromFile: string, name: PackageName): readonly string[] =>
    createRequire(fromFile).resolve.paths(name) ?? [],
  (cause) => newInternalError(cause),
);

const hasDeclaredDependency = (deps: PackageJsonDependencies, name: string): boolean =>
  Object.hasOwn(deps.dependencies ?? {}, name) ||
  Object.hasOwn(deps.devDependencies ?? {}, name) ||
  Object.hasOwn(deps.peerDependencies ?? {}, name);

const newFixInstruction = (filePath: string): string =>
  `${filePath} の plugins 配列に ${KEEL_VITE_MODULE} の ${KEEL_VITE_EXPORT}() を直接追加してください。`;

const newInvalidInspection = (
  fileName: ViteConfigFileName,
  detail: string,
): ViteConfigInspection => ({
  kind: 'invalid',
  message: DiagnosticMessageSchema.parse(
    `${WEB_DIR}/${fileName}: ${detail} ${newFixInstruction(`${WEB_DIR}/${fileName}`)}`,
  ),
});

const MODULE_PACKAGE_TYPE = PackageTypeSchema.parse('module');

const isLoadedAsCommonJs = (
  fileName: ViteConfigFileName,
  packageType: PackageType | undefined,
): boolean => {
  switch (fileName) {
    case 'vite.config.cts':
    case 'vite.config.cjs':
      return true;
    case 'vite.config.mts':
    case 'vite.config.mjs':
      return false;
    case 'vite.config.ts':
    case 'vite.config.js':
      return packageType !== MODULE_PACKAGE_TYPE;
  }
};

const newCommonJsMigrationInspection = (fileName: ViteConfigFileName): ViteConfigInspection => ({
  kind: 'invalid',
  message: DiagnosticMessageSchema.parse(
    `${WEB_DIR}/${fileName}: ${KEEL_VITE_MODULE} は ESM 専用のため、CommonJS として読み込まれる Vite 設定ファイルでは使えません。${WEB_PACKAGE_JSON} に "type": "module" を設定したうえで、${newFixInstruction(WEB_VITE_CONFIG_TS)}`,
  ),
});

const readImportSpecifierExportName = (nameNode: Node): string =>
  Node.isStringLiteral(nameNode) ? nameNode.getLiteralValue() : nameNode.getText();

const isNamedImportFrom = (
  identifier: Identifier,
  modules: ReadonlySet<string>,
  exportName: string,
): boolean => {
  const declarations = identifier.getSymbol()?.getDeclarations() ?? [];
  return declarations.some((decl) => {
    if (!Node.isImportSpecifier(decl) || decl.isTypeOnly()) {
      return false;
    }
    const importDecl = decl.getImportDeclaration();
    return (
      !importDecl.isTypeOnly() &&
      modules.has(importDecl.getModuleSpecifierValue()) &&
      readImportSpecifierExportName(decl.getNameNode()) === exportName
    );
  });
};

const isNamespaceImportFrom = (identifier: Identifier, modules: ReadonlySet<string>): boolean => {
  const declarations = identifier.getSymbol()?.getDeclarations() ?? [];
  return declarations.some((decl) => {
    if (!Node.isNamespaceImport(decl)) {
      return false;
    }
    const importClause = decl.getParent();
    if (!Node.isImportClause(importClause) || importClause.isTypeOnly()) {
      return false;
    }
    const importDecl = importClause.getParent();
    return (
      Node.isImportDeclaration(importDecl) &&
      !importDecl.isTypeOnly() &&
      modules.has(importDecl.getModuleSpecifierValue())
    );
  });
};

const isDirectImportedCall = (
  call: CallExpression,
  modules: ReadonlySet<string>,
  exportName: string,
): boolean => {
  if (call.hasQuestionDotToken()) {
    return false;
  }
  const callee = unwrapExpression(call.getExpression());
  if (!callee) {
    return false;
  }
  if (Node.isIdentifier(callee)) {
    return isNamedImportFrom(callee, modules, exportName);
  }
  if (Node.isPropertyAccessExpression(callee)) {
    if (callee.hasQuestionDotToken() || callee.getName() !== exportName) {
      return false;
    }
    const target = unwrapExpression(callee.getExpression());
    return target !== undefined && Node.isIdentifier(target)
      ? isNamespaceImportFrom(target, modules)
      : false;
  }
  if (Node.isElementAccessExpression(callee)) {
    if (
      callee.hasQuestionDotToken() ||
      extractStaticString(callee.getArgumentExpression()) !== exportName
    ) {
      return false;
    }
    const target = unwrapExpression(callee.getExpression());
    return target !== undefined && Node.isIdentifier(target)
      ? isNamespaceImportFrom(target, modules)
      : false;
  }
  return false;
};

const KEEL_VITE_MODULES: ReadonlySet<string> = new Set([KEEL_VITE_MODULE]);

const isDirectKeelViteCall = (element: Node): boolean => {
  const unwrapped = unwrapExpression(element);
  return (
    unwrapped !== undefined &&
    Node.isCallExpression(unwrapped) &&
    isDirectImportedCall(unwrapped, KEEL_VITE_MODULES, KEEL_VITE_EXPORT)
  );
};

const readStaticPropertyName = (nameNode: Node): string | null => {
  if (Node.isIdentifier(nameNode)) {
    return nameNode.getText();
  }
  if (Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.getLiteralValue();
  }
  if (Node.isComputedPropertyName(nameNode)) {
    return extractStaticString(nameNode.getExpression());
  }
  return null;
};

const resolvePluginsPropertyState = (
  obj: ObjectLiteralExpression,
):
  | { readonly kind: 'missing' }
  | { readonly kind: 'nonLiteral' }
  | { readonly kind: 'overwritten' }
  | { readonly kind: 'found'; readonly initializer: Node | undefined } =>
  obj
    .getProperties()
    .reduce<
      | { readonly kind: 'missing' }
      | { readonly kind: 'nonLiteral' }
      | { readonly kind: 'overwritten' }
      | { readonly kind: 'found'; readonly initializer: Node | undefined }
    >(
      (state, prop) => {
        if (Node.isSpreadAssignment(prop)) {
          return state.kind === 'found' ? { kind: 'overwritten' } : state;
        }
        if (Node.isShorthandPropertyAssignment(prop)) {
          return prop.getName() === 'plugins' ? { kind: 'nonLiteral' } : state;
        }
        if (Node.isPropertyAssignment(prop)) {
          const key = readStaticPropertyName(prop.getNameNode());
          if (key === 'plugins') {
            return { kind: 'found', initializer: unwrapExpression(prop.getInitializer()) };
          }
          return key === null && state.kind === 'found' ? { kind: 'overwritten' } : state;
        }
        const key = readStaticPropertyName(prop.getNameNode());
        if (key === 'plugins') {
          return { kind: 'nonLiteral' };
        }
        return key === null && state.kind === 'found' ? { kind: 'overwritten' } : state;
      },
      { kind: 'missing' },
    );

const inspectConfigObject = (
  obj: ObjectLiteralExpression,
  fileName: ViteConfigFileName,
): ViteConfigInspection => {
  const pluginsState = resolvePluginsPropertyState(obj);
  switch (pluginsState.kind) {
    case 'missing':
      return newInvalidInspection(fileName, 'plugins プロパティが定義されていません。');
    case 'overwritten':
      return newInvalidInspection(
        fileName,
        'plugins プロパティが後続のスプレッド構文や計算プロパティで上書きされる可能性があります。',
      );
    case 'nonLiteral':
      return newInvalidInspection(
        fileName,
        'plugins は変数参照や省略記法を使わず配列リテラルで直接指定してください。',
      );
    case 'found': {
      const initializer = pluginsState.initializer;
      if (!initializer || !Node.isArrayLiteralExpression(initializer)) {
        return newInvalidInspection(
          fileName,
          'plugins は変数参照や条件式を使わず配列リテラルで直接指定してください。',
        );
      }
      const hasDirectCall = initializer.getElements().some(isDirectKeelViteCall);
      return hasDirectCall
        ? { kind: 'valid' }
        : newInvalidInspection(
            fileName,
            `plugins 配列に ${KEEL_VITE_MODULE} から import した ${KEEL_VITE_EXPORT}() の直接呼び出しが見つかりません（条件式や変数経由は不可）。`,
          );
    }
  }
};

const isFunctionLike = (node: Node): boolean =>
  Node.isArrowFunction(node) ||
  Node.isFunctionExpression(node) ||
  Node.isFunctionDeclaration(node) ||
  Node.isMethodDeclaration(node) ||
  Node.isGetAccessorDeclaration(node) ||
  Node.isSetAccessorDeclaration(node) ||
  Node.isConstructorDeclaration(node);

const collectOwnReturnStatements = (node: Node): readonly ReturnStatement[] =>
  node.getChildren().flatMap((child) => {
    if (isFunctionLike(child)) {
      return [];
    }
    if (Node.isReturnStatement(child)) {
      return [child];
    }
    return collectOwnReturnStatements(child);
  });

const inspectConfigBlock = (block: Block, fileName: ViteConfigFileName): ViteConfigInspection => {
  const statements = block.getStatements();
  const lastStatement = statements.at(-1);
  if (!lastStatement || !Node.isReturnStatement(lastStatement)) {
    return newInvalidInspection(
      fileName,
      '設定関数の末尾で無条件に設定オブジェクトリテラルを return してください。',
    );
  }
  const returns = collectOwnReturnStatements(block);
  const firstFailure = returns
    .map((returnStmt): ViteConfigInspection => {
      const expr = unwrapExpression(returnStmt.getExpression());
      if (!expr || !Node.isObjectLiteralExpression(expr)) {
        return newInvalidInspection(
          fileName,
          '設定関数のすべての return で変数や条件式を使わずオブジェクトリテラルを直接返してください。',
        );
      }
      return inspectConfigObject(expr, fileName);
    })
    .find((inspection) => inspection.kind === 'invalid');
  return firstFailure ?? { kind: 'valid' };
};

const inspectConfigFunction = (
  fn: ArrowFunction | FunctionExpression | FunctionDeclaration,
  fileName: ViteConfigFileName,
): ViteConfigInspection => {
  const body = fn.getBody();
  if (!body) {
    return newInvalidInspection(fileName, '設定関数の本体が見つかりません。');
  }
  if (Node.isBlock(body)) {
    return inspectConfigBlock(body, fileName);
  }
  const expr = unwrapExpression(body);
  if (!expr || !Node.isObjectLiteralExpression(expr)) {
    return newInvalidInspection(
      fileName,
      '設定関数では条件式や変数経由を使わずオブジェクトリテラルを直接返してください。',
    );
  }
  return inspectConfigObject(expr, fileName);
};

const inspectConfigValue = (
  node: Node | undefined,
  fileName: ViteConfigFileName,
): ViteConfigInspection => {
  const unwrapped = unwrapExpression(node);
  if (!unwrapped) {
    return newInvalidInspection(fileName, '設定オブジェクトを静的に解析できません。');
  }
  if (Node.isObjectLiteralExpression(unwrapped)) {
    return inspectConfigObject(unwrapped, fileName);
  }
  if (Node.isArrowFunction(unwrapped) || Node.isFunctionExpression(unwrapped)) {
    return inspectConfigFunction(unwrapped, fileName);
  }
  return newInvalidInspection(
    fileName,
    '設定は変数や条件式を経由せずオブジェクトリテラルまたは無条件の関数リテラルで直接記述してください。',
  );
};

export const inspectViteConfigSource = (
  source: string,
  fileName: ViteConfigFileName,
  options: { readonly packageType?: PackageType } = { packageType: MODULE_PACKAGE_TYPE },
): ViteConfigInspection => {
  if (isLoadedAsCommonJs(fileName, options.packageType)) {
    return newCommonJsMigrationInspection(fileName);
  }
  const project = newTsProject();
  project.compilerOptions.set({ allowJs: true, noLib: true });
  const sourceFile = project.createSourceFile(fileName, source, { overwrite: true });
  const syntaxErrors = project.getProgram().getSyntacticDiagnostics(sourceFile);
  if (syntaxErrors.length > 0) {
    return newInvalidInspection(fileName, '構文エラーがあるため設定を解析できません。');
  }

  const exportAssignments = sourceFile
    .getExportAssignments()
    .filter((assignment) => !assignment.isExportEquals());
  const defaultFunctions = sourceFile.getFunctions().filter((fn) => fn.isDefaultExport());
  if (exportAssignments.length + defaultFunctions.length !== 1) {
    return newInvalidInspection(fileName, 'default export の Vite 設定が見つかりません。');
  }

  const [defaultFn] = defaultFunctions;
  if (defaultFn !== undefined) {
    return inspectConfigFunction(defaultFn, fileName);
  }

  const [assignment] = exportAssignments;
  const exported = unwrapExpression(assignment?.getExpression());
  if (
    exported !== undefined &&
    Node.isCallExpression(exported) &&
    isDirectImportedCall(exported, DEFINE_CONFIG_MODULES, DEFINE_CONFIG_EXPORT)
  ) {
    if (exported.getArguments().length !== 1) {
      return newInvalidInspection(
        fileName,
        'defineConfig の引数に設定オブジェクトを 1 つ直接渡してください。',
      );
    }
    return inspectConfigValue(exported.getArguments()[0], fileName);
  }

  return inspectConfigValue(exported, fileName);
};

const newSkippedApplicability = (
  reason: string,
): Result<SkippedApplicability, InvalidArgumentError> =>
  validateZodSchema(SkipReasonSchema, reason).map((parsed) => ({
    kind: 'skipped',
    reason: parsed,
  }));

const findUiDir = (cwd: DirectoryPath): Result<DirectoryPath | undefined, InvalidArgumentError> => {
  const dir = [
    resolve(cwd, WEB_DIR, NODE_MODULES, UI_PACKAGE),
    resolve(cwd, NODE_MODULES, UI_PACKAGE),
  ].find((candidate) => existsSync(join(candidate, PACKAGE_JSON)));
  return dir === undefined ? ok(undefined) : validateZodSchema(DirectoryPathSchema, dir);
};

const evaluateWebBundleApplicability = (
  cwd: DirectoryPath,
): Result<WebBundleApplicability, VerifyError> => {
  const webDirPath = join(cwd, WEB_DIR);
  if (!existsSync(webDirPath)) {
    return newSkippedApplicability(`${WEB_DIR} ディレクトリが存在しないため対象外です`);
  }
  const webPackageJsonPath = join(cwd, WEB_PACKAGE_JSON);
  if (!existsSync(webPackageJsonPath)) {
    return err(newInvalidArgumentError(`${WEB_PACKAGE_JSON} が見つかりません`));
  }
  return readJsonFile(webPackageJsonPath)
    .andThen((raw) => validateZodSchema(PackageJsonDependenciesSchema, raw))
    .mapErr((error) => newInvalidArgumentError(describeError(WEB_PACKAGE_JSON, error)))
    .andThen((deps) =>
      findUiDir(cwd).andThen((uiDir): Result<WebBundleApplicability, VerifyError> => {
        if (uiDir === undefined && !hasDeclaredDependency(deps, UI_PACKAGE)) {
          return newSkippedApplicability(
            `${WEB_PACKAGE_JSON} に ${UI_PACKAGE} 依存が定義されておらず、${NODE_MODULES}/${UI_PACKAGE} の実体も見つからないため対象外です`,
          );
        }
        const existingConfigs = VITE_CONFIG_CANDIDATES.filter((fileName) =>
          existsSync(join(webDirPath, fileName)),
        );
        if (existingConfigs.length === 0) {
          return err(
            newInvalidArgumentError(
              `${VITE_CONFIG_CANDIDATES_LABEL} が見つかりません。${newFixInstruction(WEB_VITE_CONFIG_TS)}`,
            ),
          );
        }
        if (existingConfigs.length > 1) {
          return err(
            newInvalidArgumentError(
              `${WEB_DIR} に複数の Vite 設定ファイルが存在します (${existingConfigs.join(', ')})。1 つに統一し、${newFixInstruction(WEB_VITE_CONFIG_TS)}`,
            ),
          );
        }
        const [configFileName] = existingConfigs;
        return configFileName === undefined
          ? err(newInvalidArgumentError(`${VITE_CONFIG_CANDIDATES_LABEL} が見つかりません`))
          : ok({
              kind: 'applicable',
              configFileName,
              packageType: deps.type,
            } satisfies WebBundleApplicability);
      }),
    );
};

const findInstalledPackageJson = (
  fromFile: string,
  name: PackageName,
): Result<string | undefined, VerifyError> =>
  listModuleLookupPaths(fromFile, name).map((lookupPaths) =>
    lookupPaths
      .map((lookupPath) => join(lookupPath, name, PACKAGE_JSON))
      .find((candidate) => existsSync(candidate)),
  );

const isSplitPeerInstance = (
  webPackageJson: string,
  uiPackageJson: string,
  name: PackageName,
): Result<boolean, VerifyError> =>
  Result.combine([
    findInstalledPackageJson(webPackageJson, name),
    findInstalledPackageJson(uiPackageJson, name),
  ]).andThen(([appPeerPath, uiPeerPath]) =>
    appPeerPath === undefined || uiPeerPath === undefined
      ? ok(false)
      : Result.combine([readRealPath(appPeerPath), readRealPath(uiPeerPath)]).map(
          ([appRealPath, uiRealPath]) => appRealPath !== uiRealPath,
        ),
  );

const detectSplitUiPeers = (cwd: DirectoryPath): Result<readonly PackageName[], VerifyError> => {
  const webPackageJson = resolve(cwd, WEB_PACKAGE_JSON);
  if (!existsSync(webPackageJson)) {
    return ok([]);
  }
  return findUiDir(cwd).andThen((uiDir) => {
    if (uiDir === undefined) {
      return ok([]);
    }
    return readRealPath(uiDir)
      .map((realUiDir) => join(realUiDir, PACKAGE_JSON))
      .andThen((uiPackageJson) =>
        readJsonFile(uiPackageJson)
          .andThen((raw) => validateZodSchema(PackageJsonPeerDependenciesSchema, raw))
          .andThen((parsed) =>
            Result.combine(
              Object.keys(parsed.peerDependencies ?? {})
                .toSorted(compareStrings)
                .map((name) =>
                  validateZodSchema(PackageNameSchema, name).andThen((peerName) =>
                    isSplitPeerInstance(webPackageJson, uiPackageJson, peerName).map((isSplit) =>
                      isSplit ? [peerName] : [],
                    ),
                  ),
                ),
            ).map((entries) => entries.flat()),
          ),
      );
  });
};

const appendSplitPeerDiagnostic = (cwd: DirectoryPath, baseMessage: string): string =>
  detectSplitUiPeers(cwd).match(
    (splitPeers) =>
      splitPeers.length === 0
        ? baseMessage
        : `${baseMessage}\n現在 Node のモジュール解決で ${WEB_DIR} と ${UI_PACKAGE} の実体が分離している peer 依存: ${splitPeers.join(', ')}`,
    (error) =>
      `${baseMessage}\n補足: ${UI_PACKAGE} の peer 依存解決診断を取得できませんでした (${describeError(`${UI_PACKAGE}/${PACKAGE_JSON}`, error)})`,
  );

const newPassedCheck = (): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'passed',
    name: WEB_BUNDLE_CHECK,
    ok: true,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const newSkippedCheck = (
  applicability: SkippedApplicability,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'skipped',
    name: WEB_BUNDLE_CHECK,
    ok: true,
    skipped: true,
    reason: applicability.reason,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const newFailedCheck = (
  exitCode: number,
  stderr: string,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'failed',
    name: WEB_BUNDLE_CHECK,
    ok: false,
    durationMs: 0,
    exitCode,
    stdout: '',
    stderr,
  });

const liftCheck = (
  check: Result<VerifyCheckResult, VerifyError>,
): ResultAsync<VerifyCheckResult, VerifyError> => check.asyncAndThen((value) => okAsync(value));

export const runWebBundleCheck = (
  cwd: DirectoryPath,
): ResultAsync<VerifyCheckResult, VerifyError> =>
  evaluateWebBundleApplicability(cwd).match(
    (applicability) => {
      if (applicability.kind === 'skipped') {
        return liftCheck(newSkippedCheck(applicability));
      }
      const configPath = join(cwd, WEB_DIR, applicability.configFileName);
      return readTextFile(configPath).match(
        (source) => {
          const inspection = inspectViteConfigSource(source, applicability.configFileName, {
            packageType: applicability.packageType,
          });
          return inspection.kind === 'valid'
            ? liftCheck(newPassedCheck())
            : liftCheck(
                newFailedCheck(
                  CHECK_FAILURE_EXIT_CODE,
                  appendSplitPeerDiagnostic(cwd, inspection.message),
                ),
              );
        },
        (error) =>
          liftCheck(
            newFailedCheck(
              SETUP_FAILURE_EXIT_CODE,
              appendSplitPeerDiagnostic(
                cwd,
                `${WEB_DIR}/${applicability.configFileName} を読み込めません: ${describeCause(error.cause)}`,
              ),
            ),
          ),
      );
    },
    (error) =>
      liftCheck(
        newFailedCheck(
          SETUP_FAILURE_EXIT_CODE,
          appendSplitPeerDiagnostic(
            cwd,
            error.kind === 'Internal' ? describeCause(error.cause) : error.message,
          ),
        ),
      ),
  );
