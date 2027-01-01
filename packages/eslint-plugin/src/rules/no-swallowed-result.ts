import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  isDeclarationName,
  normalizeFilename,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/;

const NEVERTHROW_MODULE = 'neverthrow';

const OK_FACTORIES: ReadonlySet<string> = new Set(['ok', 'okAsync']);

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.ChainExpression ||
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSTypeAssertion
    ? unwrapExpression(node.expression)
    : node;

const readFunctionArgument = (
  node: TSESTree.Node | undefined,
): TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | null => {
  if (node === undefined) {
    return null;
  }
  const target = unwrapExpression(node);
  return target.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    target.type === AST_NODE_TYPES.FunctionExpression
    ? target
    : null;
};

const readCalleeMethodName = (call: TSESTree.CallExpression): string | null =>
  call.callee.type === AST_NODE_TYPES.MemberExpression ? readMemberPropertyName(call.callee) : null;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const isRequireOfNeverthrow = (node: TSESTree.Expression | null): boolean =>
  node?.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'require' &&
  node.arguments.length === 1 &&
  readStaticString(node.arguments[0]) === NEVERTHROW_MODULE;

const readImportSource = (definition: TSESLint.Scope.Definition): string | null =>
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration
    ? definition.parent.source.value
    : null;

const isNeverthrowOkDefinition = (
  definition: TSESLint.Scope.Definition,
  localName: string,
): boolean => {
  const node = definition.node;
  if (node.type === AST_NODE_TYPES.ImportSpecifier) {
    const importedName =
      node.imported.type === AST_NODE_TYPES.Identifier ? node.imported.name : node.imported.value;
    return readImportSource(definition) === NEVERTHROW_MODULE && OK_FACTORIES.has(importedName);
  }
  if (
    node.type !== AST_NODE_TYPES.VariableDeclarator ||
    node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    !isRequireOfNeverthrow(node.init)
  ) {
    return false;
  }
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
      OK_FACTORIES.has(readPatternKeyName(property) ?? '')
    );
  });
};

const isNeverthrowNamespaceDefinition = (definition: TSESLint.Scope.Definition): boolean => {
  const node = definition.node;
  if (
    node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
    node.type === AST_NODE_TYPES.ImportDefaultSpecifier
  ) {
    return readImportSource(definition) === NEVERTHROW_MODULE;
  }
  return (
    node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.id.type === AST_NODE_TYPES.Identifier &&
    isRequireOfNeverthrow(node.init)
  );
};

const isUndefinedIdentifier = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean =>
  node.type === AST_NODE_TYPES.Identifier &&
  node.name === 'undefined' &&
  (ASTUtils.findVariable(scope, node)?.defs.length ?? 0) === 0;

const isVoidLiteral = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.UnaryExpression &&
  node.operator === 'void' &&
  node.argument.type === AST_NODE_TYPES.Literal;

const isUndefinedValue = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean =>
  isUndefinedIdentifier(node, scope) || isVoidLiteral(node);

const isNullishOrEmptyValue = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean =>
  isUndefinedValue(node, scope) ||
  (node.type === AST_NODE_TYPES.Literal && node.value === null && !('regex' in node)) ||
  (node.type === AST_NODE_TYPES.ObjectExpression && node.properties.length === 0);

const isEmptyHandler = (
  handler: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  scope: TSESLint.Scope.Scope,
  isEmptyValue: (node: TSESTree.Node, scope: TSESLint.Scope.Scope) => boolean,
): boolean => {
  if (handler.body.type !== AST_NODE_TYPES.BlockStatement) {
    return isEmptyValue(handler.body, scope);
  }
  const statements = handler.body.body;
  if (statements.length === 0) {
    return true;
  }
  const [only] = statements;
  return (
    statements.length === 1 &&
    only?.type === AST_NODE_TYPES.ReturnStatement &&
    (only.argument === null || isEmptyValue(only.argument, scope))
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
    case AST_NODE_TYPES.ForStatement:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
    case AST_NODE_TYPES.LabeledStatement:
      return collectReturnArguments(statement.body);
    default:
      return [];
  }
};

