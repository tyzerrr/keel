import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { isDbMethodReference, isDrizzleSource } from '../db-handle.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { isQaFile, isTestFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import {
  readModuleExport,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const SQL_EXPORT_NAME = 'sql';

const RAW_METHOD_NAME = 'raw';

const DB_HANDLES: ReadonlySet<string> = new Set(['db', 'tx', 'trx', 'database', 'drizzle']);

const TRUNCATE_PREFIX_PATTERN = /^\s*TRUNCATE\s+TABLE\s+/i;

const DML_KEYWORD_PATTERN = /\b(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/i;

const isDrizzleSqlOrigin = (origin: ValueOrigin): boolean => {
  const moduleExport = readModuleExport(origin);
  return (
    moduleExport !== null &&
    moduleExport.path.length === 0 &&
    moduleExport.name === SQL_EXPORT_NAME &&
    isDrizzleSource(moduleExport.source)
  );
};

const isUnparameterizedSqlText = ({ node, path }: ValueOrigin): boolean => {
  if (path.length > 0) {
    return false;
  }
  if (node.type === AST_NODE_TYPES.Literal) {
    return typeof node.value === 'string';
  }
  return (
    node.type === AST_NODE_TYPES.TemplateLiteral ||
    (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+')
  );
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
    if (isTestFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const isQa = isQaFile(context.filename);

    return {
      MemberExpression(node) {
        const name = readResolvedMemberName(node, sourceCode);
        const isDynamicKey = node.computed && name === null;
        if (
          (name !== RAW_METHOD_NAME && !isDynamicKey) ||
          !traceOrigins(node.object, sourceCode, { mutable: true }).some(isDrizzleSqlOrigin)
        ) {
          return;
        }
        const outermost = climbWrappers(node);
        const { parent } = outermost;
        if (
          isDynamicKey ||
          parent?.type !== AST_NODE_TYPES.CallExpression ||
          parent.callee !== outermost
        ) {
          context.report({ node: outermost, messageId: 'noUnboundSqlRaw' });
          return;
        }
        if (!isQa || !isAllowedTruncateCall(parent)) {
          context.report({ node: parent, messageId: 'noSqlRaw' });
        }
      },
      ObjectPattern(node) {
        if (!traceBindingTarget(node, sourceCode, { mutable: true }).some(isDrizzleSqlOrigin)) {
          return;
        }
        for (const property of node.properties) {
          const keyName =
            property.type === AST_NODE_TYPES.Property
              ? readResolvedPropertyKeyName(property, sourceCode)
              : null;
          if (keyName === null || keyName === RAW_METHOD_NAME) {
            context.report({ node: property, messageId: 'noUnboundSqlRaw' });
          }
        }
      },
      CallExpression(node) {
        const { kind, callee, arguments: args } = readInvocation(node);
        const sqlText = args?.[0];
        if (
          kind !== 'bind' &&
          sqlText !== undefined &&
          isDbMethodReference(callee, 'execute', DB_HANDLES, sourceCode, { mutable: false }) &&
          traceOrigins(sqlText, sourceCode).some(isUnparameterizedSqlText)
        ) {
          context.report({ node: sqlText, messageId: 'noRawExecuteString' });
        }
      },
    };
  },
});
