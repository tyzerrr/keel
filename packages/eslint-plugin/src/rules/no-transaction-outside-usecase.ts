import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readImportedName, readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { extractRelativeSegment, isApiProductionFile, isQaFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import { traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const USECASE_DIRECTORY = 'apps/api/src/usecase/';

const TRANSACTION_LAYER_PATTERN = /^(?:interactors|services)\/.+/;

const TX_METHODS: ReadonlySet<string | null | undefined> = new Set([
  'readOnlyTransaction',
  'readWriteTransaction',
]);

const isTargetOutsideUsecaseFile = (filename: string): boolean =>
  isApiProductionFile(filename) &&
  !isQaFile(filename) &&
  !TRANSACTION_LAYER_PATTERN.test(extractRelativeSegment(filename, USECASE_DIRECTORY) ?? '');

const readBoundKeyName = (binding: TSESTree.Node): string | null => {
  const holder =
    binding.parent?.type === AST_NODE_TYPES.AssignmentPattern ? binding.parent : binding;
  return holder.parent?.type === AST_NODE_TYPES.Property
    ? readPropertyKeyName(holder.parent)
    : null;
};

const isTracedDefinition = (definition: TSESLint.Scope.Definition): boolean =>
  definition.type === TSESLint.Scope.DefinitionType.FunctionName ||
  definition.node.type === AST_NODE_TYPES.ImportSpecifier ||
  (definition.type === TSESLint.Scope.DefinitionType.Variable &&
    definition.parent.kind === 'const' &&
    definition.node.id.type === AST_NODE_TYPES.Identifier);

const isTxBinding = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [];
  const [definition] = definitions;
  if (definition === undefined || definitions.length > 1) {
    return TX_METHODS.has(identifier.name);
  }
  const boundKeyName = readBoundKeyName(definition.name);
  if (boundKeyName !== null) {
    return TX_METHODS.has(boundKeyName);
  }
  return !isTracedDefinition(definition) && TX_METHODS.has(identifier.name);
};

const isTxMethodOrigin = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (path.length > 0) {
    return TX_METHODS.has(path.at(-1));
  }
  if (node.type === AST_NODE_TYPES.ImportSpecifier) {
    return TX_METHODS.has(readImportedName(node));
  }
  return node.type === AST_NODE_TYPES.Identifier && isTxBinding(node, sourceCode);
};

const listBoundOrigins = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] => {
  if (path.length > 0 || node.type !== AST_NODE_TYPES.CallExpression) {
    return [];
  }
  const { kind, callee } = readInvocation(node);
  return kind === 'bind' ? traceOrigins(callee, sourceCode, { mutable: true }) : [];
};

const isTxInvocation = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const { kind, callee } = readInvocation(call);
  if (kind === 'bound') {
    return false;
  }
  const origins = traceOrigins(callee, sourceCode, { mutable: true });
  const reportedAtBinding = new Set(
    origins.flatMap((origin) => listBoundOrigins(origin, sourceCode)).map(({ node }) => node),
  );
  return origins.some(
    (origin) => !reportedAtBinding.has(origin.node) && isTxMethodOrigin(origin, sourceCode),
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
        if (isTxInvocation(node, context.sourceCode)) {
          context.report({ node, messageId: 'transactionOutsideUsecase' });
        }
      },
    };
  },
});
