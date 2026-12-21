import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const ZOD_MODULES: ReadonlySet<string> = new Set(['zod', 'zod/v4', 'zod/v3', '@hono/zod-openapi']);

const ZOD_NAMESPACE_EXPORT = 'z';

const STRING_FACTORY = 'string';

const TRIM_METHOD = 'trim';

const TRANSFORM_METHODS: ReadonlySet<string> = new Set(['transform', 'overwrite']);

const TERMINAL_SCHEMA_METHODS: ReadonlySet<string> = new Set([
  'parse',
  'parseAsync',
  'safeParse',
  'safeParseAsync',
  'spa',
  'decode',
  'decodeAsync',
  'safeDecode',
  'safeDecodeAsync',
  'encode',
  'encodeAsync',
  'safeEncode',
  'safeEncodeAsync',
  'toString',
  'valueOf',
]);

const MAX_CHAIN_DEPTH = 64;

const STRING_FORMAT_FACTORIES: ReadonlySet<string> = new Set([
  'email',
  'url',
  'uuid',
  'guid',
  'cuid',
  'cuid2',
  'ulid',
  'nanoid',
  'jwt',
  'base64',
  'base64url',
  'emoji',
  'e164',
  'ipv4',
  'ipv6',
  'cidrv4',
  'cidrv6',
]);

const ISO_FORMAT_FACTORIES: ReadonlySet<string> = new Set(['datetime', 'date', 'time', 'duration']);

const VALIDATION_METHODS: ReadonlySet<string> = new Set([
  ...STRING_FORMAT_FACTORIES,
  ...ISO_FORMAT_FACTORIES,
  'min',
  'max',
  'length',
  'nonempty',
  'regex',
  'includes',
  'startsWith',
  'endsWith',
  'ip',
  'cidr',
  'lowercase',
  'uppercase',
  'refine',
  'superRefine',
  'check',
]);

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const findDefinition = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): TSESLint.Scope.Definition | undefined =>
  ASTUtils.findVariable(scope, identifier)?.defs.find(
    (definition) => definition.type === 'Variable' || definition.type === 'ImportBinding',
  );

const isZodImportSpecifier = (node: TSESTree.ImportClause): boolean =>
  ZOD_MODULES.has(node.parent.source?.value ?? '');

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const readFunctionResult = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): TSESTree.Node | null => {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return fn.body;
  }
  const [statement] = fn.body.body;
  return fn.body.body.length === 1 && statement?.type === AST_NODE_TYPES.ReturnStatement
    ? statement.argument
    : null;
};

const readParameterChainHasTrim = (
  node: TSESTree.Node,
  parameterName: string,
  depth: number,
): { readonly rooted: boolean; readonly hasTrim: boolean } => {
  if (depth > MAX_CHAIN_DEPTH) {
    return { rooted: false, hasTrim: false };
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return { rooted: target.name === parameterName, hasTrim: false };
  }
  if (
    target.type !== AST_NODE_TYPES.CallExpression ||
    target.callee.type !== AST_NODE_TYPES.MemberExpression
  ) {
    return { rooted: false, hasTrim: false };
  }
  const inner = readParameterChainHasTrim(target.callee.object, parameterName, depth + 1);
  if (!inner.rooted) {
    return inner;
  }
  const isTrim =
    readMemberPropertyName(target.callee) === TRIM_METHOD && target.arguments.length === 0;
  return { rooted: true, hasTrim: inner.hasTrim || isTrim };
};

const isTrimCallback = (node: TSESTree.CallExpressionArgument | undefined): boolean => {
  if (
    node?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
    node?.type !== AST_NODE_TYPES.FunctionExpression
  ) {
    return false;
  }
  const parameter = node.params[0];
  const result = readFunctionResult(node);
  if (parameter?.type !== AST_NODE_TYPES.Identifier || !result) {
    return false;
  }
  return readParameterChainHasTrim(result, parameter.name, 0).hasTrim;
};

const isTrimmingCall = (call: TSESTree.CallExpression, methodName: string): boolean =>
  methodName === TRIM_METHOD ||
  (TRANSFORM_METHODS.has(methodName) && isTrimCallback(call.arguments[0]));

