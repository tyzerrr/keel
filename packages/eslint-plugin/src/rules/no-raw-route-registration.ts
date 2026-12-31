import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isApiProductionFile } from '../file-target.ts';
import { hasSpreadBefore } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import {
  isModuleExportReference,
  listPossibleInvocations,
  reachesOrigin,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  readTypeModulePath,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { ModulePath, TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const APP_FACTORY = 'createKeelApp';
const KEEL_RUNTIME_MODULE_PATTERN = /^@keel\/runtime(?:\/|$)/;
const APP_FACTORY_MODULES: ReadonlyMap<string, RegExp> = new Map([
  [APP_FACTORY, KEEL_RUNTIME_MODULE_PATTERN],
]);
const APP_CLASS_MODULES: ReadonlyMap<string, RegExp> = new Map([
  ['Hono', /^hono(?:\/|$)/],
  ['OpenAPIHono', /^@hono\/zod-openapi(?:\/|$)/],
]);
const APP_TYPE_MODULES: ReadonlyMap<string, RegExp> = new Map([
  ...APP_CLASS_MODULES,
  ['KeelApp', KEEL_RUNTIME_MODULE_PATTERN],
]);
const WRAPPER_TYPES: ReadonlySet<string> = new Set([
  'Awaited',
  'NonNullable',
  'Partial',
  'Promise',
  'Readonly',
  'Required',
]);

const ON_METHOD = 'on';
const MIDDLEWARE_METHOD = 'use';
const DOCUMENT_METHODS: ReadonlySet<string> = new Set(['doc', 'doc31']);
const ROUTE_METHODS: ReadonlySet<string> = new Set([
  'all',
  'basePath',
  'delete',
  'get',
  'mount',
  ON_METHOD,
  'options',
  'patch',
  'post',
  'put',
  'route',
]);
const REGISTRATION_METHODS: ReadonlySet<string> = new Set([
  ...ROUTE_METHODS,
  ...DOCUMENT_METHODS,
  MIDDLEWARE_METHOD,
]);
const ALLOWED_MEMBERS: ReadonlySet<string | null> = new Set(['openapi', 'fetch', 'request']);
const CHAINING_METHODS: ReadonlySet<string | null> = new Set([
  ...REGISTRATION_METHODS,
  'notFound',
  'onError',
  'openapi',
]);

const PATH_START_PATTERN = /^[/*]/;

const readMessageId = (
  name: string | null,
): 'rawRouteRegistration' | 'rawDocument' | 'rawMiddleware' | 'disallowedMember' => {
  if (name === MIDDLEWARE_METHOD) {
    return 'rawMiddleware';
  }
  if (name !== null && DOCUMENT_METHODS.has(name)) {
    return 'rawDocument';
  }
  return name !== null && ROUTE_METHODS.has(name) ? 'rawRouteRegistration' : 'disallowedMember';
};

const readMethodOwner = ({ node, path }: ValueOrigin): ValueOrigin => ({
  node,
  path: path.slice(0, -1),
});

const listMethodOrigins = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).filter(({ path }) => path.length > 0);

const listDefinitions = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly TSESLint.Scope.Definition[] =>
  ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [];

const VALUE_ONLY_DEFINITION_TYPES: ReadonlySet<TSESLint.Scope.Definition['type']> = new Set([
  TSESLint.Scope.DefinitionType.Variable,
  TSESLint.Scope.DefinitionType.Parameter,
  TSESLint.Scope.DefinitionType.FunctionName,
  TSESLint.Scope.DefinitionType.CatchClause,
  TSESLint.Scope.DefinitionType.ImplicitGlobalVariable,
]);

const listTypeDefinitions = (
  scope: TSESLint.Scope.Scope | null,
  name: string,
): readonly TSESLint.Scope.Definition[] => {
  if (scope === null) {
    return [];
  }
  const definitions = (scope.set.get(name)?.defs ?? []).filter(
    ({ type }) => !VALUE_ONLY_DEFINITION_TYPES.has(type),
  );
  return definitions.length > 0 ? definitions : listTypeDefinitions(scope.upper, name);
};

const isExportOf = (
  modulePath: ModulePath | null,
  modules: ReadonlyMap<string, RegExp>,
): boolean => {
  const [name, ...rest] = modulePath?.path ?? [];
  return (
    modulePath !== null &&
    typeof name === 'string' &&
    rest.length === 0 &&
    modules.get(name)?.test(modulePath.source) === true
  );
};

const isExportReference = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  modules: ReadonlyMap<string, RegExp>,
): boolean =>
  [...modules].some(([name, pattern]) =>
    isModuleExportReference(node, sourceCode, (source) => pattern.test(source), name),
  );

const isAppReturnType = (
  reference: TSESTree.TSTypeReference,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const [argument] = reference.typeArguments?.params ?? [];
  return (
    reference.typeName.type === AST_NODE_TYPES.Identifier &&
    reference.typeName.name === 'ReturnType' &&
    argument?.type === AST_NODE_TYPES.TSTypeQuery &&
    argument.exprName.type !== AST_NODE_TYPES.TSImportType &&
    isExportOf(readTypeModulePath(argument.exprName, sourceCode), APP_FACTORY_MODULES)
  );
};

const listReferencedTypes = (
  { typeName, typeArguments }: TSESTree.TSTypeReference,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly TSESTree.TypeNode[] => {
  if (typeName.type !== AST_NODE_TYPES.Identifier) {
    return [];
  }
  const definitions = listTypeDefinitions(sourceCode.getScope(typeName), typeName.name);
  if (definitions.length === 0) {
    return WRAPPER_TYPES.has(typeName.name) ? (typeArguments?.params ?? []) : [];
  }
  return definitions.flatMap(({ node }) => {
    if (node.type === AST_NODE_TYPES.TSTypeAliasDeclaration) {
      return [node.typeAnnotation];
    }
    return node.type === AST_NODE_TYPES.TSTypeParameter && node.constraint !== undefined
      ? [node.constraint]
      : [];
  });
};

const isAppType = (
  type: TSESTree.TypeNode,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  if (visited.has(type)) {
    return false;
  }
  const next = new Set([...visited, type]);
  if (type.type === AST_NODE_TYPES.TSUnionType || type.type === AST_NODE_TYPES.TSIntersectionType) {
    return type.types.some((member) => isAppType(member, path, sourceCode, next));
  }
  if (type.type === AST_NODE_TYPES.TSTypeLiteral) {
    const [key, ...rest] = path;
    return type.members.some(
      (member) =>
        member.type === AST_NODE_TYPES.TSPropertySignature &&
        member.typeAnnotation !== undefined &&
        member.key.type === AST_NODE_TYPES.Identifier &&
        member.key.name === key &&
        isAppType(member.typeAnnotation.typeAnnotation, rest, sourceCode, next),
    );
  }
  if (type.type !== AST_NODE_TYPES.TSTypeReference) {
    return false;
  }
  const isNamedApp =
    isExportOf(readTypeModulePath(type.typeName, sourceCode), APP_TYPE_MODULES) ||
    isAppReturnType(type, sourceCode);
  return (
    (path.length === 0 && isNamedApp) ||
    listReferencedTypes(type, sourceCode).some((inner) => isAppType(inner, path, sourceCode, next))
  );
};

const isAnnotatedApp = (
  target: TSESTree.Node,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (
    (target.type === AST_NODE_TYPES.Identifier || target.type === AST_NODE_TYPES.ObjectPattern) &&
    target.typeAnnotation !== undefined
  ) {
    return isAppType(target.typeAnnotation.typeAnnotation, path, sourceCode);
  }
  const { parent } = target;
  if (parent?.type === AST_NODE_TYPES.AssignmentPattern) {
    return isAnnotatedApp(parent, path, sourceCode);
  }
  return (
    parent?.type === AST_NODE_TYPES.Property &&
    isAnnotatedApp(
      parent.parent,
      [readResolvedPropertyKeyName(parent, sourceCode), ...path],
      sourceCode,
    )
  );
};

const isAppCreation = (node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean => {
  if (node.type === AST_NODE_TYPES.NewExpression) {
    return isExportReference(node.callee, sourceCode, APP_CLASS_MODULES);
  }
  return (
    node.type === AST_NODE_TYPES.CallExpression &&
    listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).some(
      ({ kind, callee }) =>
        kind !== 'bind' && isExportReference(callee, sourceCode, APP_FACTORY_MODULES),
    )
  );
};

const isAppSource = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return listDefinitions(node, sourceCode).some(({ name }) =>
      isAnnotatedApp(name, path, sourceCode),
    );
  }
  return node.type === AST_NODE_TYPES.ObjectPattern
    ? isAnnotatedApp(node, path, sourceCode)
    : path.length === 0 && isAppCreation(node, sourceCode);
};

const listChainOwners = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] =>
  node.type === AST_NODE_TYPES.CallExpression
    ? listPossibleInvocations(node, sourceCode, TRACE_OPTIONS)
        .filter(({ kind }) => kind !== 'bind')
        .flatMap(({ callee, thisArgument }) => {
          const owners = listMethodOrigins(callee, sourceCode)
            .filter(({ path }) => CHAINING_METHODS.has(path.at(-1) ?? null))
            .map(readMethodOwner);
          return owners.length === 0 || thisArgument === null
            ? owners
            : [...owners, ...traceOrigins(thisArgument, sourceCode, TRACE_OPTIONS)];
        })
    : [];

const isApp = (
  origins: readonly ValueOrigin[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  reachesOrigin(
    origins,
    (origin) => isAppSource(origin, sourceCode),
    (node) => listChainOwners(node, sourceCode),
  );

const listPathHeads = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] => {
  if (node.type === AST_NODE_TYPES.TemplateLiteral && node.quasis[0]?.value.cooked === '') {
    const [head] = node.expressions;
    return head === undefined ? [] : traceOrigins(head, sourceCode, TRACE_OPTIONS);
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return traceOrigins(node.left, sourceCode, TRACE_OPTIONS);
  }
  return node.type === AST_NODE_TYPES.ArrayExpression
    ? node.elements.flatMap((element) =>
        element === null ? [] : traceOrigins(element, sourceCode, TRACE_OPTIONS),
      )
    : [];
};

const isRoutePath = (
  argument: TSESTree.Node | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  argument !== undefined &&
  reachesOrigin(
    traceOrigins(argument, sourceCode, TRACE_OPTIONS),
    ({ node, path }) => {
      const head =
        node.type === AST_NODE_TYPES.TemplateLiteral
          ? node.quasis[0]?.value.cooked
          : readStaticString(node);
      return path.length === 0 && PATH_START_PATTERN.test(head ?? '');
    },
    (node) => listPathHeads(node, sourceCode),
  );

const isRegistrationShape = (
  name: string | null,
  args: Invocation['arguments'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const pathIndex = name === ON_METHOD ? 1 : 0;
  if (args === null || hasSpreadBefore(args, pathIndex + 1)) {
    return name !== null;
  }
  return args.length >= pathIndex + 2 && isRoutePath(args[pathIndex], sourceCode);
};

export const noRawRouteRegistrationRule = createRule<
  [],
  'rawRouteRegistration' | 'rawDocument' | 'rawMiddleware' | 'disallowedMember'
>({
  name: 'no-raw-route-registration',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow registering routes, middleware or OpenAPI documents directly on a Hono app in apps/api, because they bypass the per-route access declaration',
    },
    schema: [],
    messages: {
      rawRouteRegistration:
        'Hono のメソッドでルートを直接登録しないでください。認可の宣言（access）を通らず、featuremap.json と openapi.json にも出ません。@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義し、createKeelApp の routes に渡してください。',
      rawDocument:
        'OpenAPI 文書をアプリから配らないでください。認証なしで全エンドポイントが読めます。コミット済みの openapi.json を使ってください。',
      rawMiddleware:
        'app.use でミドルウェアを足さないでください。認可は @keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute の定義で宣言し、認証やエラー報告は createKeelApp のオプション（authenticate / reportInternalError）で渡してください。',
      disallowedMember:
        'アプリから使えるメンバーは openapi / fetch / request だけです（{{name}} は使えません）。ルートは @keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義して createKeelApp の routes に渡し、認証やエラー報告は createKeelApp のオプション（authenticate / reportInternalError）で渡してください。文書を読む処理は、@keel/runtime/http の関数へ app をそのまま渡してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isApiProductionFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const reportMember = (node: TSESTree.Node, name: string | null): void => {
      context.report({
        node,
        messageId: readMessageId(name),
        data: { name: name ?? '静的に決まらないキー' },
      });
    };

    const isReportedAccess = (origin: ValueOrigin): boolean =>
      !ALLOWED_MEMBERS.has(origin.path.at(-1) ?? null) &&
      isApp([readMethodOwner(origin)], sourceCode);

    const listRegistrationNames = ({
      kind,
      thisArgument,
      callee,
      arguments: args,
    }: Invocation): readonly (string | null)[] => {
      if (kind === 'bind') {
        return [];
      }
      const names = listMethodOrigins(callee, sourceCode)
        .map(({ path }) => path.at(-1) ?? null)
        .filter((name) => name === null || REGISTRATION_METHODS.has(name));
      const isCalledOnApp =
        names.length > 0 &&
        thisArgument !== null &&
        isApp(traceOrigins(thisArgument, sourceCode, TRACE_OPTIONS), sourceCode);
      return names.filter((name) => isCalledOnApp || isRegistrationShape(name, args, sourceCode));
    };

    return {
      MemberExpression(node) {
        const name = readResolvedMemberName(node, sourceCode);
        if (
          !ALLOWED_MEMBERS.has(name) &&
          isApp(traceOrigins(node.object, sourceCode, TRACE_OPTIONS), sourceCode)
        ) {
          reportMember(node, name);
        }
      },
      ObjectPattern(node) {
        if (
          !isApp(
            [{ node, path: [] }, ...traceBindingTarget(node, sourceCode, TRACE_OPTIONS)],
            sourceCode,
          )
        ) {
          return;
        }
        for (const property of node.properties) {
          const name =
            property.type === AST_NODE_TYPES.Property
              ? readResolvedPropertyKeyName(property, sourceCode)
              : null;
          if (!ALLOWED_MEMBERS.has(name)) {
            reportMember(property, name);
          }
        }
      },
      'ObjectExpression > SpreadElement'(node: TSESTree.SpreadElement) {
        if (isApp(traceOrigins(node.argument, sourceCode, TRACE_OPTIONS), sourceCode)) {
          reportMember(node, null);
        }
      },
      CallExpression(node) {
        const invocations = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS);
        const isReported = invocations.some(({ callee }) =>
          listMethodOrigins(callee, sourceCode).some(isReportedAccess),
        );
        const [name] = isReported ? [] : invocations.flatMap(listRegistrationNames);
        if (name !== undefined) {
          context.report({ node, messageId: readMessageId(name ?? 'route') });
        }
      },
    };
  },
});
