import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { climbWrappers } from '../expression.ts';
import { isTestFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import {
  reachesOrigin,
  readModuleExport,
  readTypeModulePath,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const TYPESCRIPT_FILE_PATTERN = /\.(?:tsx?|[cm]ts)$/;

const PARSE_NAME_PATTERN = /^parse[A-Z]/;

const NEW_NAME_PATTERN = /^new[A-Z]/;

const NEVERTHROW_MODULE = 'neverthrow';

const RESULT_TYPE_NAMES: ReadonlySet<string | null | undefined> = new Set([
  'Result',
  'ResultAsync',
]);

const RESULT_FACTORY_NAMES: ReadonlySet<string> = new Set([
  'ok',
  'err',
  'okAsync',
  'errAsync',
  'validateZodSchema',
]);

const KEEL_RUNTIME_MODULE = '@keel/runtime';

const RESULT_STATIC_FACTORIES: ReadonlySet<string> = new Set([
  'Result.fromThrowable',
  'ResultAsync.fromPromise',
  'ResultAsync.fromSafePromise',
  'ResultAsync.fromThrowable',
]);

const MODULE_FACTORY_NAMES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [NEVERTHROW_MODULE, new Set(['ok', 'err', 'okAsync', 'errAsync', ...RESULT_STATIC_FACTORIES])],
  [KEEL_RUNTIME_MODULE, new Set(['validateZodSchema'])],
]);

const RESULT_CHAIN_METHODS: ReadonlySet<string | null | undefined> = new Set([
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

const isNeverthrowResultType = (
  typeNode: TSESTree.TypeNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (typeNode.type !== AST_NODE_TYPES.TSTypeReference) {
    return false;
  }
  const { typeName } = typeNode;
  if (
    typeName.type === AST_NODE_TYPES.Identifier &&
    (ASTUtils.findVariable(sourceCode.getScope(typeName), typeName)?.defs ?? []).length === 0
  ) {
    return RESULT_TYPE_NAMES.has(typeName.name);
  }
  const modulePath = readTypeModulePath(typeName, sourceCode);
  return (
    modulePath?.source === NEVERTHROW_MODULE &&
    modulePath.path.length === 1 &&
    RESULT_TYPE_NAMES.has(modulePath.path[0])
  );
};

const referencesResultType = (
  typeNode: TSESTree.TypeNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (
    typeNode.type === AST_NODE_TYPES.TSUnionType ||
    typeNode.type === AST_NODE_TYPES.TSIntersectionType
  ) {
    return typeNode.types.some((member) => referencesResultType(member, sourceCode));
  }
  if (
    typeNode.type === AST_NODE_TYPES.TSTypeReference &&
    typeNode.typeName.type === AST_NODE_TYPES.Identifier &&
    typeNode.typeName.name === 'Promise' &&
    (ASTUtils.findVariable(sourceCode.getScope(typeNode), typeNode.typeName)?.defs.length ?? 0) ===
      0
  ) {
    return (typeNode.typeArguments?.params ?? []).some((param) =>
      referencesResultType(param, sourceCode),
    );
  }
  return isNeverthrowResultType(typeNode, sourceCode);
};

const isModuleFactory = (origin: ValueOrigin): boolean => {
  const moduleExport = readModuleExport(origin);
  if (moduleExport === null) {
    return false;
  }
  const path = [moduleExport.name, ...moduleExport.path];
  const exported = path[0] === 'default' ? path.slice(1) : path;
  return MODULE_FACTORY_NAMES.get(moduleExport.source)?.has(exported.join('.')) === true;
};

const isFactoryOrigin = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const { node, path } = origin;
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return isModuleFactory(origin);
  }
  if (path.length > 0) {
    return RESULT_STATIC_FACTORIES.has([node.name, ...path].join('.'));
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [];
  return definitions.length === 0 && RESULT_FACTORY_NAMES.has(node.name);
};

const readCallOrigins = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] => {
  const invocation = node.type === AST_NODE_TYPES.CallExpression ? readInvocation(node) : null;
  return invocation === null || invocation.kind === 'bind'
    ? []
    : traceOrigins(invocation.callee, sourceCode, TRACE_OPTIONS);
};

