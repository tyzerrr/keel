import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findObjectProperty, readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { traceBindingTarget, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };
const UTILITY_WRAPPERS: ReadonlySet<string> = new Set(['Readonly', 'Partial', 'Required']);

const isStaticStringLiteralKey = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node, { wrappers: 'checked' });
  return target.type === AST_NODE_TYPES.Literal && typeof target.value === 'string';
};

const isPureWriteOrDelete = (member: TSESTree.MemberExpression): boolean => {
  const outermost = climbWrappers(member);
  const { parent } = outermost;
  if (!parent) {
    return false;
  }
  if (
    parent.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.operator === '=' &&
    parent.left === outermost
  ) {
    return true;
  }
  if (
    parent.type === AST_NODE_TYPES.UnaryExpression &&
    parent.operator === 'delete' &&
    parent.argument === outermost
  ) {
    return true;
  }
  return (
    (parent.type === AST_NODE_TYPES.ForInStatement ||
      parent.type === AST_NODE_TYPES.ForOfStatement) &&
    parent.left === outermost
  );
};

const isStaticKeyOnlyObject = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  return (
    target.type === AST_NODE_TYPES.ObjectExpression &&
    target.properties.length > 0 &&
    target.properties.every(
      (property) =>
        property.type === AST_NODE_TYPES.Property && readPropertyKeyName(property) !== null,
    )
  );
};

const resolveStaticObjectAtPath = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
): TSESTree.ObjectExpression | null => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.ObjectExpression) {
    return null;
  }
  if (path.length === 0) {
    return isStaticKeyOnlyObject(target) ? target : null;
  }
  const [key, ...rest] = path;
  if (key === undefined) {
    return null;
  }
  if (key === null) {
    return (
      target.properties
        .flatMap((property) =>
          property.type === AST_NODE_TYPES.Property
            ? [resolveStaticObjectAtPath(property.value, rest)]
            : [],
        )
        .find((found) => found !== null) ?? null
    );
  }
  const property = findObjectProperty(target, key);
  return property === undefined ? null : resolveStaticObjectAtPath(property.value, rest);
};

const findLocalTypeDef = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.TSTypeAliasDeclaration | TSESTree.TSInterfaceDeclaration | null => {
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [];
  const typeDef = definitions.find(
    (definition) =>
      definition.type === TSESLint.Scope.DefinitionType.Type &&
      (definition.node.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
        definition.node.type === AST_NODE_TYPES.TSInterfaceDeclaration),
  );
  if (
    typeDef?.node.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
    typeDef?.node.type === AST_NODE_TYPES.TSInterfaceDeclaration
  ) {
    return typeDef.node;
  }
  return null;
};

const buildTypeParamMap = (
  declarationParams: readonly TSESTree.TSTypeParameter[] | undefined,
  suppliedArgs: readonly TSESTree.TypeNode[] | undefined,
  outerParams: ReadonlyMap<string, TSESTree.TypeNode>,
): ReadonlyMap<string, TSESTree.TypeNode> => {
  const entries = (declarationParams ?? []).flatMap((param, index) => {
    const rawArg = suppliedArgs?.[index] ?? param.default;
    if (rawArg === undefined) {
      return [];
    }
    const resolved =
      rawArg.type === AST_NODE_TYPES.TSTypeReference &&
      rawArg.typeName.type === AST_NODE_TYPES.Identifier &&
      outerParams.has(rawArg.typeName.name)
        ? (outerParams.get(rawArg.typeName.name) ?? rawArg)
        : rawArg;
    return [[param.name.name, resolved] as const];
  });
  return new Map(entries);
};

const readSignatureKeyName = (key: TSESTree.PropertyName, computed: boolean): string | null => {
  if (computed) {
    const target = unwrapExpression(key, { wrappers: 'checked' });
    return target.type === AST_NODE_TYPES.Literal && typeof target.value === 'string'
      ? target.value
      : null;
  }
  if (key.type === AST_NODE_TYPES.Identifier) {
    return key.name;
  }
  return key.type === AST_NODE_TYPES.Literal ? String(key.value) : null;
};

