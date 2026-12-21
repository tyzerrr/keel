import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/;

const PARSE_NAME_PATTERN = /^parse[A-Z]/;

const NEW_NAME_PATTERN = /^new[A-Z]/;

const NEVERTHROW_MODULE = 'neverthrow';

const RESULT_TYPE_NAMES: ReadonlySet<string> = new Set(['Result', 'ResultAsync']);

const RESULT_FACTORY_NAMES: ReadonlySet<string> = new Set([
  'ok',
  'err',
  'okAsync',
  'errAsync',
  'validateZodSchema',
]);

const KEEL_RUNTIME_MODULE = '@keel/runtime';

const NO_FACTORY_NAMES: ReadonlySet<string> = new Set();

const MODULE_FACTORY_NAMES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [NEVERTHROW_MODULE, new Set(['ok', 'err', 'okAsync', 'errAsync'])],
  [KEEL_RUNTIME_MODULE, new Set(['validateZodSchema'])],
]);

const RESULT_STATIC_FACTORIES: ReadonlySet<string> = new Set([
  'Result.fromThrowable',
  'ResultAsync.fromPromise',
  'ResultAsync.fromSafePromise',
  'ResultAsync.fromThrowable',
]);

const RESULT_CHAIN_METHODS: ReadonlySet<string> = new Set([
  'map',
  'mapErr',
  'andThen',
  'orElse',
  'asyncAndThen',
  'asyncMap',
  'andTee',
  'orTee',
  'andThrough',
]);

const MAX_ALIAS_DEPTH = 5;

const readImportSource = (definition: TSESLint.Scope.Definition): string | null =>
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration
    ? definition.parent.source.value
    : null;

const isNeverthrowResultImport = (definition: TSESLint.Scope.Definition): boolean => {
  const node = definition.node;
  if (node.type !== AST_NODE_TYPES.ImportSpecifier) {
    return false;
  }
  const importedName =
    node.imported.type === AST_NODE_TYPES.Identifier ? node.imported.name : node.imported.value;
  return readImportSource(definition) === NEVERTHROW_MODULE && RESULT_TYPE_NAMES.has(importedName);
};

