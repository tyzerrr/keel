import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/;

const QA_DIRECTORY_PATTERN = /(?:^|\/)__qa\//;

const DRIZZLE_SOURCE_PATTERN = /^drizzle-orm(?:\/|$)/;

const SQL_EXPORT_NAME = 'sql';

const RAW_METHOD_NAME = 'raw';

const DB_HANDLE_IDENTIFIERS: ReadonlySet<string> = new Set([
  'db',
  'tx',
  'trx',
  'database',
  'drizzle',
]);

const DB_HANDLE_PROPERTIES: ReadonlySet<string> = new Set(['db', 'tx', 'trx', 'database']);

const TRUNCATE_PREFIX_PATTERN = /^\s*TRUNCATE\s+TABLE\s+/i;

const DML_KEYWORD_PATTERN = /\b(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/i;

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression ||
  node.type === AST_NODE_TYPES.ChainExpression
    ? unwrapExpression(node.expression)
    : node;

const climbWrappers = (node: TSESTree.Node): TSESTree.Node =>
  node.parent !== undefined &&
  (node.parent.type === AST_NODE_TYPES.ChainExpression ||
    node.parent.type === AST_NODE_TYPES.TSAsExpression ||
    node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.parent.type === AST_NODE_TYPES.TSNonNullExpression)
    ? climbWrappers(node.parent)
    : node;

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const isDirectDbHandle = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return DB_HANDLE_IDENTIFIERS.has(target.name);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return DB_HANDLE_PROPERTIES.has(readMemberPropertyName(target) ?? '');
  }
  return false;
};

const isConstAliasOfDbHandle = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const variable = ASTUtils.findVariable(scope, identifier);
  if (variable === null || variable.defs.length !== 1) {
    return false;
  }
  const [definition] = variable.defs;
  return (
    definition !== undefined &&
    definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.node.id.type === AST_NODE_TYPES.Identifier &&
    definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    definition.parent.kind === 'const' &&
    definition.node.init !== null &&
    isDirectDbHandle(definition.node.init)
  );
};

const isDbHandle = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  if (isDirectDbHandle(node)) {
    return true;
  }
  const target = unwrapExpression(node);
  return target.type === AST_NODE_TYPES.Identifier && isConstAliasOfDbHandle(target, scope);
};

const resolveConstInit = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): TSESTree.Node => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return target;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const definition = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  return definition !== undefined &&
    definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.node.id.type === AST_NODE_TYPES.Identifier &&
    definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    definition.parent.kind === 'const' &&
    definition.node.init !== null
    ? unwrapExpression(definition.node.init)
    : target;
};

const isUnparameterizedSqlText = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Literal) {
    return typeof target.value === 'string';
  }
  if (target.type === AST_NODE_TYPES.TemplateLiteral) {
    return true;
  }
  return target.type === AST_NODE_TYPES.BinaryExpression && target.operator === '+';
};

const readTemplateStaticParts = (node: TSESTree.Node): readonly string[] | null => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Literal && typeof target.value === 'string') {
    return [target.value];
  }
  if (target.type === AST_NODE_TYPES.TemplateLiteral && target.expressions.length === 0) {
    return target.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw);
  }
  return null;
};

