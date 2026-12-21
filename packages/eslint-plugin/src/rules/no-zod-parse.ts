import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/;

const CONSTRUCTOR_NAME_PATTERN = /^new[A-Z]/;

const GLOBAL_PARSE_OWNERS: ReadonlySet<string> = new Set(['JSON', 'URL', 'Date']);

const PATH_MODULES: ReadonlySet<string> = new Set(['node:path', 'path']);

const PATH_PLATFORM_PROPERTIES: ReadonlySet<string> = new Set(['posix', 'win32']);

const isRequireOfPathModule = (node: TSESTree.Expression | null): boolean =>
  node?.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'require' &&
  node.arguments.length === 1 &&
  PATH_MODULES.has(readStaticString(node.arguments[0]) ?? '');

const isPathModuleDefinition = (definition: TSESLint.Scope.Definition): boolean => {
  const node = definition.node;
  if (
    node.type === AST_NODE_TYPES.ImportDefaultSpecifier ||
    node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
    node.type === AST_NODE_TYPES.ImportSpecifier
  ) {
    return PATH_MODULES.has(readStaticString(node.parent.source) ?? '');
  }
  return (
    node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.id.type === AST_NODE_TYPES.Identifier &&
    isRequireOfPathModule(node.init)
  );
};

const isUnshadowedRequire = (scope: TSESLint.Scope.Scope): boolean =>
  (ASTUtils.findVariable(scope, 'require')?.defs.length ?? 0) === 0;

const isBuiltinParseOwner = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  if (node.type === AST_NODE_TYPES.CallExpression) {
    return isRequireOfPathModule(node) && isUnshadowedRequire(scope);
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, node.name);
    const definitions = variable?.defs ?? [];
    if (GLOBAL_PARSE_OWNERS.has(node.name) && definitions.length === 0) {
      return true;
    }
    return definitions.length > 0 && definitions.every(isPathModuleDefinition);
  }
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    PATH_PLATFORM_PROPERTIES.has(readMemberPropertyName(node) ?? '') &&
    isBuiltinParseOwner(node.object, scope)
  );
};

const isStaticLiteral = (node: TSESTree.Node | null): boolean => {
  if (!node) {
    return false;
  }
  if (node.type === AST_NODE_TYPES.Literal) {
    return !('regex' in node);
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    return node.expressions.length === 0;
  }
  if (node.type === AST_NODE_TYPES.UnaryExpression) {
    return (
      (node.operator === '-' || node.operator === '+') &&
      node.argument.type === AST_NODE_TYPES.Literal &&
      (typeof node.argument.value === 'number' || typeof node.argument.value === 'bigint')
    );
  }
  if (node.type === AST_NODE_TYPES.ArrayExpression) {
    return node.elements.every(isStaticLiteral);
  }
  if (node.type === AST_NODE_TYPES.ObjectExpression) {
    return node.properties.every(
      (property) =>
        property.type === AST_NODE_TYPES.Property &&
        property.kind === 'init' &&
        !property.computed &&
        !property.method &&
        !property.shorthand &&
        isStaticLiteral(property.value),
    );
  }
  return false;
};

const isFunctionBoundary = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionDeclaration;

const isTopLevelConstDeclaration = (declaration: TSESTree.VariableDeclaration): boolean =>
  declaration.kind === 'const' &&
  (declaration.parent.type === AST_NODE_TYPES.Program ||
    (declaration.parent.type === AST_NODE_TYPES.ExportNamedDeclaration &&
      declaration.parent.parent.type === AST_NODE_TYPES.Program));

const isInTopLevelConstInit = (child: TSESTree.Node, node: TSESTree.Node | undefined): boolean => {
  if (!node || node.type === AST_NODE_TYPES.Program || isFunctionBoundary(node)) {
    return false;
  }
  if (node.type === AST_NODE_TYPES.VariableDeclarator) {
    return node.init === child && isTopLevelConstDeclaration(node.parent);
  }
  return isInTopLevelConstInit(node, node.parent);
};

