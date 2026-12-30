import { AST_NODE_TYPES, ASTUtils, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { isTestFile } from '../file-target.ts';
import { readResolvedPropertyKeyName, traceOrigins } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const ARRAY_TYPE_NAMES: ReadonlySet<string> = new Set(['Array', 'ReadonlyArray']);

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const NO_NAMES: ReadonlySet<string> = new Set();

const isBooleanLike = (typeNode: TSESTree.TypeNode): boolean =>
  typeNode.type === AST_NODE_TYPES.TSBooleanKeyword ||
  (typeNode.type === AST_NODE_TYPES.TSLiteralType &&
    typeNode.literal.type === AST_NODE_TYPES.Literal &&
    typeof typeNode.literal.value === 'boolean');

const isNullishType = (typeNode: TSESTree.TypeNode): boolean =>
  typeNode.type === AST_NODE_TYPES.TSUndefinedKeyword ||
  typeNode.type === AST_NODE_TYPES.TSNullKeyword;

const isBooleanType = (typeNode: TSESTree.TypeNode): boolean => {
  if (typeNode.type === AST_NODE_TYPES.TSUnionType) {
    return (
      typeNode.types.some(isBooleanLike) &&
      typeNode.types.every((member) => isBooleanLike(member) || isNullishType(member))
    );
  }
  return isBooleanLike(typeNode);
};

const isBooleanArrayType = (typeNode: TSESTree.TypeNode): boolean => {
  if (typeNode.type === AST_NODE_TYPES.TSArrayType) {
    return isBooleanType(typeNode.elementType);
  }
  if (typeNode.type === AST_NODE_TYPES.TSTypeOperator && typeNode.operator === 'readonly') {
    return typeNode.typeAnnotation !== undefined && isBooleanArrayType(typeNode.typeAnnotation);
  }
  if (
    typeNode.type === AST_NODE_TYPES.TSTypeReference &&
    typeNode.typeName.type === AST_NODE_TYPES.Identifier &&
    ARRAY_TYPE_NAMES.has(typeNode.typeName.name)
  ) {
    const [elementType] = typeNode.typeArguments?.params ?? [];
    return elementType !== undefined && isBooleanType(elementType);
  }
  return false;
};

const isBooleanLiteral = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  return target.type === AST_NODE_TYPES.Literal && typeof target.value === 'boolean';
};

const readBooleanParamName = (param: TSESTree.Parameter): string | null => {
  if (param.type === AST_NODE_TYPES.Identifier) {
    const annotation = param.typeAnnotation?.typeAnnotation;
    return annotation !== undefined && isBooleanType(annotation) ? param.name : null;
  }
  if (param.type === AST_NODE_TYPES.AssignmentPattern) {
    if (param.left.type !== AST_NODE_TYPES.Identifier) {
      return null;
    }
    const annotation = param.left.typeAnnotation?.typeAnnotation;
    const isBoolean =
      annotation === undefined ? isBooleanLiteral(param.right) : isBooleanType(annotation);
    return isBoolean ? param.left.name : null;
  }
  if (param.type === AST_NODE_TYPES.RestElement) {
    const annotation = param.typeAnnotation?.typeAnnotation;
    return param.argument.type === AST_NODE_TYPES.Identifier &&
      annotation !== undefined &&
      isBooleanArrayType(annotation)
      ? param.argument.name
      : null;
  }
  return null;
};