const returnsFactoryResult = (
  result: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  reachesOrigin(
    traceOrigins(result, sourceCode, TRACE_OPTIONS),
    ({ node, path }) =>
      path.length === 0 &&
      readCallOrigins(node, sourceCode).some((origin) => isFactoryOrigin(origin, sourceCode)),
    (node) =>
      readCallOrigins(node, sourceCode).flatMap((origin) => {
        if (origin.path.length === 0) {
          return [origin];
        }
        return RESULT_CHAIN_METHODS.has(origin.path.at(-1))
          ? [{ node: origin.node, path: origin.path.slice(0, -1) }]
          : [];
      }),
  );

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
  const holder = climbWrappers(fn, { branches: true });
  const declarator = holder.parent;
  if (declarator?.type !== AST_NODE_TYPES.VariableDeclarator || declarator.init !== holder) {
    return null;
  }
  return readDeclaratorReturnType(declarator);
};

const findAnnotatedDeclarator = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.VariableDeclarator | null => {
  if (path.length > 0 || node.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [];
  const declarators = definitions.flatMap((definition) =>
    definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
    readDeclaratorReturnType(definition.node) !== null
      ? [definition.node]
      : [],
  );
  return declarators[0] ?? null;
};

const findDeclaredFunction = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | null => {
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [];
  return (
    definitions.find((definition) => definition.type === TSESLint.Scope.DefinitionType.FunctionName)
      ?.node ?? null
  );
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
    if (isTestFile(context.filename) && TYPESCRIPT_FILE_PATTERN.test(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const allowedNames: ReadonlySet<string> = new Set(options.allow ?? []);

    const readViolation = (
      name: string,
      returnType: TSESTree.TypeNode | null,
      results: readonly TSESTree.Node[],
    ): 'parseMustReturnResult' | 'newMustNotReturnResult' | null => {
      if (PARSE_NAME_PATTERN.test(name)) {
        return returnType === null || !isNeverthrowResultType(returnType, sourceCode)
          ? 'parseMustReturnResult'
          : null;
      }
      const returnsResult =
        returnType === null
          ? results.some((result) => returnsFactoryResult(result, sourceCode))
          : referencesResultType(returnType, sourceCode);
      return NEW_NAME_PATTERN.test(name) && returnsResult ? 'newMustNotReturnResult' : null;
    };

    const readNodeViolation = (
      name: string,
      node: TSESTree.Node,
    ): ReturnType<typeof readViolation> => {
      if (
        node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        node.type === AST_NODE_TYPES.FunctionExpression ||
        node.type === AST_NODE_TYPES.FunctionDeclaration ||
        node.type === AST_NODE_TYPES.TSDeclareFunction
      ) {
        return readViolation(name, readDeclaredReturnType(node), readFunctionResults(node));
      }
      return node.type === AST_NODE_TYPES.VariableDeclarator
        ? readViolation(name, readDeclaratorReturnType(node), [])
        : null;
    };

    const listExportedNodes = (identifier: TSESTree.Identifier): readonly TSESTree.Node[] => {
      const origins = traceOrigins(identifier, sourceCode, TRACE_OPTIONS);
      const annotated = origins.flatMap((origin) => {
        const declarator = findAnnotatedDeclarator(origin, sourceCode);
        return declarator === null ? [] : [declarator];
      });
      const declaredAsResult = annotated.filter((declarator) => {
        const returnType = readDeclaratorReturnType(declarator);
        return returnType !== null && isNeverthrowResultType(returnType, sourceCode);
      });
      const hiddenByAnnotation = new Set(
        declaredAsResult.flatMap(({ id }) =>
          traceBindingTarget(id, sourceCode, TRACE_OPTIONS).map(({ node }) => node),
        ),
      );
      const functions = origins.flatMap(({ node, path }) => {
        if (path.length > 0 || hiddenByAnnotation.has(node)) {
          return [];
        }
        const declared =
          node.type === AST_NODE_TYPES.Identifier ? findDeclaredFunction(node, sourceCode) : node;
        return declared === null ? [] : [declared];
      });
      return [...annotated, ...functions];
    };

    const checkExport = (
      name: string,
      nodes: readonly TSESTree.Node[],
      reportNode: TSESTree.Node,
    ): void => {
      if (allowedNames.has(name)) {
        return;
      }
      const messageId = nodes
        .map((node) => readNodeViolation(name, node))
        .find((violation) => violation !== null);
      if (messageId) {
        context.report({ node: reportNode, messageId, data: { name } });
      }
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
          checkExport(declaration.id.name, [declaration], declaration.id);
        }
        if (declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const declarator of declaration.declarations) {
            if (declarator.id.type === AST_NODE_TYPES.Identifier) {
              checkExport(declarator.id.name, listExportedNodes(declarator.id), declarator.id);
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
          checkExport(
            specifier.exported.name,
            listExportedNodes(specifier.local),
            specifier.exported,
          );
        }
      },
    };
  },
});
