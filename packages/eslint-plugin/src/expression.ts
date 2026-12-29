import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { ClimbOptions, UnwrapOptions } from './expression.type.ts';

const isConstAssertion = (node: TSESTree.TSAsExpression): boolean =>
  node.typeAnnotation.type === AST_NODE_TYPES.TSTypeReference &&
  node.typeAnnotation.typeName.type === AST_NODE_TYPES.Identifier &&
  node.typeAnnotation.typeName.name === 'const';

const readCheckedInner = (node: TSESTree.Node): TSESTree.Node | null =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  (node.type === AST_NODE_TYPES.TSAsExpression && isConstAssertion(node))
    ? node.expression
    : null;

const readTransparentInner = (node: TSESTree.Node): TSESTree.Node | null => {
  switch (node.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.TSTypeAssertion:
    case AST_NODE_TYPES.TSInstantiationExpression:
    case AST_NODE_TYPES.ChainExpression:
      return node.expression;
    case AST_NODE_TYPES.SequenceExpression:
      return node.expressions.at(-1) ?? null;
    default:
      return null;
  }
};

const readWrappedInner = (node: TSESTree.Node, options: UnwrapOptions): TSESTree.Node | null => {
  if (options.awaited === true && node.type === AST_NODE_TYPES.AwaitExpression) {
    return node.argument;
  }
  return options.wrappers === 'checked' ? readCheckedInner(node) : readTransparentInner(node);
};

const readBranchValues = (node: TSESTree.Node): readonly TSESTree.Node[] => {
  if (node.type === AST_NODE_TYPES.LogicalExpression) {
    return node.operator === '&&' ? [node.right] : [node.left, node.right];
  }
  if (node.type === AST_NODE_TYPES.ConditionalExpression) {
    return [node.consequent, node.alternate];
  }
  if (node.type === AST_NODE_TYPES.AssignmentExpression) {
    if (node.operator === '=' || node.operator === '&&=') {
      return [node.right];
    }
    return node.operator === '??=' || node.operator === '||=' ? [node.left, node.right] : [];
  }
  return [];
};

export function unwrapExpression(node: TSESTree.Node, options?: UnwrapOptions): TSESTree.Node;
export function unwrapExpression(
  node: TSESTree.Node | null | undefined,
  options?: UnwrapOptions,
): TSESTree.Node | null;
export function unwrapExpression(
  node: TSESTree.Node | null | undefined,
  options: UnwrapOptions = {},
): TSESTree.Node | null {
  if (!node) {
    return null;
  }
  const inner = readWrappedInner(node, options);
  return inner === null ? node : unwrapExpression(inner, options);
}

export const listPossibleValues = (
  node: TSESTree.Node,
  options: UnwrapOptions = {},
): readonly TSESTree.Node[] => {
  const target = unwrapExpression(node, options);
  const branches = readBranchValues(target);
  return branches.length === 0
    ? [target]
    : branches.flatMap((branch) => listPossibleValues(branch, options));
};

export const climbWrappers = (node: TSESTree.Node, options: ClimbOptions = {}): TSESTree.Node => {
  const { parent } = node;
  if (!parent) {
    return node;
  }
  const yieldsNode =
    readWrappedInner(parent, options) === node ||
    (options.branches === true && readBranchValues(parent).includes(node));
  return yieldsNode ? climbWrappers(parent, options) : node;
};
