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

const readPropertyStaticKey = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return readStaticString(property.key);
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal) {
    return String(property.key.value);
  }
  return null;
};

export const findObjectProperty = (
  objectExpression: TSESTree.ObjectExpression,
  keyName: string,
): TSESTree.Property | undefined => {
  for (const property of objectExpression.properties.toReversed()) {
    if (property.type !== AST_NODE_TYPES.Property) {
      return undefined;
    }
    const staticKey = readPropertyStaticKey(property);
    if (staticKey === null) {
      return undefined;
    }
    if (staticKey === keyName) {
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

const TYPE_FILE_PATTERN = /\.type\.(?:[cm]?ts|tsx)$/;

export const isTypeFile = (filename: string): boolean =>
  TYPE_FILE_PATTERN.test(normalizeFilename(filename));
