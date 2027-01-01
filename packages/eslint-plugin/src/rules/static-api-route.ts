import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  readImportedName,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import {
  isModuleExportReference,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
} from '../origin.ts';

const KEEL_HTTP_MODULE = '@keel/runtime/http';
const KEEL_PUBLIC_ROUTE = 'keelPublicRoute';
const ROUTE_FACTORIES: ReadonlySet<string> = new Set([
  KEEL_PUBLIC_ROUTE,
  'keelRoute',
  'keelMutationRoute',
]);

const HTTP_METHODS: ReadonlySet<string> = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'trace',
]);

const unwrapCheckedExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null =>
  unwrapExpression(node, { wrappers: 'checked' });

const readUnwrappedStaticString = (node: TSESTree.Node | null | undefined): string | null =>
  readStaticString(unwrapCheckedExpression(node));

const isNonEmptyStaticString = (node: TSESTree.Node | null | undefined): boolean =>
  (readUnwrappedStaticString(node)?.trim().length ?? 0) > 0;

const isRouteFactoryExport = (
  node: TSESTree.Node,
  factoryName: string,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  isModuleExportReference(node, sourceCode, (source) => source === KEEL_HTTP_MODULE, factoryName);

const findDefinitionNode = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined =>
  ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs[0]?.node;

const isForeignImportBinding = (
  node: TSESTree.Node | null,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (node?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const declaration = findDefinitionNode(node, sourceCode)?.parent;
  return (
    declaration?.type === AST_NODE_TYPES.ImportDeclaration &&
    declaration.source.value !== KEEL_HTTP_MODULE
  );
};

const readRouteFactoryName = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  const definitionNode = findDefinitionNode(identifier, sourceCode);
  if (definitionNode === undefined) {
    return ROUTE_FACTORIES.has(identifier.name) ? identifier.name : null;
  }
  if (definitionNode.type !== AST_NODE_TYPES.ImportSpecifier) {
    return null;
  }
  const importedName = readImportedName(definitionNode);
  return ROUTE_FACTORIES.has(importedName) &&
    isRouteFactoryExport(identifier, importedName, sourceCode)
    ? importedName
    : null;
};

const findPatternSource = (pattern: TSESTree.Node): TSESTree.Node | null => {
  const { parent } = pattern;
  switch (parent?.type) {
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.init;
    case AST_NODE_TYPES.AssignmentExpression:
      return parent.left === pattern ? parent.right : null;
    case AST_NODE_TYPES.Property:
    case AST_NODE_TYPES.ObjectPattern:
    case AST_NODE_TYPES.ArrayPattern:
      return findPatternSource(parent);
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.left === pattern ? findPatternSource(parent) : null;
    default:
      return null;
  }
};

const isReferenceOnlyPosition = (node: TSESTree.Node): boolean =>
  node.parent?.type === AST_NODE_TYPES.ExportSpecifier ||
  node.parent?.type === AST_NODE_TYPES.TSTypeQuery ||
  node.parent?.type === AST_NODE_TYPES.TSQualifiedName;

const findDirectCall = (reference: TSESTree.Node, name: string): TSESTree.CallExpression | null => {
  const { parent } = reference;
  const isStaticReference =
    reference.type !== AST_NODE_TYPES.MemberExpression ||
    readMemberPropertyName(reference) === name;
  return isStaticReference &&
    parent?.type === AST_NODE_TYPES.CallExpression &&
    parent.callee === reference
    ? parent
    : null;
};

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method;

const hasDynamicRouteMember = (routeObject: TSESTree.ObjectExpression): boolean =>
  routeObject.properties.some(
    (property) => property.type === AST_NODE_TYPES.SpreadElement || property.computed,
  );

const isStaticMethod = (property: TSESTree.Property | undefined): boolean => {
  if (!property || !isPlainProperty(property)) {
    return false;
  }
  return HTTP_METHODS.has(readUnwrappedStaticString(property.value)?.toLowerCase() ?? '');
};

const isStaticPath = (property: TSESTree.Property | undefined): boolean =>
  property !== undefined && isPlainProperty(property) && isNonEmptyStaticString(property.value);

const isStaticRolesArray = (node: TSESTree.Node | null | undefined): boolean => {
  const array = unwrapCheckedExpression(node);
  return (
    array?.type === AST_NODE_TYPES.ArrayExpression &&
    array.elements.length > 0 &&
    array.elements.every(
      (element) =>
        element !== null &&
        element.type !== AST_NODE_TYPES.SpreadElement &&
        isNonEmptyStaticString(element),
    )
  );
};

const isPlainRolesProperty = (property: TSESTree.Property | undefined): boolean =>
  property !== undefined && isPlainProperty(property) && isStaticRolesArray(property.value);

export const staticApiRouteRule = createRule({
  name: 'static-api-route',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require keelPublicRoute / keelRoute / keelMutationRoute definitions to be statically analyzable by keel featuremap',
    },
    schema: [],
    messages: {
      invalidRouteConfig:
        "{{name}} の第 1 引数は keel featuremap が静的に解析できるよう、変数や関数呼び出しを介さずオブジェクトリテラルを直接渡してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      dynamicRouteConfig:
        "{{name}} の設定オブジェクトではスプレッド構文 (...base) や計算プロパティ名 ([key] / ['method']) を使わず、通常のキーで書いてください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      invalidMethod:
        "{{name}} の method は HTTP メソッド ('get' / 'post' / 'put' / 'patch' / 'delete' / 'options' / 'head' / 'trace') の文字列リテラルを通常のプロパティとして直接指定してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      invalidPath:
        "{{name}} の path は空でない文字列リテラルを通常のプロパティとして直接指定してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      invalidAccess:
        "{{name}} の access は空でない文字列リテラルの配列リテラルを通常のプロパティとして直接指定してください (定数参照・スプレッド・空配列・省略記法は不可)。例: {{name}}({ method: 'get', path: '/api/invoices', access: ['admin'], ... })",
      aliasedReference:
        "{{name}} を変数へ代入・分割代入したり、別の値や bind / call / apply を介して呼び出したりすると keel featuremap が API ルートとロールを追跡できなくなるため禁止です。import した {{name}} を直接呼び出してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
    },
  },
  create(context) {
    const { sourceCode } = context;

    const checkRoute = (call: TSESTree.CallExpression, name: string): void => {
      const data = { name };
      const routeObject = unwrapCheckedExpression(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        context.report({ node: call, messageId: 'invalidRouteConfig', data });
        return;
      }
      if (hasDynamicRouteMember(routeObject)) {
        context.report({ node: routeObject, messageId: 'dynamicRouteConfig', data });
        return;
      }
      const methodProperty = findObjectProperty(routeObject, 'method');
      if (!isStaticMethod(methodProperty)) {
        context.report({ node: methodProperty ?? routeObject, messageId: 'invalidMethod', data });
      }
      const pathProperty = findObjectProperty(routeObject, 'path');
      if (!isStaticPath(pathProperty)) {
        context.report({ node: pathProperty ?? routeObject, messageId: 'invalidPath', data });
      }
      const accessProperty = findObjectProperty(routeObject, 'access');
      if (name !== KEEL_PUBLIC_ROUTE && !isPlainRolesProperty(accessProperty)) {
        context.report({ node: accessProperty ?? routeObject, messageId: 'invalidAccess', data });
      }
    };

    const reportAlias = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'aliasedReference', data: { name } });
    };

    const checkRouteReference = (reference: TSESTree.Node, name: string): void => {
      if (isReferenceOnlyPosition(reference)) {
        return;
      }
      const call = findDirectCall(reference, name);
      if (call === null) {
        reportAlias(reference, name);
        return;
      }
      checkRoute(call, name);
    };

    return {
      Program() {
        const references =
          sourceCode.scopeManager?.scopes.flatMap((scope) => scope.references) ?? [];
        for (const reference of references) {
          const { identifier } = reference;
          if (identifier.type !== AST_NODE_TYPES.Identifier) {
            continue;
          }
          const name = readRouteFactoryName(identifier, sourceCode);
          if (name !== null) {
            checkRouteReference(identifier, name);
          }
        }
      },
      MemberExpression(node) {
        const name = readResolvedMemberName(node, sourceCode);
        if (
          name !== null &&
          ROUTE_FACTORIES.has(name) &&
          isRouteFactoryExport(node, name, sourceCode)
        ) {
          checkRouteReference(node, name);
        }
      },
      'ObjectPattern > Property'(property: TSESTree.Property) {
        const keyName = readResolvedPropertyKeyName(property, sourceCode);
        if (keyName === null || !ROUTE_FACTORIES.has(keyName)) {
          return;
        }
        const source = findPatternSource(property);
        if (
          source === null ||
          isForeignImportBinding(unwrapCheckedExpression(source), sourceCode)
        ) {
          return;
        }
        reportAlias(property, keyName);
      },
    };
  },
});
