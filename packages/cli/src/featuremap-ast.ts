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

export const extractStaticString = (node: Node | undefined): string | null => {
  if (!node) {
    return null;
  }
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    return node.getLiteralValue();
  }
  if (Node.isJsxExpression(node)) {
    return extractStaticString(node.getExpression());
  }
  return null;
};

export const extractStringArray = (node: Node | undefined): readonly string[] => {
  if (!node || !Node.isArrayLiteralExpression(node)) {
    return [];
  }
  return node.getElements().flatMap((element) => {
    const value = extractStaticString(element);
    return value !== null ? [value] : [];
  });
};

export const getObjectPropertyInitializer = (
  obj: ObjectLiteralExpression,
  name: string,
): Node | undefined => {
  const prop = obj.getProperty(name);
  return prop && Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
};
