import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { unwrapExpression } from './expression.ts';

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
    return readStaticString(unwrapExpression(member.property));
  }
  return null;
};

export const readCalleeName = (callee: TSESTree.Node): string | null => {
  const target = unwrapExpression(callee);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  return target.type === AST_NODE_TYPES.MemberExpression ? readMemberPropertyName(target) : null;
};

export const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return readStaticString(unwrapExpression(property.key));
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal) {
    return String(property.key.value);
  }
  return null;
};

export const readPatternBindingName = (property: TSESTree.Property): string | null => {
  const target =
    property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
  return target.type === AST_NODE_TYPES.Identifier ? target.name : null;
};

export const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

export const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  readModuleExportName(specifier.imported);

export const findObjectProperty = (
  objectExpression: TSESTree.ObjectExpression,
  keyName: string,
): TSESTree.Property | undefined => {
  for (const property of objectExpression.properties.toReversed()) {
    if (property.type !== AST_NODE_TYPES.Property) {
      return undefined;
    }
    const staticKey = readPropertyKeyName(property);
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

export const findEnclosingFunction = (
  node: TSESTree.Node,
):
  | TSESTree.ArrowFunctionExpression
  | TSESTree.FunctionDeclaration
  | TSESTree.FunctionExpression
  | null => {
  const { parent } = node;
  if (!parent) {
    return null;
  }
  return ASTUtils.isFunction(parent) ? parent : findEnclosingFunction(parent);
};

export const isDeclarationName = (
  identifier: TSESTree.Node,
  { defs }: Pick<TSESLint.Scope.Variable, 'defs'>,
): boolean => defs.some(({ name }) => name === identifier);

const TYPE_FILE_PATTERN = /\.type\.(?:[cm]?ts|tsx)$/;

export const isTypeFile = (filename: string): boolean =>
  TYPE_FILE_PATTERN.test(normalizeFilename(filename));
