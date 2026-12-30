import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, listPossibleValues, unwrapExpression } from '../expression.ts';
import { isDeclarationFile } from '../file-target.ts';
import { traceOrigins } from '../origin.ts';

const SYMMETRIC_RESULT_TYPES: ReadonlySet<string> = new Set(['number', 'boolean']);

const RESULT_TYPE_NAMES: ReadonlySet<string> = new Set(['Result', 'ResultAsync']);

const unwrapResultType = (typeNode: TSESTree.TypeNode): TSESTree.TypeNode =>
  typeNode.type === AST_NODE_TYPES.TSTypeReference &&
  typeNode.typeName.type === AST_NODE_TYPES.Identifier &&
  RESULT_TYPE_NAMES.has(typeNode.typeName.name)
    ? (typeNode.typeArguments?.params[0] ?? typeNode)
    : typeNode;

const readParameterTarget = (param: TSESTree.Parameter): TSESTree.Node =>
  param.type === AST_NODE_TYPES.AssignmentPattern ? param.left : param;

const readAnnotation = (target: TSESTree.Node): TSESTree.TypeNode | null =>
  target.type === AST_NODE_TYPES.Identifier ||
  target.type === AST_NODE_TYPES.ObjectPattern ||
  target.type === AST_NODE_TYPES.ArrayPattern
    ? (target.typeAnnotation?.typeAnnotation ?? null)
    : null;

const readSignedOperand = (node: TSESTree.Node): TSESTree.Node | null =>
  node.type === AST_NODE_TYPES.UnaryExpression && (node.operator === '-' || node.operator === '+')
    ? unwrapExpression(node.argument)
    : null;

const isNumericLiteral = (node: TSESTree.Node | null): boolean =>
  node?.type === AST_NODE_TYPES.Literal && typeof node.value === 'number';

const readDefaultValueType = (param: TSESTree.Parameter): string | null => {
  if (param.type !== AST_NODE_TYPES.AssignmentPattern) {
    return null;
  }
  const value = unwrapExpression(param.right);
  if (value.type === AST_NODE_TYPES.TemplateLiteral) {
    return 'string';
  }
  if (isNumericLiteral(value) || isNumericLiteral(readSignedOperand(value))) {
    return 'number';
  }
  return value.type === AST_NODE_TYPES.Literal && typeof value.value === 'string' ? 'string' : null;
};

const listSatisfiedTypes = (value: TSESTree.Node): readonly TSESTree.TypeNode[] => {
  const outermost = climbWrappers(value, { branches: true });
  const listFrom = (node: TSESTree.Node): readonly TSESTree.TypeNode[] => [
    ...(node.type === AST_NODE_TYPES.TSSatisfiesExpression ? [node.typeAnnotation] : []),
    ...(node === outermost || !node.parent ? [] : listFrom(node.parent)),
  ];
  return listFrom(value);
};

const isThisParameter = (param: TSESTree.Parameter): boolean =>
  param.type === AST_NODE_TYPES.Identifier && param.name === 'this';