const readPropertyType = (
  members: readonly TSESTree.TypeElement[],
  key: string,
): TSESTree.TypeNode | null => {
  for (const member of members) {
    if (
      member.type === AST_NODE_TYPES.TSPropertySignature &&
      readSignatureKeyName(member.key, member.computed) === key
    ) {
      return member.typeAnnotation?.typeAnnotation ?? null;
    }
  }
  return null;
};

const isWideStringKeyType = (
  typeNode: TSESTree.TypeNode | null | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
  typeParams: ReadonlyMap<string, TSESTree.TypeNode>,
  visited: ReadonlySet<TSESTree.Node>,
): boolean => {
  if (!typeNode || visited.has(typeNode)) {
    return false;
  }
  const nextVisited = new Set([...visited, typeNode]);
  switch (typeNode.type) {
    case AST_NODE_TYPES.TSStringKeyword:
      return true;
    case AST_NODE_TYPES.TSUnionType:
      return typeNode.types.some((member) =>
        isWideStringKeyType(member, sourceCode, typeParams, nextVisited),
      );
    case AST_NODE_TYPES.TSTypeReference: {
      if (typeNode.typeName.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const substituted = typeParams.get(typeNode.typeName.name);
      if (substituted !== undefined) {
        return isWideStringKeyType(substituted, sourceCode, new Map(), nextVisited);
      }
      const localDef = findLocalTypeDef(typeNode.typeName, sourceCode);
      if (localDef?.type === AST_NODE_TYPES.TSTypeAliasDeclaration) {
        const nextParams = buildTypeParamMap(
          localDef.typeParameters?.params,
          typeNode.typeArguments?.params,
          typeParams,
        );
        return isWideStringKeyType(localDef.typeAnnotation, sourceCode, nextParams, nextVisited);
      }
      return false;
    }
    default:
      return false;
  }
};

const hasWideIndexSignature = (
  members: readonly TSESTree.TypeElement[],
  sourceCode: Readonly<TSESLint.SourceCode>,
  typeParams: ReadonlyMap<string, TSESTree.TypeNode>,
  visited: ReadonlySet<TSESTree.Node>,
): boolean =>
  members.some((member) => {
    if (member.type !== AST_NODE_TYPES.TSIndexSignature) {
      return false;
    }
    const [param] = member.parameters;
    const keyType =
      param?.type === AST_NODE_TYPES.Identifier ? param.typeAnnotation?.typeAnnotation : undefined;
    return isWideStringKeyType(keyType, sourceCode, typeParams, visited);
  });

const readIndexSignatureValueTypes = (
  members: readonly TSESTree.TypeElement[],
): readonly TSESTree.TypeNode[] =>
  members.flatMap((member) =>
    member.type === AST_NODE_TYPES.TSIndexSignature && member.typeAnnotation
      ? [member.typeAnnotation.typeAnnotation]
      : [],
  );

const isWideRecordMembersAtPath = (
  members: readonly TSESTree.TypeElement[],
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
  typeParams: ReadonlyMap<string, TSESTree.TypeNode>,
  visited: ReadonlySet<TSESTree.Node>,
): boolean => {
  if (path.length === 0) {
    return hasWideIndexSignature(members, sourceCode, typeParams, visited);
  }
  const [key, ...rest] = path;
  if (key === undefined) {
    return false;
  }
  if (key === null) {
    return members.some((member) =>
      member.type === AST_NODE_TYPES.TSPropertySignature ||
      member.type === AST_NODE_TYPES.TSIndexSignature
        ? isWideRecordTypeAtPath(
            member.typeAnnotation?.typeAnnotation,
            rest,
            sourceCode,
            typeParams,
            visited,
          )
        : false,
    );
  }
  const propType = readPropertyType(members, key);
  if (propType !== null) {
    return isWideRecordTypeAtPath(propType, rest, sourceCode, typeParams, visited);
  }
  return readIndexSignatureValueTypes(members).some((valueType) =>
    isWideRecordTypeAtPath(valueType, rest, sourceCode, typeParams, visited),
  );
};

const isWideRecordTypeAtPath = (
  typeNode: TSESTree.TypeNode | null | undefined,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
  typeParams: ReadonlyMap<string, TSESTree.TypeNode> = new Map(),
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  if (!typeNode || visited.has(typeNode)) {
    return false;
  }
  const nextVisited = new Set([...visited, typeNode]);
  switch (typeNode.type) {
    case AST_NODE_TYPES.TSUnionType:
    case AST_NODE_TYPES.TSIntersectionType:
      return typeNode.types.some((member) =>
        isWideRecordTypeAtPath(member, path, sourceCode, typeParams, nextVisited),
      );
    case AST_NODE_TYPES.TSTypeLiteral:
      return isWideRecordMembersAtPath(typeNode.members, path, sourceCode, typeParams, nextVisited);
    case AST_NODE_TYPES.TSMappedType: {
      if (path.length === 0) {
        const keyType = typeNode.nameType ?? typeNode.constraint;
        return isWideStringKeyType(keyType, sourceCode, typeParams, nextVisited);
      }
      const [, ...rest] = path;
      return isWideRecordTypeAtPath(
        typeNode.typeAnnotation,
        rest,
        sourceCode,
        typeParams,
        nextVisited,
      );
    }
    case AST_NODE_TYPES.TSTypeReference: {
      if (typeNode.typeName.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const substituted = typeParams.get(typeNode.typeName.name);
      if (substituted !== undefined) {
        return isWideRecordTypeAtPath(substituted, path, sourceCode, new Map(), nextVisited);
      }
      const localDef = findLocalTypeDef(typeNode.typeName, sourceCode);
      if (localDef === null) {
        if (UTILITY_WRAPPERS.has(typeNode.typeName.name)) {
          return isWideRecordTypeAtPath(
            typeNode.typeArguments?.params[0],
            path,
            sourceCode,
            typeParams,
            nextVisited,
          );
        }
        if (typeNode.typeName.name === 'Record') {
          const [keyType, valueType] = typeNode.typeArguments?.params ?? [];
          if (path.length === 0) {
            return isWideStringKeyType(keyType, sourceCode, typeParams, nextVisited);
          }
          const [, ...rest] = path;
          return isWideRecordTypeAtPath(valueType, rest, sourceCode, typeParams, nextVisited);
        }
        return false;
      }
      const nextParams = buildTypeParamMap(
        localDef.typeParameters?.params,
        typeNode.typeArguments?.params,
        typeParams,
      );
      if (localDef.type === AST_NODE_TYPES.TSTypeAliasDeclaration) {
        return isWideRecordTypeAtPath(
          localDef.typeAnnotation,
          path,
          sourceCode,
          nextParams,
          nextVisited,
        );
      }
      if (
        isWideRecordMembersAtPath(localDef.body.body, path, sourceCode, nextParams, nextVisited)
      ) {
        return true;
      }
      return localDef.extends.some((clause) => {
        if (clause.expression.type !== AST_NODE_TYPES.Identifier) {
          return false;
        }
        const parentDef = findLocalTypeDef(clause.expression, sourceCode);
        if (parentDef?.type !== AST_NODE_TYPES.TSInterfaceDeclaration) {
          return false;
        }
        const parentParams = buildTypeParamMap(
          parentDef.typeParameters?.params,
          clause.typeArguments?.params,
          nextParams,
        );
        return isWideRecordMembersAtPath(
          parentDef.body.body,
          path,
          sourceCode,
          parentParams,
          nextVisited,
        );
      });
    }
    default:
      return false;
  }
};

const hasWideRecordWrapperDown = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  switch (node.type) {
    case AST_NODE_TYPES.TSSatisfiesExpression:
      return hasWideRecordWrapperDown(node.expression, path, sourceCode);
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSTypeAssertion:
      return (
        isWideRecordTypeAtPath(node.typeAnnotation, path, sourceCode) ||
        hasWideRecordWrapperDown(node.expression, path, sourceCode)
      );
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.ChainExpression:
    case AST_NODE_TYPES.TSInstantiationExpression:
      return hasWideRecordWrapperDown(node.expression, path, sourceCode);
    case AST_NODE_TYPES.SequenceExpression: {
      const last = node.expressions.at(-1);
      return last !== undefined && hasWideRecordWrapperDown(last, path, sourceCode);
    }
    default:
      return false;
  }
};

const hasWideRecordWrapperUp = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const { parent } = node;
  if (!parent) {
    return false;
  }
  if (
    (parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    parent.expression === node
  ) {
    return (
      (parent.type !== AST_NODE_TYPES.TSSatisfiesExpression &&
        isWideRecordTypeAtPath(parent.typeAnnotation, path, sourceCode)) ||
      hasWideRecordWrapperUp(parent, path, sourceCode)
    );
  }
  if (
    (parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      parent.type === AST_NODE_TYPES.ChainExpression ||
      parent.type === AST_NODE_TYPES.TSInstantiationExpression) &&
    parent.expression === node
  ) {
    return hasWideRecordWrapperUp(parent, path, sourceCode);
  }
  if (parent.type === AST_NODE_TYPES.SequenceExpression && parent.expressions.at(-1) === node) {
    return hasWideRecordWrapperUp(parent, path, sourceCode);
  }
  return false;
};

const isWideStaticRecordOrigin = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (
    node.type === AST_NODE_TYPES.ObjectExpression &&
    path.length === 0 &&
    isStaticKeyOnlyObject(node) &&
    hasWideRecordWrapperUp(node, [], sourceCode)
  ) {
    return true;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [];
  return definitions.some((definition) => {
    if (
      definition.type !== TSESLint.Scope.DefinitionType.Variable ||
      definition.parent.kind !== 'const' ||
      definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
      definition.node.id !== definition.name ||
      definition.node.init === null
    ) {
      return false;
    }
    if (resolveStaticObjectAtPath(definition.node.init, path) === null) {
      return false;
    }
    return (
      isWideRecordTypeAtPath(definition.name.typeAnnotation?.typeAnnotation, path, sourceCode) ||
      hasWideRecordWrapperDown(definition.node.init, path, sourceCode)
    );
  });
};

export const noWideRecordLookupRule = createRule<[], 'noWideRecordLookup'>({
  name: 'no-wide-record-lookup',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow dynamic key lookups on const static-key object literals widened to Record<string, T> or string index signatures',
    },
    schema: [],
    messages: {
      noWideRecordLookup:
        '対応表のキーを string に広げると、ユニオン型にケースが増えても追加漏れがコンパイルエラーになりません。as const satisfies Readonly<Record<キーのユニオン型, T>> を使ってください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const { sourceCode } = context;

    return {
      MemberExpression(node) {
        if (
          !node.computed ||
          isStaticStringLiteralKey(node.property) ||
          isPureWriteOrDelete(node)
        ) {
          return;
        }
        const origins = traceOrigins(node.object, sourceCode, TRACE_OPTIONS);
        if (origins.some((origin) => isWideStaticRecordOrigin(origin, sourceCode))) {
          context.report({ node, messageId: 'noWideRecordLookup' });
        }
      },
      'ObjectPattern > Property[computed=true]'(node: TSESTree.Property) {
        if (isStaticStringLiteralKey(node.key)) {
          return;
        }
        const pattern = node.parent;
        if (pattern.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        const origins = traceBindingTarget(pattern, sourceCode, TRACE_OPTIONS);
        if (origins.some((origin) => isWideStaticRecordOrigin(origin, sourceCode))) {
          context.report({ node, messageId: 'noWideRecordLookup' });
        }
      },
    };
  },
});
