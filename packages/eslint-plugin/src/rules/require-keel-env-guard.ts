import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const QA_ENTRYPOINT_PATTERN =
  /(?:^|\/)apps\/(?:[^/]+\/)*(?:__qa\/main|qa-main)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;

const RUNTIME_MODULE = '@keel/runtime';
const GUARD_FUNCTION_NAME = 'parseAllowedKeelEnv';
const ALLOWED_QA_ENVS: ReadonlySet<string> = new Set(['local', 'qa', 'fuzz']);
const PROCESS_MODULES: ReadonlySet<string> = new Set(['node:process', 'process']);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global']);

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression ||
  node.type === AST_NODE_TYPES.ChainExpression
    ? unwrapExpression(node.expression)
    : node;

const climbWrappers = (node: TSESTree.Node): TSESTree.Node => {
  let current: TSESTree.Node = node;
  while (
    current.parent !== undefined &&
    (current.parent.type === AST_NODE_TYPES.ChainExpression ||
      current.parent.type === AST_NODE_TYPES.TSAsExpression ||
      current.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      current.parent.type === AST_NODE_TYPES.TSNonNullExpression)
  ) {
    current = current.parent;
  }
  return current;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const isGuardImportDefinition = (definition: TSESLint.Scope.Definition): boolean =>
  definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
  definition.node.importKind !== 'type' &&
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
  definition.parent.importKind !== 'type' &&
  definition.parent.source.value === RUNTIME_MODULE &&
  readImportedName(definition.node) === GUARD_FUNCTION_NAME;

const isRuntimeNamespaceDefinition = (definition: TSESLint.Scope.Definition): boolean =>
  definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
  definition.parent.importKind !== 'type' &&
  definition.parent.source.value === RUNTIME_MODULE;

const isGuardCallee = (callee: TSESTree.Expression, scope: TSESLint.Scope.Scope): boolean => {
  const target = unwrapExpression(callee);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    return variable !== null && variable.defs.some(isGuardImportDefinition);
  }
  if (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === GUARD_FUNCTION_NAME
  ) {
    const objectTarget = unwrapExpression(target.object);
    if (objectTarget.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const variable = ASTUtils.findVariable(scope, objectTarget);
    return variable !== null && variable.defs.some(isRuntimeNamespaceDefinition);
  }
  return false;
};

const isProcessImportDef = (definition: TSESLint.Scope.Definition): boolean =>
  (definition.node.type === AST_NODE_TYPES.ImportDefaultSpecifier ||
    definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier) &&
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
  definition.parent.importKind !== 'type' &&
  PROCESS_MODULES.has(definition.parent.source.value);

const isProcessEnvImportDef = (definition: TSESLint.Scope.Definition): boolean =>
  definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
  definition.node.importKind !== 'type' &&
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
  definition.parent.importKind !== 'type' &&
  PROCESS_MODULES.has(definition.parent.source.value) &&
  readImportedName(definition.node) === 'env';

const isProcessObject = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (target.name === 'process' && (variable === null || variable.defs.length === 0)) {
      return true;
    }
    return variable !== null && variable.defs.some(isProcessImportDef);
  }
  if (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === 'process'
  ) {
    const root = unwrapExpression(target.object);
    if (root.type === AST_NODE_TYPES.Identifier && GLOBAL_OBJECTS.has(root.name)) {
      const variable = ASTUtils.findVariable(scope, root);
      return variable === null || variable.defs.length === 0;
    }
  }
  return false;
};

const isDirectProcessEnv = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    return variable !== null && variable.defs.some(isProcessEnvImportDef);
  }
  return (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === 'env' &&
    isProcessObject(target.object, scope)
  );
};