const isAllowedTruncateCall = (call: TSESTree.CallExpression): boolean => {
  if (call.arguments.length !== 1) {
    return false;
  }
  const [argument] = call.arguments;
  if (argument === undefined || argument.type === AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  const parts = readTemplateStaticParts(argument);
  if (parts === null) {
    return false;
  }
  const [prefix = ''] = parts;
  const staticText = parts.join(' ');
  return (
    TRUNCATE_PREFIX_PATTERN.test(prefix) &&
    !staticText.includes(';') &&
    !DML_KEYWORD_PATTERN.test(staticText)
  );
};

export const noUnparameterizedSqlRule = createRule<
  [],
  'noRawExecuteString' | 'noSqlRaw' | 'noUnboundSqlRaw'
>({
  name: 'no-unparameterized-sql',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow executing SQL built from raw strings and drizzle-orm sql.raw; use the sql tagged template with bound parameters',
    },
    schema: [],
    messages: {
      noRawExecuteString:
        'db.execute(...) に文字列リテラル・テンプレートリテラル・文字列連結を直接渡すことは禁止です（SQL インジェクションの温床になります）。drizzle-orm の sql`... ${value} ...` タグ付きテンプレートで値をパラメータとしてバインドしてください。',
      noSqlRaw:
        'drizzle-orm の sql.raw(...) はエスケープされない生 SQL を埋め込むため禁止です。sql`... ${value} ...` タグ付きテンプレートで値をバインドするか、識別子には sql.identifier(...) を使ってください（__qa 配下の埋め込み式を含まない単一の TRUNCATE TABLE 文のみ例外。動的なテーブル一覧は sql.join と sql.identifier で組み立ててください）。',
      noUnboundSqlRaw:
        'drizzle-orm の sql.raw を変数への代入・分割代入・引数渡しなどで取り出すことは禁止です。sql`... ${value} ...` タグ付きテンプレートで値をバインドしてください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = normalizeFilename(context.filename);
    if (TEST_FILE_PATTERN.test(filename)) {
      return {};
    }
    const isQaFile = QA_DIRECTORY_PATTERN.test(filename);
    const visitedVariables = new Set<TSESLint.Scope.Variable>();

    const handleRawMember = (member: TSESTree.MemberExpression): void => {
      const outermost = climbWrappers(member);
      const parent = outermost.parent;
      if (parent?.type === AST_NODE_TYPES.CallExpression && parent.callee === outermost) {
        if (isQaFile && isAllowedTruncateCall(parent)) {
          return;
        }
        context.report({ node: parent, messageId: 'noSqlRaw' });
        return;
      }
      context.report({ node: outermost, messageId: 'noUnboundSqlRaw' });
    };

    const checkSqlPattern = (pattern: TSESTree.Node): void => {
      const target = pattern.type === AST_NODE_TYPES.AssignmentPattern ? pattern.left : pattern;
      if (target.type !== AST_NODE_TYPES.ObjectPattern) {
        return;
      }
      for (const property of target.properties) {
        if (property.type === AST_NODE_TYPES.RestElement) {
          context.report({ node: property, messageId: 'noUnboundSqlRaw' });
          continue;
        }
        const keyName = readPatternKeyName(property);
        if (keyName === null || keyName === RAW_METHOD_NAME) {
          context.report({ node: property, messageId: 'noUnboundSqlRaw' });
        }
      }
    };

    const trackVariables = (declaration: TSESTree.Node, isNamespace: boolean): void => {
      for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
        if (visitedVariables.has(variable)) {
          continue;
        }
        visitedVariables.add(variable);
        for (const reference of variable.references) {
          if (reference.init === true) {
            continue;
          }
          if (isNamespace) {
            handleNamespaceUsage(reference.identifier);
          } else {
            handleSqlUsage(reference.identifier);
          }
        }
      }
    };

    const handleSqlUsage = (node: TSESTree.Node): void => {
      const outermost = climbWrappers(node);
      const parent = outermost.parent;
      if (parent === undefined) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === outermost) {
        const propertyName = readMemberPropertyName(parent);
        if (propertyName === RAW_METHOD_NAME) {
          handleRawMember(parent);
        } else if (parent.computed && propertyName === null) {
          context.report({ node: parent, messageId: 'noUnboundSqlRaw' });
        }
        return;
      }
      if (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.init === outermost) {
        if (parent.id.type === AST_NODE_TYPES.Identifier) {
          trackVariables(parent, false);
          return;
        }
        checkSqlPattern(parent.id);
      }
    };

    const handleNamespaceUsage = (node: TSESTree.Node): void => {
      const outermost = climbWrappers(node);
      const parent = outermost.parent;
      if (parent === undefined) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === outermost) {
        if (readMemberPropertyName(parent) === SQL_EXPORT_NAME) {
          handleSqlUsage(parent);
        }
        return;
      }
      if (parent.type !== AST_NODE_TYPES.VariableDeclarator || parent.init !== outermost) {
        return;
      }
      if (parent.id.type === AST_NODE_TYPES.Identifier) {
        trackVariables(parent, true);
        return;
      }
      if (parent.id.type !== AST_NODE_TYPES.ObjectPattern) {
        return;
      }
      for (const property of parent.id.properties) {
        if (
          property.type === AST_NODE_TYPES.Property &&
          readPatternKeyName(property) === SQL_EXPORT_NAME
        ) {
          const value =
            property.value.type === AST_NODE_TYPES.AssignmentPattern
              ? property.value.left
              : property.value;
          if (value.type === AST_NODE_TYPES.Identifier) {
            trackSqlIdentifier(value);
          } else {
            checkSqlPattern(value);
          }
        }
      }
    };

    const trackSqlIdentifier = (identifier: TSESTree.Identifier): void => {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(identifier), identifier);
      if (variable === null || visitedVariables.has(variable)) {
        return;
      }
      visitedVariables.add(variable);
      for (const reference of variable.references) {
        if (reference.init !== true) {
          handleSqlUsage(reference.identifier);
        }
      }
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type' || !DRIZZLE_SOURCE_PATTERN.test(node.source.value)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            trackVariables(specifier, true);
          } else if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.importKind !== 'type' &&
            readModuleExportName(specifier.imported) === SQL_EXPORT_NAME
          ) {
            trackVariables(specifier, false);
          }
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (
          callee.type !== AST_NODE_TYPES.MemberExpression ||
          readMemberPropertyName(callee) !== 'execute'
        ) {
          return;
        }
        const [firstArgument] = node.arguments;
        const scope = context.sourceCode.getScope(node);
        if (
          firstArgument === undefined ||
          !isUnparameterizedSqlText(resolveConstInit(firstArgument, scope))
        ) {
          return;
        }
        if (isDbHandle(callee.object, scope)) {
          context.report({ node: firstArgument, messageId: 'noRawExecuteString' });
        }
      },
    };
  },
});
