import { Node, Project, ts, type ObjectLiteralExpression } from 'ts-morph';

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
  if (Node.isParenthesizedExpression(node) || Node.isSatisfiesExpression(node)) {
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