const isProcessEnvExpression = (
  node: TSESTree.Node | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (node === undefined || node.type === AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  const target = unwrapExpression(node);
  if (isDirectProcessEnv(target, scope)) {
    return true;
  }
  return (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === 'KEEL_ENV' &&
    isDirectProcessEnv(target.object, scope)
  );
};

const isVariableExported = (definition: TSESLint.Scope.Definition): boolean =>
  definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
  definition.parent.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration;

const isReadOnlyGuardArrayUsage = (
  reference: TSESLint.Scope.Reference,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (!reference.isValueReference || reference.init) {
    return true;
  }
  if (reference.isWrite()) {
    return false;
  }
  const outermost = climbWrappers(reference.identifier);
  const parent = outermost.parent;
  if (parent === undefined) {
    return false;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression && parent.arguments[1] === outermost) {
    return isGuardCallee(parent.callee, sourceCode.getScope(parent));
  }
  return false;
};

const resolveArrayExpression = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): TSESTree.ArrayExpression | null => {
  if (depth > 3) {
    return null;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.ArrayExpression) {
    return target;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (variable === null || variable.defs.length !== 1) {
    return null;
  }
  const [definition] = variable.defs;
  if (
    definition === undefined ||
    definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.node.id.type !== AST_NODE_TYPES.Identifier ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const' ||
    definition.node.init === null ||
    isVariableExported(definition)
  ) {
    return null;
  }
  const allSafe = variable.references.every((ref) => isReadOnlyGuardArrayUsage(ref, sourceCode));
  if (!allSafe) {
    return null;
  }
  return resolveArrayExpression(definition.node.init, variable.scope, sourceCode, depth + 1);
};

const readStaticEnvArray = (
  node: TSESTree.Node | undefined,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly string[] | null => {
  if (node === undefined || node.type === AST_NODE_TYPES.SpreadElement) {
    return null;
  }
  const arrayExpr = resolveArrayExpression(node, scope, sourceCode);
  if (arrayExpr === null || arrayExpr.elements.length === 0) {
    return null;
  }
  const values: string[] = [];
  for (const element of arrayExpr.elements) {
    if (element === null || element.type === AST_NODE_TYPES.SpreadElement) {
      return null;
    }
    const staticValue = readStaticString(unwrapExpression(element));
    if (staticValue === null) {
      return null;
    }
    values.push(staticValue);
  }
  return values;
};

const isResultDiscarded = (call: TSESTree.CallExpression): boolean => {
  let current: TSESTree.Node = climbWrappers(call);
  while (current.parent !== undefined) {
    const parent = current.parent;
    if (parent.type === AST_NODE_TYPES.ExpressionStatement) {
      return true;
    }
    if (parent.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'void') {
      return true;
    }
    if (parent.type === AST_NODE_TYPES.SequenceExpression) {
      if (parent.expressions[parent.expressions.length - 1] !== current) {
        return true;
      }
      current = climbWrappers(parent);
      continue;
    }
    return false;
  }
  return true;
};

export const requireKeelEnvGuardRule = createRule<
  [],
  'missingGuard' | 'invalidEnvArg' | 'dynamicAllowedEnvs' | 'forbiddenEnv' | 'discardedResult'
>({
  name: 'require-keel-env-guard',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require QA entrypoints (qa-main and __qa/main) to guard execution with parseAllowedKeelEnv from @keel/runtime excluding staging and production',
    },
    schema: [],
    messages: {
      missingGuard:
        'QA エントリポイントでは @keel/runtime の parseAllowedKeelEnv(process.env, [...]) を呼び出し、staging / production での誤実行を構造的に防いでください。',
      invalidEnvArg:
        'parseAllowedKeelEnv の第 1 引数には process.env を直接渡してください。固定値や加工済みオブジェクトでの迂回は禁止です。',
      dynamicAllowedEnvs:
        'parseAllowedKeelEnv の第 2 引数は空でない静的な文字列リテラル配列（local / qa / fuzz のみ）で指定してください。',
      forbiddenEnv:
        'QA エントリポイントの parseAllowedKeelEnv に "{{env}}" を含めることは禁止です。local / qa / fuzz のみ許可してください。',
      discardedResult:
        'parseAllowedKeelEnv の戻り値 Result を破棄しないでください。失敗時にプロセスを終了する等、必ず結果をハンドリングしてください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = normalizeFilename(context.filename);
    if (!QA_ENTRYPOINT_PATTERN.test(filename)) {
      return {};
    }

    let hasValidGuard = false;
    let reportedCallIssue = false;

    return {
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        if (!isGuardCallee(node.callee, scope)) {
          return;
        }
        if (!isProcessEnvExpression(node.arguments[0], scope)) {
          reportedCallIssue = true;
          context.report({ node: node.arguments[0] ?? node, messageId: 'invalidEnvArg' });
          return;
        }
        const envs = readStaticEnvArray(node.arguments[1], scope, context.sourceCode);
        if (envs === null) {
          reportedCallIssue = true;
          context.report({ node: node.arguments[1] ?? node, messageId: 'dynamicAllowedEnvs' });
          return;
        }
        const forbidden = envs.find((env) => !ALLOWED_QA_ENVS.has(env));
        if (forbidden !== undefined) {
          reportedCallIssue = true;
          context.report({
            node: node.arguments[1] ?? node,
            messageId: 'forbiddenEnv',
            data: { env: forbidden },
          });
          return;
        }
        if (isResultDiscarded(node)) {
          reportedCallIssue = true;
          context.report({ node, messageId: 'discardedResult' });
          return;
        }
        hasValidGuard = true;
      },
      'Program:exit'(program) {
        if (!hasValidGuard && !reportedCallIssue) {
          context.report({ node: program, messageId: 'missingGuard' });
        }
      },
    };
  },
});