const isNeverthrowNamespaceImport = (definition: TSESLint.Scope.Definition): boolean =>
  (definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
    definition.node.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
  readImportSource(definition) === NEVERTHROW_MODULE;

const isNeverthrowResultType = (
  typeNode: TSESTree.TypeNode,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (typeNode.type !== AST_NODE_TYPES.TSTypeReference) {
    return false;
  }
  const typeName = typeNode.typeName;
  if (typeName.type === AST_NODE_TYPES.Identifier) {
    const definitions = ASTUtils.findVariable(scope, typeName)?.defs ?? [];
    if (definitions.length === 0) {
      return RESULT_TYPE_NAMES.has(typeName.name);
    }
    return definitions.every(isNeverthrowResultImport);
  }
  if (
    typeName.type !== AST_NODE_TYPES.TSQualifiedName ||
    !RESULT_TYPE_NAMES.has(typeName.right.name) ||
    typeName.left.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const namespaceDefinitions = ASTUtils.findVariable(scope, typeName.left)?.defs ?? [];
  return namespaceDefinitions.length > 0 && namespaceDefinitions.every(isNeverthrowNamespaceImport);
};

const referencesResultType = (
  typeNode: TSESTree.TypeNode,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (
    typeNode.type === AST_NODE_TYPES.TSUnionType ||
    typeNode.type === AST_NODE_TYPES.TSIntersectionType
  ) {
    return typeNode.types.some((member) => referencesResultType(member, scope));
  }
  if (
    typeNode.type === AST_NODE_TYPES.TSTypeReference &&
    typeNode.typeName.type === AST_NODE_TYPES.Identifier &&
    typeNode.typeName.name === 'Promise' &&
    (ASTUtils.findVariable(scope, typeNode.typeName)?.defs.length ?? 0) === 0
  ) {
    return (typeNode.typeArguments?.params ?? []).some((param) =>
      referencesResultType(param, scope),
    );
  }
  return isNeverthrowResultType(typeNode, scope);
};

const readFactoryNames = (source: string | null): ReadonlySet<string> =>
  MODULE_FACTORY_NAMES.get(source ?? '') ?? NO_FACTORY_NAMES;

const readRequireSource = (node: TSESTree.Expression | null): string | null =>
  node?.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'require' &&
  node.arguments.length === 1
    ? readStaticString(node.arguments[0])
    : null;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const isFactoryDefinition = (definition: TSESLint.Scope.Definition, localName: string): boolean => {
  const node = definition.node;
  if (node.type === AST_NODE_TYPES.ImportSpecifier) {
    const importedName =
      node.imported.type === AST_NODE_TYPES.Identifier ? node.imported.name : node.imported.value;
    return readFactoryNames(readImportSource(definition)).has(importedName);
  }
  if (
    node.type !== AST_NODE_TYPES.VariableDeclarator ||
    node.id.type !== AST_NODE_TYPES.ObjectPattern
  ) {
    return false;
  }
  const factoryNames = readFactoryNames(readRequireSource(node.init));
  return node.id.properties.some((property) => {
    if (property.type !== AST_NODE_TYPES.Property) {
      return false;
    }
    const value =
      property.value.type === AST_NODE_TYPES.AssignmentPattern
        ? property.value.left
        : property.value;
    return (
      value.type === AST_NODE_TYPES.Identifier &&
      value.name === localName &&
      factoryNames.has(readPatternKeyName(property) ?? '')
    );
  });
};

const readNamespaceSource = (definition: TSESLint.Scope.Definition): string | null => {
  const node = definition.node;
  if (
    node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
    node.type === AST_NODE_TYPES.ImportDefaultSpecifier
  ) {
    return readImportSource(definition);
  }
  return node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.id.type === AST_NODE_TYPES.Identifier
    ? readRequireSource(node.init)
    : null;
};

const isFactoryCallee = (callee: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const definitions = ASTUtils.findVariable(scope, callee)?.defs ?? [];
    return definitions.length === 0
      ? RESULT_FACTORY_NAMES.has(callee.name)
      : definitions.some((definition) => isFactoryDefinition(definition, callee.name));
  }
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    callee.object.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const propertyName = readMemberPropertyName(callee) ?? '';
  const namespaceDefinitions = ASTUtils.findVariable(scope, callee.object)?.defs ?? [];
  return namespaceDefinitions.some((definition) =>
    readFactoryNames(readNamespaceSource(definition)).has(propertyName),
  );
};

const readStaticCalleeName = (callee: TSESTree.MemberExpression): string | null => {
  const propertyName = readMemberPropertyName(callee);
  return callee.object.type === AST_NODE_TYPES.Identifier && propertyName !== null
    ? `${callee.object.name}.${propertyName}`
    : null;
};

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.ChainExpression ||
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression
    ? unwrapExpression(node.expression)
    : node;

const isResultFactoryCall = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      isResultFactoryCall(target.consequent, sourceCode) ||
      isResultFactoryCall(target.alternate, sourceCode)
    );
  }
  if (target.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const callee = unwrapExpression(target.callee);
  if (callee.type === AST_NODE_TYPES.CallExpression) {
    return isResultFactoryCall(callee, sourceCode);
  }
  if (isFactoryCallee(callee, sourceCode.getScope(target))) {
    return true;
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  if (RESULT_STATIC_FACTORIES.has(readStaticCalleeName(callee) ?? '')) {
    return true;
  }
  return (
    RESULT_CHAIN_METHODS.has(readMemberPropertyName(callee) ?? '') &&
    isResultFactoryCall(callee.object, sourceCode)
  );
};

const collectReturnArguments = (
  statement: TSESTree.Statement | null | undefined,
): readonly TSESTree.Expression[] => {
  if (!statement) {
    return [];
  }
  switch (statement.type) {
    case AST_NODE_TYPES.ReturnStatement:
      return statement.argument === null ? [] : [statement.argument];
    case AST_NODE_TYPES.BlockStatement:
      return statement.body.flatMap(collectReturnArguments);
    case AST_NODE_TYPES.IfStatement:
      return [
        ...collectReturnArguments(statement.consequent),
        ...collectReturnArguments(statement.alternate),
      ];
    case AST_NODE_TYPES.SwitchStatement:
      return statement.cases.flatMap((switchCase) =>
        switchCase.consequent.flatMap(collectReturnArguments),
      );
    case AST_NODE_TYPES.TryStatement:
      return [
        ...collectReturnArguments(statement.block),
        ...collectReturnArguments(statement.handler?.body),
        ...collectReturnArguments(statement.finalizer),
      ];
    default:
      return [];
  }
};

const readFunctionResults = (
  fn:
    | TSESTree.ArrowFunctionExpression
    | TSESTree.FunctionExpression
    | TSESTree.FunctionDeclaration
    | TSESTree.TSDeclareFunction,
): readonly TSESTree.Node[] => {
  if (fn.body === undefined || fn.body === null) {
    return [];
  }
  return fn.body.type === AST_NODE_TYPES.BlockStatement
    ? collectReturnArguments(fn.body)
    : [fn.body];
};

const readDeclaratorReturnType = (
  declarator: TSESTree.VariableDeclarator,
): TSESTree.TypeNode | null => {
  const declaredType = declarator.id.typeAnnotation?.typeAnnotation;
  return declaredType?.type === AST_NODE_TYPES.TSFunctionType
    ? (declaredType.returnType?.typeAnnotation ?? null)
    : null;
};

const readDeclaredReturnType = (
  fn:
    | TSESTree.ArrowFunctionExpression
    | TSESTree.FunctionExpression
    | TSESTree.FunctionDeclaration
    | TSESTree.TSDeclareFunction,
): TSESTree.TypeNode | null => {
  if (fn.returnType) {
    return fn.returnType.typeAnnotation;
  }
  const holder = fn.parent?.type === AST_NODE_TYPES.TSSatisfiesExpression ? fn.parent : fn;
  const declarator = holder.parent;
  if (declarator?.type !== AST_NODE_TYPES.VariableDeclarator || declarator.init !== holder) {
    return null;
  }
  return readDeclaratorReturnType(declarator);
};

export const parseReturnsResultRule = createRule<
  [{ readonly allow?: readonly 'parseApiError'[] }],
  'parseMustReturnResult' | 'newMustNotReturnResult'
>({
  name: 'parse-returns-result',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require exported parseXxx functions to declare a Result / ResultAsync return type and forbid exported newXxx functions from returning Result',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string', enum: ['parseApiError'] },
            uniqueItems: true,
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      parseMustReturnResult:
        '"{{name}}" のような parseXxx は検証を伴い失敗しうる生成関数です。戻り値の型を neverthrow の Result<T, E> または ResultAsync<T, E> と明示的に注釈し、失敗を型で呼び出し側へ伝えてください (Promise<T>・T・T | undefined・注釈なしは不可)。失敗しない値の生成であれば newXxx に改名してください。',
      newMustNotReturnResult:
        '"{{name}}" のような newXxx は失敗しない値の生成関数のため、Result / ResultAsync を返してはいけません。検証を伴い失敗しうる生成であれば parseXxx に改名して Result / ResultAsync を返すか、検証済みの値を受け取って失敗しない生成に分離してください。',
    },
  },
  create(context, [options]) {
    if (TEST_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }

    const allowedNames: ReadonlySet<string> = new Set(options.allow ?? []);

    const resolveFunction = (
      node: TSESTree.Node | null | undefined,
      depth: number,
    ):
      | TSESTree.ArrowFunctionExpression
      | TSESTree.FunctionExpression
      | TSESTree.FunctionDeclaration
      | TSESTree.TSDeclareFunction
      | null => {
      if (!node) {
        return null;
      }
      if (
        node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        node.type === AST_NODE_TYPES.FunctionExpression ||
        node.type === AST_NODE_TYPES.FunctionDeclaration ||
        node.type === AST_NODE_TYPES.TSDeclareFunction
      ) {
        return node;
      }
      if (node.type === AST_NODE_TYPES.TSSatisfiesExpression) {
        return resolveFunction(node.expression, depth);
      }
      if (node.type !== AST_NODE_TYPES.Identifier || depth >= MAX_ALIAS_DEPTH) {
        return null;
      }
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), node);
      for (const definition of variable?.defs ?? []) {
        const resolved =
          definition.node.type === AST_NODE_TYPES.VariableDeclarator
            ? resolveFunction(definition.node.init, depth + 1)
            : resolveFunction(definition.node, depth + 1);
        if (resolved !== null) {
          return resolved;
        }
      }
      return null;
    };

    const checkReturn = (
      name: string,
      returnType: TSESTree.TypeNode | null,
      results: readonly TSESTree.Node[],
      scope: TSESLint.Scope.Scope,
      reportNode: TSESTree.Node,
    ): void => {
      if (allowedNames.has(name)) {
        return;
      }
      if (PARSE_NAME_PATTERN.test(name)) {
        if (returnType === null || !isNeverthrowResultType(returnType, scope)) {
          context.report({ node: reportNode, messageId: 'parseMustReturnResult', data: { name } });
        }
        return;
      }
      if (!NEW_NAME_PATTERN.test(name)) {
        return;
      }
      const returnsResult =
        returnType === null
          ? results.some((result) => isResultFactoryCall(result, context.sourceCode))
          : referencesResultType(returnType, scope);
      if (returnsResult) {
        context.report({ node: reportNode, messageId: 'newMustNotReturnResult', data: { name } });
      }
    };

    const checkFunction = (
      name: string,
      fn:
        | TSESTree.ArrowFunctionExpression
        | TSESTree.FunctionExpression
        | TSESTree.FunctionDeclaration
        | TSESTree.TSDeclareFunction
        | null,
      reportNode: TSESTree.Node,
    ): void => {
      if (fn === null) {
        return;
      }
      checkReturn(
        name,
        readDeclaredReturnType(fn),
        readFunctionResults(fn),
        context.sourceCode.getScope(fn),
        reportNode,
      );
    };

    const checkDeclarator = (
      name: string,
      declarator: TSESTree.VariableDeclarator,
      reportNode: TSESTree.Node,
    ): void => {
      const annotatedReturnType = readDeclaratorReturnType(declarator);
      if (annotatedReturnType === null) {
        checkFunction(name, resolveFunction(declarator.init, 0), reportNode);
        return;
      }
      checkReturn(
        name,
        annotatedReturnType,
        [],
        context.sourceCode.getScope(declarator),
        reportNode,
      );
    };

    const readLocalDeclarator = (
      local: TSESTree.Identifier,
    ): TSESTree.VariableDeclarator | null => {
      const definitions =
        ASTUtils.findVariable(context.sourceCode.getScope(local), local)?.defs ?? [];
      const [declarator] = definitions.flatMap((definition) =>
        definition.node.type === AST_NODE_TYPES.VariableDeclarator ? [definition.node] : [],
      );
      return declarator ?? null;
    };

    return {
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        const declaration = node.declaration;
        if (
          (declaration?.type === AST_NODE_TYPES.FunctionDeclaration ||
            declaration?.type === AST_NODE_TYPES.TSDeclareFunction) &&
          declaration.id
        ) {
          checkFunction(declaration.id.name, declaration, declaration.id);
        }
        if (declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const declarator of declaration.declarations) {
            if (declarator.id.type === AST_NODE_TYPES.Identifier) {
              checkDeclarator(declarator.id.name, declarator, declarator.id);
            }
          }
        }
        if (node.source !== null) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.exportKind === 'type' ||
            specifier.local.type !== AST_NODE_TYPES.Identifier ||
            specifier.exported.type !== AST_NODE_TYPES.Identifier
          ) {
            continue;
          }
          const localDeclarator = readLocalDeclarator(specifier.local);
          if (localDeclarator === null) {
            checkFunction(
              specifier.exported.name,
              resolveFunction(specifier.local, 0),
              specifier.exported,
            );
          } else {
            checkDeclarator(specifier.exported.name, localDeclarator, specifier.exported);
          }
        }
      },
    };
  },
});
