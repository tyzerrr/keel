import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

export const normalizeFilename = (filename: string): string => filename.replaceAll('\\', '/');

export const readStaticString = (node: TSESTree.Node | null | undefined): string | null => {
  if (!node) {
    return null;
  }
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value;
  }
  if (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  if (node.type === AST_NODE_TYPES.JSXExpressionContainer) {
    return readStaticString(node.expression);
  }
  return null;
};

export const readMemberPropertyName = (member: TSESTree.MemberExpression): string | null => {
  if (!member.computed && member.property.type === AST_NODE_TYPES.Identifier) {
    return member.property.name;
  }
  if (member.computed) {
    return readStaticString(member.property);
  }
  return null;
};

export const findObjectProperty = (
  objectExpression: TSESTree.ObjectExpression,
  keyName: string,
): TSESTree.Property | undefined => {
  for (const property of objectExpression.properties) {
    if (property.type !== AST_NODE_TYPES.Property || property.computed) {
      continue;
    }
    if (property.key.type === AST_NODE_TYPES.Identifier && property.key.name === keyName) {
      return property;
    }
    if (property.key.type === AST_NODE_TYPES.Literal && property.key.value === keyName) {
      return property;
    }
  }
  return undefined;
};

export const isFunctionValue = (node: TSESTree.Node | null | undefined): boolean => {
  if (!node) {
    return false;
  }
  if (
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionExpression
  ) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.TSSatisfiesExpression) {
    return isFunctionValue(node.expression);
  }
  return false;
};

export const isTypeFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return normalized.endsWith('.type.ts') || normalized.endsWith('.type.tsx');
};