const findNearestFunction = (node: TSESTree.Node | undefined): TSESTree.Node | undefined =>
  !node || node.type === AST_NODE_TYPES.Program || isFunctionBoundary(node)
    ? node
    : findNearestFunction(node.parent);

const isConstructorFunction = (node: TSESTree.Node | undefined): boolean => {
  if (node?.type === AST_NODE_TYPES.FunctionDeclaration) {
    return !node.async && CONSTRUCTOR_NAME_PATTERN.test(node.id?.name ?? '');
  }
  if (
    (node?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
      node?.type !== AST_NODE_TYPES.FunctionExpression) ||
    node.async
  ) {
    return false;
  }
  const value = node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ? node.parent : node;
  return (
    value.parent.type === AST_NODE_TYPES.VariableDeclarator &&
    value.parent.init === value &&
    value.parent.id.type === AST_NODE_TYPES.Identifier &&
    CONSTRUCTOR_NAME_PATTERN.test(value.parent.id.name)
  );
};

const isAllowedParseCall = (member: TSESTree.MemberExpression): boolean => {
  const call = member.parent;
  if (
    member.computed ||
    member.optional ||
    call.type !== AST_NODE_TYPES.CallExpression ||
    call.callee !== member ||
    call.optional ||
    call.arguments.length !== 1
  ) {
    return false;
  }
  const argument = call.arguments[0];
  if (!argument || argument.type === AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  return (
    (isStaticLiteral(argument) && isInTopLevelConstInit(call, call.parent)) ||
    isConstructorFunction(findNearestFunction(call.parent))
  );
};

const readPatternPropertyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

export const noZodParseRule = createRule({
  name: 'no-zod-parse',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow throwing Zod .parse / .parseAsync except static top-level constants and newXxx brand constructors',
    },
    schema: [],
    messages: {
      noZodParse:
        'Zod の .parse(...) は検証失敗時に例外を投げるため禁止です。外部入力は validateZodSchema(schema, value) または .safeParse(...) で Result として扱ってください。失敗しないブランド値の生成は async でない newXxx 関数の直下、または静的リテラルを渡すトップレベル const でのみ .parse を使えます。',
      noZodParseAsync:
        'Zod の .parseAsync(...) は検証失敗時に reject されるため禁止です。.safeParseAsync(...) の結果を Result に変換して扱ってください。',
      noUnboundZodParse:
        'Zod の parse をメソッド呼び出し以外の形 (変数への代入・分割代入・call / apply / bind) で使うことは禁止です。validateZodSchema(schema, value) または .safeParse(...) を使ってください。',
    },
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }

    return {
      MemberExpression(node) {
        const propertyName = readMemberPropertyName(node);
        if (propertyName !== 'parse' && propertyName !== 'parseAsync') {
          return;
        }
        if (isBuiltinParseOwner(node.object, context.sourceCode.getScope(node))) {
          return;
        }
        if (propertyName === 'parseAsync') {
          context.report({ node, messageId: 'noZodParseAsync' });
          return;
        }
        if (node.parent.type !== AST_NODE_TYPES.CallExpression || node.parent.callee !== node) {
          context.report({ node, messageId: 'noUnboundZodParse' });
          return;
        }
        if (!isAllowedParseCall(node)) {
          context.report({ node: node.parent, messageId: 'noZodParse' });
        }
      },
      'ObjectPattern > Property'(node: TSESTree.Property) {
        const propertyName = readPatternPropertyName(node);
        if (propertyName !== 'parse' && propertyName !== 'parseAsync') {
          return;
        }
        const pattern = node.parent;
        const declarator = pattern.parent;
        if (
          declarator?.type === AST_NODE_TYPES.VariableDeclarator &&
          declarator.id === pattern &&
          declarator.init &&
          isBuiltinParseOwner(declarator.init, context.sourceCode.getScope(declarator))
        ) {
          return;
        }
        context.report({
          node,
          messageId: propertyName === 'parseAsync' ? 'noZodParseAsync' : 'noUnboundZodParse',
        });
      },
    };
  },
});