export const noBooleanPositionalParamsRule = createRule({
  name: 'no-boolean-positional-params',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow positional boolean parameters on exported functions and on function types in *.type.* files',
    },
    schema: [],
    messages: {
      noBooleanPositionalParam:
        '真偽値の位置引数 "{{name}}" は禁止です。f(true, false) のような呼び出しは意味が読み取れず、引数の順序を取り違えても型で検出できません。{ readonly {{name}}: boolean } のような名前付きオプションオブジェクトで受け取るか、kind タグ付きの判別共用体で状態を表してください。',
    },
  },
  create(context) {
    if (isTestFile(context.filename)) {
      return {};
    }

    const { sourceCode } = context;
    const reported = new Set<TSESTree.Node>();
    const shadowedNames = new Map<TSESTree.ObjectExpression, ReadonlySet<string>>();

    const checkParams = (params: readonly TSESTree.Parameter[]): void => {
      for (const param of params) {
        const name = readBooleanParamName(param);
        if (name === null || reported.has(param)) {
          continue;
        }
        reported.add(param);
        context.report({ node: param, messageId: 'noBooleanPositionalParam', data: { name } });
      }
    };

    const checkDeclaratorType = (declarator: TSESTree.Node | undefined): void => {
      if (declarator?.type !== AST_NODE_TYPES.VariableDeclarator) {
        return;
      }
      const declaredType = declarator.id.typeAnnotation?.typeAnnotation;
      if (declaredType?.type === AST_NODE_TYPES.TSFunctionType) {
        checkParams(declaredType.params);
      }
    };

    const checkIdentifierDefinitions = (identifier: TSESTree.Identifier): void => {
      const variable = ASTUtils.findVariable(sourceCode.getScope(identifier), identifier);
      for (const definition of variable?.defs ?? []) {
        if (definition.node.type === AST_NODE_TYPES.VariableDeclarator) {
          checkDeclaratorType(definition.node);
        } else if (
          definition.node.type === AST_NODE_TYPES.FunctionDeclaration ||
          definition.node.type === AST_NODE_TYPES.TSDeclareFunction
        ) {
          checkParams(definition.node.params);
        }
      }
    };

    const checkObject = (
      object: TSESTree.ObjectExpression,
      shadowed: ReadonlySet<string>,
    ): void => {
      const known = shadowedNames.get(object);
      const common = new Set([...shadowed].filter((name) => known?.has(name) ?? true));
      if (known !== undefined && known.size === common.size) {
        return;
      }
      shadowedNames.set(object, common);
      const names = new Set(common);
      for (const property of object.properties.toReversed()) {
        if (property.type === AST_NODE_TYPES.SpreadElement) {
          checkExportedValue(property.argument, names);
          continue;
        }
        const name = readResolvedPropertyKeyName(property, sourceCode);
        if (name !== null && names.has(name)) {
          continue;
        }
        if (property.kind === 'init') {
          checkExportedValue(property.value);
        }
        if (name !== null) {
          names.add(name);
        }
      }
    };

    const checkExportedValue = (
      node: TSESTree.Node | null | undefined,
      shadowed: ReadonlySet<string> = NO_NAMES,
    ): void => {
      if (!node) {
        return;
      }
      for (const { node: originNode, path } of traceOrigins(node, sourceCode, TRACE_OPTIONS)) {
        if (path.length > 0) {
          continue;
        }
        if (originNode.type === AST_NODE_TYPES.Identifier) {
          checkIdentifierDefinitions(originNode);
          continue;
        }
        if (
          originNode.type === AST_NODE_TYPES.ArrowFunctionExpression ||
          originNode.type === AST_NODE_TYPES.FunctionExpression ||
          originNode.type === AST_NODE_TYPES.FunctionDeclaration ||
          originNode.type === AST_NODE_TYPES.TSDeclareFunction
        ) {
          checkParams(originNode.params);
          continue;
        }
        if (originNode.type === AST_NODE_TYPES.ObjectExpression) {
          checkObject(originNode, shadowed);
          continue;
        }
      }
    };

    const exportVisitors = {
      ExportNamedDeclaration(node: TSESTree.ExportNamedDeclaration): void {
        if (node.exportKind === 'type') {
          return;
        }
        const declaration = node.declaration;
        if (
          declaration?.type === AST_NODE_TYPES.FunctionDeclaration ||
          declaration?.type === AST_NODE_TYPES.TSDeclareFunction
        ) {
          checkParams(declaration.params);
        }
        if (declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const declarator of declaration.declarations) {
            checkDeclaratorType(declarator);
            checkExportedValue(declarator.init);
          }
        }
        if (node.source !== null) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.exportKind !== 'type' &&
            specifier.local.type === AST_NODE_TYPES.Identifier
          ) {
            checkExportedValue(specifier.local);
          }
        }
      },
      ExportDefaultDeclaration(node: TSESTree.ExportDefaultDeclaration): void {
        checkExportedValue(node.declaration);
      },
    };

    if (!isTypeFile(context.filename)) {
      return exportVisitors;
    }

    const checkSignature = (
      node:
        | TSESTree.TSFunctionType
        | TSESTree.TSConstructorType
        | TSESTree.TSMethodSignature
        | TSESTree.TSCallSignatureDeclaration
        | TSESTree.TSConstructSignatureDeclaration,
    ): void => {
      checkParams(node.params);
    };

    return {
      ...exportVisitors,
      TSFunctionType: checkSignature,
      TSConstructorType: checkSignature,
      TSMethodSignature: checkSignature,
      TSCallSignatureDeclaration: checkSignature,
      TSConstructSignatureDeclaration: checkSignature,
    };
  },
});