const readFunctionResults = (
  handler: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): readonly TSESTree.Node[] =>
  handler.body.type === AST_NODE_TYPES.BlockStatement
    ? collectReturnArguments(handler.body)
    : [handler.body];

const isOkFactoryCallee = (callee: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const target = unwrapExpression(callee);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    const definitions = variable?.defs ?? [];
    if (definitions.length === 0) {
      return OK_FACTORIES.has(target.name);
    }
    return definitions.some((definition) => isNeverthrowOkDefinition(definition, target.name));
  }
  if (
    target.type !== AST_NODE_TYPES.MemberExpression ||
    !OK_FACTORIES.has(readMemberPropertyName(target) ?? '') ||
    target.object.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const namespace = ASTUtils.findVariable(scope, target.object);
  return namespace?.defs.some(isNeverthrowNamespaceDefinition) ?? false;
};

const isParameterVariable = (variable: TSESLint.Scope.Variable): boolean =>
  variable.defs.some((definition) => definition.type === TSESLint.Scope.DefinitionType.Parameter);

const readFirstParamVariable = (
  handler: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Variable | null => {
  const firstParam = handler.params[0];
  if (firstParam?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  return (
    sourceCode
      .getDeclaredVariables(handler)
      .find(
        (variable) => isParameterVariable(variable) && variable.identifiers.includes(firstParam),
      ) ?? null
  );
};

const isReferenceToVariable = (node: TSESTree.Node, variable: TSESLint.Scope.Variable): boolean => {
  const target = unwrapExpression(node);
  return (
    target.type === AST_NODE_TYPES.Identifier &&
    variable.references.some((reference) => reference.identifier === target)
  );
};

const isIdentityHandler = (
  handler: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const paramVariable = readFirstParamVariable(handler, sourceCode);
  if (paramVariable === null) {
    return false;
  }
  if (handler.body.type !== AST_NODE_TYPES.BlockStatement) {
    return isReferenceToVariable(handler.body, paramVariable);
  }
  const statements = handler.body.body;
  const [only] = statements;
  return (
    statements.length === 1 &&
    only?.type === AST_NODE_TYPES.ReturnStatement &&
    only.argument !== null &&
    isReferenceToVariable(only.argument, paramVariable)
  );
};

const isSameIdentifierArgument = (
  firstArg: TSESTree.Node | undefined,
  secondArg: TSESTree.Node | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (firstArg === undefined || secondArg === undefined) {
    return false;
  }
  const left = unwrapExpression(firstArg);
  const right = unwrapExpression(secondArg);
  if (left.type !== AST_NODE_TYPES.Identifier || right.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const leftVar = ASTUtils.findVariable(scope, left);
  const rightVar = ASTUtils.findVariable(scope, right);
  if (leftVar !== null || rightVar !== null) {
    return leftVar === rightVar;
  }
  return left.name === right.name;
};

const RESULT_BRANCH_METHODS: ReadonlyMap<string, boolean> = new Map([
  ['isOk', true],
  ['isErr', false],
]);

const readResultBranchCheck = (
  test: TSESTree.Node,
): { readonly receiver: TSESTree.Node; readonly okFirst: boolean } | null => {
  const target = unwrapExpression(test);
  if (target.type === AST_NODE_TYPES.UnaryExpression && target.operator === '!') {
    const inner = readResultBranchCheck(target.argument);
    return inner === null ? null : { receiver: inner.receiver, okFirst: !inner.okFirst };
  }
  if (target.type !== AST_NODE_TYPES.CallExpression || target.arguments.length > 0) {
    return null;
  }
  const callee = unwrapExpression(target.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const okFirst = RESULT_BRANCH_METHODS.get(readMemberPropertyName(callee) ?? '');
  return okFirst === undefined ? null : { receiver: callee.object, okFirst };
};

const isResultPropertyOf = (
  node: TSESTree.Node,
  propertyName: string,
  receiver: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(node);
  return (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === propertyName &&
    isSameIdentifierArgument(target.object, receiver, scope)
  );
};

export const noSwallowedResultRule = createRule({
  name: 'no-swallowed-result',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow silently swallowing Result / Promise failures with unwrapOr, silent or identity orElse(() => ok(...)) / orElse((e) => ok(e)) / orElse(ok), empty or identity match onErr, identity isOk() ? value : error ternaries, and empty catch handlers',
    },
    schema: [],
    messages: {
      noUnwrapOr:
        'Result の unwrapOr(...) は失敗の理由を捨てて既定値に置き換えるため禁止です。失敗はバグや設定ミスの兆候であり、握りつぶすと原因が追えなくなります。match / mapErr でドメインエラーとして明示的に扱うか、業務仕様としての既定値なら名前付きのフォールバック関数に切り出してテストしてください。',
      noSilentOrElse:
        'エラー引数を受け取らない、または受け取っても使わない orElse(() => ok(...)) / orElse((_e) => ok(...)) は、どんな失敗でも成功として握りつぶすため禁止です。失敗の種類を見て回復すべきものだけ ok に変換し、それ以外は err のまま返してください。業務仕様としての既定値なら、エラーを受け取る名前付きのフォールバック関数に切り出してテストしてください。',
      noIdentityOrElse:
        'orElse((e) => ok(e)) / orElse((e) => okAsync(e)) は失敗値をそのまま成功値へ包み直してエラーを握りつぶすため禁止です。回復可能なエラーのみ分岐して有効なフォールバック値へ変換し、それ以外は err のまま返してください。',
      noEmptyMatchErr:
        'match(onOk, onErr) の onErr が空のため、Result の失敗が何も起きなかったかのように握りつぶされます。失敗はバグや外部障害の兆候です。onErr でドメインエラーを記録・通知・変換するか、業務仕様としての挙動なら名前付きの関数に切り出してテストしてください。',
      noIdentityMatchErr:
        'match(onOk, onErr) の onErr がエラー引数をそのまま返す恒等関数 (e) => e や onOk と同じハンドラの使い回しになっているため、成功値と失敗値の区別が失われます。onErr でドメインエラーを記録・通知・変換するか、業務仕様としての挙動なら名前付きの関数に切り出してテストしてください。',
      noEmptyCatch:
        '.catch(...) で何もしない・undefined / null / {} を返すハンドラは、Promise の失敗を握りつぶしてバグを隠すため禁止です。ResultAsync.fromPromise(promise, newXxxError) で明示的なドメインエラーへ変換するか、業務仕様としての既定値なら名前付きのフォールバック関数に切り出してテストしてください。',
    },
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }

    const isOkFactoryCall = (node: TSESTree.Node): boolean => {
      const target = unwrapExpression(node);
      if (target.type === AST_NODE_TYPES.ConditionalExpression) {
        return isOkFactoryCall(target.consequent) || isOkFactoryCall(target.alternate);
      }
      return (
        target.type === AST_NODE_TYPES.CallExpression &&
        isOkFactoryCallee(target.callee, context.sourceCode.getScope(target))
      );
    };

    const isIdentityOkFactoryCall = (
      node: TSESTree.Node,
      errorParam: TSESLint.Scope.Variable,
    ): boolean => {
      const target = unwrapExpression(node);
      if (target.type === AST_NODE_TYPES.ConditionalExpression) {
        return (
          isIdentityOkFactoryCall(target.consequent, errorParam) ||
          isIdentityOkFactoryCall(target.alternate, errorParam)
        );
      }
      if (
        target.type !== AST_NODE_TYPES.CallExpression ||
        !isOkFactoryCallee(target.callee, context.sourceCode.getScope(target))
      ) {
        return false;
      }
      const firstArgument = target.arguments[0];
      return firstArgument !== undefined && isReferenceToVariable(firstArgument, errorParam);
    };

    const ignoresError = (
      callback: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
    ): boolean =>
      callback.params.length === 0 ||
      !context.sourceCode
        .getDeclaredVariables(callback)
        .filter(isParameterVariable)
        .some((variable) =>
          variable.references.some(
            (reference) => reference.isRead() && !isDeclarationName(reference.identifier, variable),
          ),
        );

    const checkOrElse = (call: TSESTree.CallExpression): void => {
      const firstArg = call.arguments[0];
      if (
        firstArg !== undefined &&
        firstArg.type !== AST_NODE_TYPES.SpreadElement &&
        isOkFactoryCallee(firstArg, context.sourceCode.getScope(call))
      ) {
        context.report({ node: call, messageId: 'noIdentityOrElse' });
        return;
      }
      const callback = readFunctionArgument(firstArg);
      if (callback === null) {
        return;
      }
      const results = readFunctionResults(callback);
      if (ignoresError(callback)) {
        if (results.some(isOkFactoryCall)) {
          context.report({ node: call, messageId: 'noSilentOrElse' });
        }
        return;
      }
      const errorParam = readFirstParamVariable(callback, context.sourceCode);
      if (
        errorParam !== null &&
        results.some((result) => isIdentityOkFactoryCall(result, errorParam))
      ) {
        context.report({ node: call, messageId: 'noIdentityOrElse' });
      }
    };

    const checkMatch = (call: TSESTree.CallExpression): void => {
      const secondArg = call.arguments[1];
      if (secondArg === undefined) {
        return;
      }
      const onErr = readFunctionArgument(secondArg);
      if (onErr !== null) {
        if (isEmptyHandler(onErr, context.sourceCode.getScope(onErr), isUndefinedValue)) {
          context.report({ node: onErr, messageId: 'noEmptyMatchErr' });
          return;
        }
        if (isIdentityHandler(onErr, context.sourceCode)) {
          context.report({ node: onErr, messageId: 'noIdentityMatchErr' });
        }
        return;
      }
      if (
        isSameIdentifierArgument(call.arguments[0], secondArg, context.sourceCode.getScope(call))
      ) {
        context.report({ node: secondArg, messageId: 'noIdentityMatchErr' });
      }
    };

    const checkCatch = (call: TSESTree.CallExpression): void => {
      const handler = readFunctionArgument(call.arguments[0]);
      if (
        handler !== null &&
        isEmptyHandler(handler, context.sourceCode.getScope(handler), isNullishOrEmptyValue)
      ) {
        context.report({ node: handler, messageId: 'noEmptyCatch' });
      }
    };

    const checkIdentityConditional = (node: TSESTree.ConditionalExpression): void => {
      const check = readResultBranchCheck(node.test);
      if (check === null) {
        return;
      }
      const [okBranch, errBranch] = check.okFirst
        ? [node.consequent, node.alternate]
        : [node.alternate, node.consequent];
      const scope = context.sourceCode.getScope(node);
      if (
        isResultPropertyOf(okBranch, 'value', check.receiver, scope) &&
        isResultPropertyOf(errBranch, 'error', check.receiver, scope)
      ) {
        context.report({ node, messageId: 'noIdentityMatchErr' });
      }
    };

    return {
      ConditionalExpression(node) {
        checkIdentityConditional(node);
      },
      MemberExpression(node) {
        if (readMemberPropertyName(node) === 'unwrapOr') {
          context.report({ node, messageId: 'noUnwrapOr' });
        }
      },
      'ObjectPattern > Property'(node: TSESTree.Property) {
        if (readPatternKeyName(node) === 'unwrapOr') {
          context.report({ node, messageId: 'noUnwrapOr' });
        }
      },
      CallExpression(node) {
        const methodName = readCalleeMethodName(node);
        if (methodName === 'orElse') {
          checkOrElse(node);
        } else if (methodName === 'match') {
          checkMatch(node);
        } else if (methodName === 'catch') {
          checkCatch(node);
        }
      },
    };
  },
});
