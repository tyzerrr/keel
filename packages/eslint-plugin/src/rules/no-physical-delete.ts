import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDbHandleOrigin, isDrizzleSource, listMethodOwners } from '../db-handle.ts';
import { unwrapExpression } from '../expression.ts';
import { isQaFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import {
  listFirstArgumentCalls,
  listPossibleInvocations,
  reachesOrigin,
  readModuleExport,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const DB_HANDLES: ReadonlySet<string> = new Set(['db', 'tx', 'database', 'drizzle', 'trx']);

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const PHYSICAL_DELETE_SQL_PATTERN = /\b(?:DELETE\s+FROM|TRUNCATE)\b/i;

const SQL_STRING_LITERAL_PATTERN = /'(?:[^']|'')*'/g;

const SEED_FILE_PATTERN = /(?:^|\/)seeds?(?:\/|\.[cm]?[jt]sx?$)/;

const PRODUCTION_CODE_PATTERN = /(?:^|\/)(?:features|routes)\//;

const isExemptFile = (filename: string): boolean => {
  if (isQaFile(filename)) {
    return true;
  }
  const normalizedFilename = normalizeFilename(filename);
  return (
    !PRODUCTION_CODE_PATTERN.test(normalizedFilename) && SEED_FILE_PATTERN.test(normalizedFilename)
  );
};

const isSqlTagOrigin = (origin: ValueOrigin): boolean => {
  if (origin.path.length === 0 && origin.node.type === AST_NODE_TYPES.Identifier) {
    return origin.node.name === 'sql';
  }
  const moduleExport = readModuleExport(origin);
  return (
    moduleExport !== null &&
    moduleExport.path.length === 0 &&
    moduleExport.name === 'sql' &&
    isDrizzleSource(moduleExport.source)
  );
};

const stripSqlStringLiterals = (text: string): string =>
  text.replace(SQL_STRING_LITERAL_PATTERN, "''");

const extractSqlText = (expression: TSESTree.Node): string => {
  const node = unwrapExpression(expression);
  const staticText = readStaticString(node);
  if (staticText !== null) {
    return staticText;
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' ');
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return `${extractSqlText(node.left)} ${extractSqlText(node.right)}`;
  }
  return '';
};

const containsPhysicalDeleteSql = (node: TSESTree.Node): boolean =>
  PHYSICAL_DELETE_SQL_PATTERN.test(stripSqlStringLiterals(extractSqlText(node)));

export const noPhysicalDeleteRule = createRule({
  name: 'no-physical-delete',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow physical deletion via db.delete() or SQL DELETE FROM / TRUNCATE; use scopedRepo.softDelete() instead',
    },
    schema: [],
    messages: {
      noPhysicalDelete:
        '物理削除 (db.delete / tx.delete) は禁止されています。scopedRepo.softDelete() を使用してください。',
      noRawSqlDelete:
        'SQL による物理削除 (DELETE FROM / TRUNCATE) は禁止されています。scopedRepo.softDelete() を使用してください。',
    },
  },
  create(context) {
    if (isExemptFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const readOrigins = (node: TSESTree.Node): readonly ValueOrigin[] =>
      traceOrigins(node, sourceCode, TRACE_OPTIONS);

    const readOwners = (callee: TSESTree.Node, methodName: string): readonly ValueOrigin[] =>
      listMethodOwners(callee, methodName, sourceCode, TRACE_OPTIONS);

    const listCteBuilderSources = (node: TSESTree.Node): readonly ValueOrigin[] => {
      const invocation = node.type === AST_NODE_TYPES.CallExpression ? readInvocation(node) : null;
      return invocation === null || invocation.kind === 'bind'
        ? []
        : readOwners(invocation.callee, 'with');
    };

    const isAnyHandle = (origins: readonly ValueOrigin[]): boolean =>
      reachesOrigin(
        origins,
        (origin) => isDbHandleOrigin(origin, DB_HANDLES, sourceCode),
        listCteBuilderSources,
      );

    const callsHandleMethod = (
      { callee, thisArgument }: Pick<Invocation, 'callee' | 'thisArgument'>,
      methodName: string,
    ): boolean => {
      const owners = readOwners(callee, methodName);
      return (
        isAnyHandle(owners) ||
        (owners.length > 0 && thisArgument !== null && isAnyHandle(readOrigins(thisArgument)))
      );
    };

    const isPhysicalDeleteText = (node: TSESTree.Node): boolean =>
      readOrigins(node).some(
        (origin) => origin.path.length === 0 && containsPhysicalDeleteSql(origin.node),
      );

    return {
      CallExpression(node) {
        if (
          listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).some(
            (invocation) => invocation.kind !== 'bind' && callsHandleMethod(invocation, 'delete'),
          )
        ) {
          context.report({ node, messageId: 'noPhysicalDelete' });
          return;
        }
        if (
          listFirstArgumentCalls(node, sourceCode, TRACE_OPTIONS).some(
            (call) =>
              isPhysicalDeleteText(call.firstArgument) &&
              (readOwners(call.callee, 'raw').some(isSqlTagOrigin) ||
                callsHandleMethod(call, 'execute')),
          )
        ) {
          context.report({ node, messageId: 'noRawSqlDelete' });
        }
      },
      TaggedTemplateExpression(node) {
        if (containsPhysicalDeleteSql(node.quasi) && readOrigins(node.tag).some(isSqlTagOrigin)) {
          context.report({ node, messageId: 'noRawSqlDelete' });
        }
      },
    };
  },
});
