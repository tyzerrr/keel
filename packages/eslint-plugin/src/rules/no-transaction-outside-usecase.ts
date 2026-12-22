import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const API_SOURCE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.[cm]?[jt]sx?$/;
const USECASE_ALLOWED_PATTERN = /(?:^|\/)apps\/api\/src\/usecase\/(?:interactors|services)\/.+/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;

const TX_METHODS: ReadonlySet<string> = new Set(['readOnlyTransaction', 'readWriteTransaction']);
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 5;

const isTargetOutsideUsecaseFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    API_SOURCE_PATTERN.test(normalized) &&
    !USECASE_ALLOWED_PATTERN.test(normalized) &&
    !isTypeFile(normalized) &&
    !TEST_OR_DECL_FILE_PATTERN.test(normalized) &&
    !QA_SEGMENT_PATTERN.test(normalized)
  );
};

const unwrapExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const readPropertyKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readDestructuredKeyForBinding = (binding: TSESTree.Node): string | null => {
  const parent =
    binding.parent?.type === AST_NODE_TYPES.AssignmentPattern && binding.parent.left === binding
      ? binding.parent.parent
      : binding.parent;
  if (
    parent?.type === AST_NODE_TYPES.Property &&
    parent.parent?.type === AST_NODE_TYPES.ObjectPattern
  ) {
    return readPropertyKeyName(parent);
  }
  return null;
};

const isTxMethodRef = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      isTxMethodRef(target.consequent, scope, depth + 1) ||
      isTxMethodRef(target.alternate, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.LogicalExpression) {
    return target.operator === '&&'
      ? isTxMethodRef(target.right, scope, depth + 1)
      : isTxMethodRef(target.left, scope, depth + 1) ||
          isTxMethodRef(target.right, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.SequenceExpression) {
    return isTxMethodRef(target.expressions.at(-1), scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propName = readMemberPropertyName(target);
    return propName !== null && TX_METHODS.has(propName);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (variable && def) {
    const destructuredKey = readDestructuredKeyForBinding(def.name);
    if (destructuredKey !== null) {
      return TX_METHODS.has(destructuredKey);
    }
    if (def.type === TSESLint.Scope.DefinitionType.FunctionName) {
      return false;
    }
    if (def.node.type === AST_NODE_TYPES.ImportSpecifier) {
      const importedName =
        def.node.imported.type === AST_NODE_TYPES.Identifier
          ? def.node.imported.name
          : readStaticString(def.node.imported);
      return importedName !== null && TX_METHODS.has(importedName);
    }
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const' &&
      def.node.id.type === AST_NODE_TYPES.Identifier
    ) {
      return isTxMethodRef(def.node.init, variable.scope, depth + 1);
    }
  }
  return TX_METHODS.has(target.name);
};

const isTxCallOrIndirect = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (isTxMethodRef(call.callee, scope)) {
    return true;
  }
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(callee);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    isTxMethodRef(callee.object, scope)
  );
};

export const noTransactionOutsideUsecaseRule = createRule<[], 'transactionOutsideUsecase'>({
  name: 'no-transaction-outside-usecase',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow calling readOnlyTransaction or readWriteTransaction outside apps/api/src/usecase/{interactors,services}/',
    },
    schema: [],
    messages: {
      transactionOutsideUsecase:
        'readOnlyTransaction / readWriteTransaction は apps/api/src/usecase/{interactors,services}/ 以外（リポジトリ・ルートハンドラ・ドメイン層）では呼び出せません。トランザクション境界はユースケース層のインターアクター 1 箇所だけで張り、下位層には txCtx を引数で伝播してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetOutsideUsecaseFile(context.filename)) {
      return {};
    }
    return {
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        if (isTxCallOrIndirect(node, scope)) {
          context.report({ node, messageId: 'transactionOutsideUsecase' });
        }
      },
    };
  },
});
