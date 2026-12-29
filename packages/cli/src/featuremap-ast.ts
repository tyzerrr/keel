import {
  type CallExpression,
  Node,
  type ObjectLiteralExpression,
  Project,
  SyntaxKind,
  ts,
} from 'ts-morph';

export const newTsProject = (): Project =>
  new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });

export const unwrapExpression = (node: Node | undefined): Node | undefined => {
  if (!node) {
    return undefined;
  }
  if (
    Node.isParenthesizedExpression(node) ||
    Node.isSatisfiesExpression(node) ||
    (Node.isAsExpression(node) && node.getTypeNode()?.getText() === 'const')
  ) {
    return unwrapExpression(node.getExpression());
  }
  return node;
};

export const extractStaticString = (node: Node | undefined): string | null => {
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (Node.isStringLiteral(target) || Node.isNoSubstitutionTemplateLiteral(target)) {
    return target.getLiteralValue();
  }
  if (Node.isJsxExpression(target)) {
    return extractStaticString(target.getExpression());
  }
  return null;
};

export const extractStringArray = (node: Node | undefined): readonly string[] | null => {
  const target = unwrapExpression(node);
  if (!target || !Node.isArrayLiteralExpression(target)) {
    return null;
  }
  const elements = target.getElements();
  const extracted = elements.flatMap((element) => {
    const value = extractStaticString(element);
    return value !== null ? [value] : [];
  });
  return extracted.length === elements.length ? extracted : null;
};

const getPropertyKeyName = (nameNode: Node): string | null => {
  if (Node.isIdentifier(nameNode)) {
    return nameNode.getText();
  }
  if (Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.getLiteralValue();
  }
  return null;
};

export const getObjectPropertyInitializer = (
  obj: ObjectLiteralExpression,
  name: string,
): Node | undefined => {
  const matched = obj
    .getProperties()
    .filter(Node.isPropertyAssignment)
    .toReversed()
    .find((prop) => getPropertyKeyName(prop.getNameNode()) === name);
  return unwrapExpression(matched?.getInitializer());
};

export const getMemberName = (node: Node): string | null => {
  if (Node.isPropertyAccessExpression(node)) {
    return node.getName();
  }
  return Node.isElementAccessExpression(node)
    ? extractStaticString(node.getArgumentExpression())
    : null;
};

export const getDirectCall = (callee: Node): CallExpression | null => {
  const parent = callee.getParent();
  if (Node.isParenthesizedExpression(parent) || Node.isSatisfiesExpression(parent)) {
    return getDirectCall(parent);
  }
  return Node.isCallExpression(parent) && parent.getExpression() === callee ? parent : null;
};

const getStaticKeyName = (nameNode: Node): string | null =>
  Node.isComputedPropertyName(nameNode)
    ? extractStaticString(nameNode.getExpression())
    : getPropertyKeyName(nameNode);

const isAssignmentTarget = (node: Node): boolean => {
  const parent = node.getParent();
  if (Node.isBinaryExpression(parent)) {
    return (
      parent.getLeft() === node && parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    );
  }
  if (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) {
    return parent.getInitializer() === node;
  }
  return (
    (Node.isPropertyAssignment(parent) ||
      Node.isObjectLiteralExpression(parent) ||
      Node.isArrayLiteralExpression(parent) ||
      Node.isSpreadElement(parent)) &&
    isAssignmentTarget(parent)
  );
};

export const getDestructuredKey = (node: Node): string | null => {
  if (Node.isBindingElement(node)) {
    return Node.isObjectBindingPattern(node.getParent()) && node.getDotDotDotToken() === undefined
      ? getStaticKeyName(node.getPropertyNameNode() ?? node.getNameNode())
      : null;
  }
  return (Node.isShorthandPropertyAssignment(node) || Node.isPropertyAssignment(node)) &&
    isAssignmentTarget(node.getParent())
    ? getStaticKeyName(node.getNameNode())
    : null;
};