export const noSameTypePositionalParamsRule = createRule({
  name: 'no-same-type-positional-params',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow positional parameters that share the same type annotation on exported functions and on function types in *.type.* files',
    },
    schema: [],
    messages: {
      sameTypePositionalParams:
        '位置引数 {{names}} はどれも {{type}} 型なので、順序を取り違えて渡しても型エラーになりません。{ readonly from: string; readonly to: string } のような名前付きのオブジェクト 1 つで受け取ってください。',
    },
  },
  create(context) {
    if (isDeclarationFile(context.filename)) {
      return {};
    }

    const { sourceCode } = context;
    const visited = new Set<TSESTree.Node>();

    const readTypeText = (typeNode: TSESTree.TypeNode): string =>
      sourceCode
        .getTokens(typeNode)
        .map(({ value }) => value)
        .join(' ');

    const readParameterType = (param: TSESTree.Parameter): string | null => {
      const annotation = readAnnotation(readParameterTarget(param));
      return annotation === null ? readDefaultValueType(param) : readTypeText(annotation);
    };

    const readParameterName = (param: TSESTree.Parameter): string => {
      const target = readParameterTarget(param);
      if (target.type === AST_NODE_TYPES.Identifier) {
        return target.name;
      }
      const annotationStart = readAnnotation(target)?.parent.range[0] ?? target.range[1];
      return sourceCode.text.slice(target.range[0], annotationStart).trim();
    };

    const isSymmetricOperation = (
      type: string | null,
      returnType: TSESTree.TypeNode | null,
    ): boolean =>
      returnType !== null &&
      (SYMMETRIC_RESULT_TYPES.has(readTypeText(returnType)) ||
        readTypeText(unwrapResultType(returnType)) === type);

    const checkSignature = (
      node:
        | TSESTree.FunctionLike
        | TSESTree.TSFunctionType
        | TSESTree.TSConstructorType
        | TSESTree.TSMethodSignature
        | TSESTree.TSCallSignatureDeclaration
        | TSESTree.TSConstructSignatureDeclaration,
    ): void => {
      if (visited.has(node)) {
        return;
      }
      visited.add(node);
      const params = node.params.filter((param) => !isThisParameter(param));
      const returnType = node.returnType?.typeAnnotation ?? null;
      const types = params.map(readParameterType);
      for (const type of new Set(types)) {
        const members = params.filter((_param, index) => types[index] === type);
        const [, second] = members;
        const isSymmetric = params.length === 2 && isSymmetricOperation(type, returnType);
        if (type === null || second === undefined || isSymmetric) {
          continue;
        }
        context.report({
          node: second,
          messageId: 'sameTypePositionalParams',
          data: { names: members.map(readParameterName).join(' / '), type },
        });
      }
    };

    const checkTypeMember = (member: TSESTree.TypeElement): void => {
      switch (member.type) {
        case AST_NODE_TYPES.TSMethodSignature:
        case AST_NODE_TYPES.TSCallSignatureDeclaration:
        case AST_NODE_TYPES.TSConstructSignatureDeclaration:
          checkSignature(member);
          return;
        case AST_NODE_TYPES.TSPropertySignature:
          checkFunctionType(member.typeAnnotation?.typeAnnotation);
          return;
        default:
          return;
      }
    };

    const checkFunctionType = (typeNode: TSESTree.TypeNode | undefined): void => {
      switch (typeNode?.type) {
        case AST_NODE_TYPES.TSFunctionType:
        case AST_NODE_TYPES.TSConstructorType:
          checkSignature(typeNode);
          return;
        case AST_NODE_TYPES.TSTypeLiteral:
          typeNode.members.forEach(checkTypeMember);
          return;
        case AST_NODE_TYPES.TSUnionType:
        case AST_NODE_TYPES.TSIntersectionType:
          typeNode.types.forEach(checkFunctionType);
          return;
        default:
          return;
      }
    };

    const checkSatisfiedTypes = (value: TSESTree.Node): void => {
      listSatisfiedTypes(value).forEach(checkFunctionType);
    };

    const listDefinitionNodes = (identifier: TSESTree.Identifier): readonly TSESTree.Node[] =>
      ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs.flatMap(
        ({ type, node }) =>
          type === TSESLint.Scope.DefinitionType.Variable ||
          type === TSESLint.Scope.DefinitionType.FunctionName
            ? [node]
            : [],
      ) ?? [];

    const checkFunctionNode = (node: TSESTree.Node): void => {
      switch (node.type) {
        case AST_NODE_TYPES.ArrowFunctionExpression:
        case AST_NODE_TYPES.FunctionExpression:
        case AST_NODE_TYPES.FunctionDeclaration:
        case AST_NODE_TYPES.TSDeclareFunction:
          checkSignature(node);
          return;
        case AST_NODE_TYPES.VariableDeclarator:
          if (node.id.type !== AST_NODE_TYPES.Identifier) {
            return;
          }
          checkFunctionType(node.id.typeAnnotation?.typeAnnotation);
          if (node.init !== null) {
            listPossibleValues(node.init).forEach(checkSatisfiedTypes);
          }
          return;
        case AST_NODE_TYPES.Identifier:
          listDefinitionNodes(node).forEach(checkFunctionNode);
          return;
        case AST_NODE_TYPES.ObjectExpression:
          if (visited.has(node)) {
            return;
          }
          visited.add(node);
          for (const property of node.properties) {
            checkExportedValue(
              property.type === AST_NODE_TYPES.SpreadElement ? property.argument : property.value,
            );
          }
          return;
        default:
          return;
      }
    };

    const checkExportedValue = (value: TSESTree.Node): void => {
      listPossibleValues(value).forEach(checkSatisfiedTypes);
      for (const { node, path } of traceOrigins(value, sourceCode, { mutable: true })) {
        if (path.length === 0) {
          checkSatisfiedTypes(node);
          checkFunctionNode(node);
        }
      }
    };

    const exportVisitors = {
      ExportNamedDeclaration(node: TSESTree.ExportNamedDeclaration): void {
        const isTypeList = node.exportKind === 'type' && node.declaration === null;
        if (isTypeList || node.source !== null) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.exportKind !== 'type') {
            checkExportedValue(specifier.local);
          }
        }
        if (node.declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const { identifiers } of sourceCode.getDeclaredVariables(node.declaration)) {
            identifiers.forEach(checkExportedValue);
          }
        } else if (node.declaration) {
          checkFunctionNode(node.declaration);
        }
      },
      ExportDefaultDeclaration(node: TSESTree.ExportDefaultDeclaration): void {
        checkExportedValue(node.declaration);
      },
    };

    if (!isTypeFile(context.filename)) {
      return exportVisitors;
    }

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