export const noZodTrimAfterCheckRule = createRule({
  name: 'no-zod-trim-after-check',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow trimming a Zod string schema after validation checks such as .min() or .email()',
    },
    schema: [],
    messages: {
      noTrimAfterCheck:
        "z.string() のチェーンで検証メソッド .{{check}}() の後に trim しているため、前後の空白を含んだ値のまま検証されます (例: '  ' が .min(1) を通過し、trim 後に空文字になる)。.trim() は検証より前に置き、z.string().trim().{{check}}(...) のように書いてください。",
    },
  },
  create(context) {
    const getScope = (node: TSESTree.Node): TSESLint.Scope.Scope =>
      context.sourceCode.getScope(node);

    const isZodModuleObject = (identifier: TSESTree.Identifier): boolean => {
      const definitionNode = findDefinition(identifier, getScope(identifier))?.node;
      return (
        (definitionNode?.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
          definitionNode?.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
        isZodImportSpecifier(definitionNode)
      );
    };

    const isZodNamespace = (node: TSESTree.Node): boolean => {
      if (node.type === AST_NODE_TYPES.MemberExpression) {
        return (
          readMemberPropertyName(node) === ZOD_NAMESPACE_EXPORT &&
          node.object.type === AST_NODE_TYPES.Identifier &&
          isZodModuleObject(node.object)
        );
      }
      if (node.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const definitionNode = findDefinition(node, getScope(node))?.node;
      if (definitionNode?.type === AST_NODE_TYPES.ImportSpecifier) {
        return (
          isZodImportSpecifier(definitionNode) &&
          readImportedName(definitionNode) === ZOD_NAMESPACE_EXPORT
        );
      }
      return isZodModuleObject(node);
    };

    const isZodSubNamespace = (node: TSESTree.Node, exportName: 'coerce' | 'iso'): boolean => {
      if (node.type === AST_NODE_TYPES.MemberExpression) {
        return readMemberPropertyName(node) === exportName && isZodNamespace(node.object);
      }
      if (node.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const definitionNode = findDefinition(node, getScope(node))?.node;
      return (
        definitionNode?.type === AST_NODE_TYPES.ImportSpecifier &&
        isZodImportSpecifier(definitionNode) &&
        readImportedName(definitionNode) === exportName
      );
    };

    const readZodStringFactory = (
      callee: TSESTree.Expression,
    ): { readonly kind: 'string' } | { readonly kind: 'format'; readonly check: string } | null => {
      if (callee.type === AST_NODE_TYPES.MemberExpression) {
        const propertyName = readMemberPropertyName(callee);
        if (propertyName === null) {
          return null;
        }
        if (isZodNamespace(callee.object)) {
          if (propertyName === STRING_FACTORY) {
            return { kind: 'string' };
          }
          return STRING_FORMAT_FACTORIES.has(propertyName)
            ? { kind: 'format', check: propertyName }
            : null;
        }
        if (propertyName === STRING_FACTORY && isZodSubNamespace(callee.object, 'coerce')) {
          return { kind: 'string' };
        }
        if (ISO_FORMAT_FACTORIES.has(propertyName) && isZodSubNamespace(callee.object, 'iso')) {
          return { kind: 'format', check: propertyName };
        }
        return null;
      }
      if (callee.type !== AST_NODE_TYPES.Identifier) {
        return null;
      }
      const definitionNode = findDefinition(callee, getScope(callee))?.node;
      if (
        definitionNode?.type !== AST_NODE_TYPES.ImportSpecifier ||
        !isZodImportSpecifier(definitionNode)
      ) {
        return null;
      }
      const importedName = readImportedName(definitionNode);
      if (importedName === STRING_FACTORY) {
        return { kind: 'string' };
      }
      return STRING_FORMAT_FACTORIES.has(importedName)
        ? { kind: 'format', check: importedName }
        : null;
    };

    const readConstInit = (identifier: TSESTree.Identifier): TSESTree.Expression | null => {
      const definition = findDefinition(identifier, getScope(identifier));
      const declarator = definition?.node;
      if (
        definition?.type !== 'Variable' ||
        declarator?.type !== AST_NODE_TYPES.VariableDeclarator ||
        declarator.parent.kind !== 'const' ||
        declarator.id.type !== AST_NODE_TYPES.Identifier
      ) {
        return null;
      }
      return declarator.init;
    };

    const readStringChainMethods = (
      node: TSESTree.Node,
      depth: number,
    ): readonly string[] | null => {
      if (depth > MAX_CHAIN_DEPTH) {
        return null;
      }
      const target = unwrapExpression(node);
      if (target.type === AST_NODE_TYPES.Identifier) {
        const init = readConstInit(target);
        return init ? readStringChainMethods(init, depth + 1) : null;
      }
      if (target.type !== AST_NODE_TYPES.CallExpression) {
        return null;
      }
      const factory = readZodStringFactory(target.callee);
      if (factory !== null) {
        return factory.kind === 'string' ? [] : [factory.check];
      }
      if (target.callee.type !== AST_NODE_TYPES.MemberExpression) {
        return null;
      }
      const methodName = readMemberPropertyName(target.callee);
      if (methodName === null || TERMINAL_SCHEMA_METHODS.has(methodName)) {
        return null;
      }
      const receiverMethods = readStringChainMethods(target.callee.object, depth + 1);
      return receiverMethods ? [...receiverMethods, methodName] : null;
    };

    return {
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const methodName = readMemberPropertyName(node.callee);
        if (methodName === null || !isTrimmingCall(node, methodName)) {
          return;
        }
        const check = readStringChainMethods(node.callee.object, 0)?.find((method) =>
          VALIDATION_METHODS.has(method),
        );
        if (check !== undefined) {
          context.report({ node, messageId: 'noTrimAfterCheck', data: { check } });
        }
      },
    };
  },
});
