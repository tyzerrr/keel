import ts from 'typescript';

const WILDCARD = '*';
const QUANTIFIER = /^(?:[?*+]|\{\d+(?:,\d*)?\})\??/u;
const GROUP_PREFIX = /^\((?:\?(?:[:=!]|<[=!]|<\w+>))?/u;
const ANY_TEXT = /^(?:\[(?:\\.|[^\]\\])*\]|\$\d|\\\w|\.)/u;
const DIRECTORY_NAME = /^[\w.@-]+$/u;
const FILE_NAME = /^.+\.\w+$/u;
const BRACES = /^(.*?)\{([^{}]*)\}(.*)$/u;

const quantify = ([texts, rest]: readonly [readonly string[], string]): readonly [
  readonly string[],
  string,
] => {
  const [quantifier = ''] = QUANTIFIER.exec(rest) ?? [];
  const optional = /^[?*]|^\{0/u.test(quantifier) ? [''] : [];
  const repeated = /^[*+{]/u.test(quantifier) ? WILDCARD : '';
  return [
    [...optional, ...texts.map((text) => `${text}${repeated}`)],
    rest.slice(quantifier.length),
  ];
};

const expandAtom = (source: string): readonly [readonly string[], string] => {
  const [group] = GROUP_PREFIX.exec(source) ?? [];
  if (group !== undefined) {
    const [texts, rest] = expandAlternatives(source.slice(group.length));
    return [texts, rest.slice(1)];
  }
  const [anyText] = ANY_TEXT.exec(source) ?? [];
  if (anyText !== undefined) {
    return [[WILDCARD], source.slice(anyText.length)];
  }
  if (source.startsWith('\\')) {
    return [[source.slice(1, 2)], source.slice(2)];
  }
  return [[source.slice(0, 1).replace(/[$^]/u, '')], source.slice(1)];
};

const expandSequence = (source: string): readonly [readonly string[], string] => {
  if (source === '' || /^[|)]/u.test(source)) {
    return [[''], source];
  }
  const [heads, afterHead] = quantify(expandAtom(source));
  const [tails, rest] = expandSequence(afterHead);
  return [[...new Set(heads.flatMap((head) => tails.map((tail) => `${head}${tail}`)))], rest];
};

const expandAlternatives = (source: string): readonly [readonly string[], string] => {
  const [texts, rest] = expandSequence(source);
  if (!rest.startsWith('|')) {
    return [texts, rest];
  }
  const [others, afterOthers] = expandAlternatives(rest.slice(1));
  return [[...texts, ...others], afterOthers];
};

const listParentNames = (path: string): readonly string[] =>
  path
    .split('/')
    .slice(0, -1)
    .filter((name) => DIRECTORY_NAME.test(name) && !/^\.+$/u.test(name));

export const listNamesInRegExp = (source: string): readonly string[] =>
  expandAlternatives(source)[0].flatMap(listParentNames);

const expandBraces = (glob: string): readonly string[] => {
  const [, before = '', braced, after = ''] = BRACES.exec(glob) ?? [];
  return braced === undefined
    ? [glob]
    : braced.split(',').flatMap((text) => expandBraces(`${before}${text}${after}`));
};

export const listNamesInGlob = (glob: string): readonly string[] => [
  ...new Set(
    expandBraces(glob.replace(/^!/u, '')).flatMap((path) =>
      listParentNames(FILE_NAME.test(path) || path.endsWith('/') ? path : `${path}/`),
    ),
  ),
];

export const listExtensionsInGlob = (glob: string): readonly string[] => {
  const [, braced, plain] = /\.(?:\{([\w,]+)\}|(\w+))$/u.exec(glob) ?? [];
  const isHiddenDirectory = /(?:^|[/!])\.\w+$/u.test(glob);
  return isHiddenDirectory ? [] : (braced?.split(',') ?? (plain === undefined ? [] : [plain]));
};

const listNodes = (sourceText: string): readonly ts.Node[] => {
  const sourceFile = ts.createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true);
  const collect = (node: ts.Node): readonly ts.Node[] => [
    node,
    ...node.getChildren(sourceFile).flatMap(collect),
  ];
  return collect(sourceFile);
};

export const listNamesInRuleSource = (sourceText: string): readonly string[] =>
  listNodes(sourceText).flatMap((node) => {
    if (ts.isRegularExpressionLiteral(node)) {
      return listNamesInRegExp(node.text.slice(1, node.text.lastIndexOf('/')));
    }
    return ts.isStringLiteral(node) && /^[\w.-]+\/(?:[\w.-]+\/)*$/u.test(node.text)
      ? listParentNames(node.text)
      : [];
  });

const listTopLevelDeclarations = (sourceText: string): readonly ts.VariableDeclaration[] =>
  ts
    .createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true)
    .statements.filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations]);

const readElementText = (element: ts.Expression): string =>
  ts.isStringLiteral(element) ? element.text : element.getText();

export const listTextsInConstant = ({
  sourceText,
  name,
}: {
  readonly sourceText: string;
  readonly name: string;
}): readonly string[] => {
  const initializer = listTopLevelDeclarations(sourceText).find(
    (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name,
  )?.initializer;
  if (initializer === undefined) {
    return [`${name} がありません`];
  }
  return ts.isArrayLiteralExpression(initializer)
    ? initializer.elements.map(readElementText)
    : [initializer.getText()];
};

export const listNamesInConstants = (
  sourceText: string,
  ignoredConstants: readonly string[],
): readonly string[] =>
  listTopLevelDeclarations(sourceText)
    .filter(({ name }) => ts.isIdentifier(name) && !ignoredConstants.includes(name.text))
    .flatMap(({ initializer }) => {
      if (initializer === undefined) {
        return [];
      }
      const literals = ts.isArrayLiteralExpression(initializer)
        ? [...initializer.elements]
        : [initializer];
      return literals.filter(ts.isStringLiteral).map(({ text }) => text);
    })
    .filter((text) => DIRECTORY_NAME.test(text) && !FILE_NAME.test(text));
