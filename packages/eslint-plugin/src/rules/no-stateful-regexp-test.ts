import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isGlobalReference } from '../global-object.ts';
import type { Invocation } from '../invocation.type.ts';
import { listPossibleInvocations, reachesOrigin, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };
const MATCHING_METHODS: ReadonlySet<string> = new Set(['test', 'exec']);
const STATEFUL_FLAG_PATTERN = /[gy]/;

const listRegexpArguments = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly (readonly TSESTree.CallExpressionArgument[])[] => {
  const isRegexp = (callee: TSESTree.Node): boolean =>
    isGlobalReference(callee, sourceCode, ['RegExp'], TRACE_OPTIONS);
  const candidates =
    node.type === AST_NODE_TYPES.CallExpression
      ? listPossibleInvocations(node, sourceCode, TRACE_OPTIONS)
          .filter(({ kind, callee }) => kind !== 'bind' && isRegexp(callee))
          .map((invocation) => invocation.arguments)
      : [
          node.type === AST_NODE_TYPES.NewExpression && isRegexp(node.callee)
            ? node.arguments
            : null,
        ];
  return candidates.filter((args) => args !== null);
};

const isStatefulRegexp = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (path.length > 0) {
    return false;
  }
  if (node.type === AST_NODE_TYPES.Literal) {
    return 'regex' in node && STATEFUL_FLAG_PATTERN.test(node.regex.flags);
  }
  return listRegexpArguments(node, sourceCode).some(
    ([, flags]) =>
      flags !== undefined &&
      traceOrigins(flags, sourceCode, TRACE_OPTIONS).some(
        (origin) =>
          origin.path.length === 0 &&
          STATEFUL_FLAG_PATTERN.test(readStaticString(origin.node) ?? ''),
      ),
  );
};

const isPossiblyUndefined = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  isGlobalReference(node, sourceCode, ['undefined'], TRACE_OPTIONS) ||
  traceOrigins(node, sourceCode, TRACE_OPTIONS).some(
    ({ node: origin, path }) =>
      path.length === 0 &&
      origin.type === AST_NODE_TYPES.UnaryExpression &&
      origin.operator === 'void',
  );

const listFlagOwners = (
  flags: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] =>
  traceOrigins(flags, sourceCode, TRACE_OPTIONS)
    .filter(({ path }) => path.at(-1) === 'flags')
    .map(({ node, path }) => ({ node, path: path.slice(0, -1) }));

const listFlagSources = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] =>
  listRegexpArguments(node, sourceCode).flatMap(([pattern, flags]) => [
    ...(pattern !== undefined && (flags === undefined || isPossiblyUndefined(flags, sourceCode))
      ? traceOrigins(pattern, sourceCode, TRACE_OPTIONS)
      : []),
    ...(flags === undefined ? [] : listFlagOwners(flags, sourceCode)),
  ]);

const listReceivers = (
  { callee, thisArgument }: Invocation,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] => {
  const owners = traceOrigins(callee, sourceCode, TRACE_OPTIONS)
    .filter(({ path }) => MATCHING_METHODS.has(path.at(-1) ?? ''))
    .map(({ node, path }) => ({ node, path: path.slice(0, -1) }));
  return owners.length === 0 || thisArgument === null
    ? owners
    : [...owners, ...traceOrigins(thisArgument, sourceCode, TRACE_OPTIONS)];
};

export const noStatefulRegexpTestRule = createRule<[], 'statefulRegexp'>({
  name: 'no-stateful-regexp-test',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow .test() and .exec() on regular expressions with the g or y flag, because lastIndex makes the result depend on previous calls',
    },
    schema: [],
    messages: {
      statefulRegexp:
        'g / y フラグの付いた正規表現で .test() / .exec() を呼ばないでください。前回の一致位置が lastIndex に残り、同じ入力でも呼ぶたびに結果が変わります。一致するかどうかを調べるなら g / y フラグを外し、全件を取り出すなら text.matchAll(pattern) を使ってください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const isStateful = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS)
          .filter(({ kind }) => kind !== 'bound')
          .some((invocation) =>
            reachesOrigin(
              listReceivers(invocation, sourceCode),
              (origin) => isStatefulRegexp(origin, sourceCode),
              (inner) => listFlagSources(inner, sourceCode),
            ),
          );
        if (isStateful) {
          context.report({ node, messageId: 'statefulRegexp' });
        }
      },
    };
  },
});
