import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import type { Invocation } from '../invocation.type.ts';
import { listPossibleInvocations, readModuleExport, traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const ZOD_MODULES: ReadonlySet<string> = new Set(['zod', 'zod/v4', 'zod/v3', '@hono/zod-openapi']);

const ZOD_NAMESPACE_EXPORT = 'z';

const STRING_FACTORY = 'string';

const TRIM_METHOD = 'trim';

const TRANSFORM_METHODS: ReadonlySet<string | null> = new Set(['transform', 'overwrite']);

const TERMINAL_SCHEMA_METHODS: ReadonlySet<string | null> = new Set([
  'parse',
  'parseAsync',
  'safeParse',
  'safeParseAsync',
  'spa',
  'decode',
  'decodeAsync',
  'safeDecode',
  'safeDecodeAsync',
  'encode',
  'encodeAsync',
  'safeEncode',
  'safeEncodeAsync',
  'toString',
  'valueOf',
]);

const STRING_FORMAT_FACTORIES: ReadonlySet<string | null> = new Set([
  'email',
  'url',
  'uuid',
  'guid',
  'cuid',
  'cuid2',
  'ulid',
  'nanoid',
  'jwt',
  'base64',
  'base64url',
  'emoji',
  'e164',
  'ipv4',
  'ipv6',
  'cidrv4',
  'cidrv6',
]);

const ISO_FORMAT_FACTORIES: ReadonlySet<string | null> = new Set([
  'datetime',
  'date',
  'time',
  'duration',
]);

const VALIDATION_METHODS: ReadonlySet<string | null> = new Set([
  ...STRING_FORMAT_FACTORIES,
  ...ISO_FORMAT_FACTORIES,
  'min',
  'max',
  'length',
  'nonempty',
  'regex',
  'includes',
  'startsWith',
  'endsWith',
  'ip',
  'cidr',
  'lowercase',
  'uppercase',
  'refine',
  'superRefine',
  'check',
]);

const readZodPath = (origin: ValueOrigin): ValueOrigin['path'] | null => {
  const moduleExport = readModuleExport(origin);
  if (moduleExport === null || !ZOD_MODULES.has(moduleExport.source)) {
    return null;
  }
  const path = [moduleExport.name, ...moduleExport.path];
  const exported = path[0] === 'default' ? path.slice(1) : path;
  return exported[0] === ZOD_NAMESPACE_EXPORT ? exported.slice(1) : exported;
};

const readStringSchemaRoot = (origin: ValueOrigin): { readonly check: string | null } | null => {
  const [first, second, ...rest] = readZodPath(origin) ?? [];
  if (first === undefined || first === null || rest.length > 0) {
    return null;
  }
  if (second === undefined) {
    return first === STRING_FACTORY || STRING_FORMAT_FACTORIES.has(first)
      ? { check: first === STRING_FACTORY ? null : first }
      : null;
  }
  if (first === 'coerce' && second === STRING_FACTORY) {
    return { check: null };
  }
  return first === 'iso' && ISO_FORMAT_FACTORIES.has(second) ? { check: second } : null;
};

const readFunctionResult = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): TSESTree.Node | null => {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return fn.body;
  }
  const [statement] = fn.body.body;
  return fn.body.body.length === 1 && statement?.type === AST_NODE_TYPES.ReturnStatement
    ? statement.argument
    : null;
};

const readParameterChainHasTrim = (
  node: TSESTree.Node,
  parameterName: string,
): { readonly rooted: boolean; readonly hasTrim: boolean } => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return { rooted: target.name === parameterName, hasTrim: false };
  }
  const callee =
    target.type === AST_NODE_TYPES.CallExpression ? unwrapExpression(target.callee) : null;
  if (
    target.type !== AST_NODE_TYPES.CallExpression ||
    callee?.type !== AST_NODE_TYPES.MemberExpression
  ) {
    return { rooted: false, hasTrim: false };
  }
  const inner = readParameterChainHasTrim(callee.object, parameterName);
  if (!inner.rooted) {
    return inner;
  }
  const isTrim = readMemberPropertyName(callee) === TRIM_METHOD && target.arguments.length === 0;
  return { rooted: true, hasTrim: inner.hasTrim || isTrim };
};

const isTrimCallback = ({ node, path }: ValueOrigin): boolean => {
  if (
    path.length > 0 ||
    (node.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
      node.type !== AST_NODE_TYPES.FunctionExpression)
  ) {
    return false;
  }
  const parameter = node.params[0];
  const result = readFunctionResult(node);
  if (parameter?.type !== AST_NODE_TYPES.Identifier || !result) {
    return false;
  }
  return readParameterChainHasTrim(result, parameter.name).hasTrim;
};

export const noZodTrimAfterCheckRule = createRule({
  name: 'no-zod-trim-after-check',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow trimming a Zod string schema after validation checks such as .min() or .email()',
    },
    schema: [],
    messages: {
      noTrimAfterCheck:
        "z.string() のチェーンで検証メソッド .{{check}}() の後に trim しているため、前後の空白を含んだ値のまま検証されます (例: '  ' が .min(1) を通過し、trim 後に空文字になる)。.trim() は検証より前に置き、z.string().trim().{{check}}(...) のように書いてください。",
    },
  },
  create(context) {
    const { sourceCode } = context;

    const listMethodCalls = ({
      kind,
      callee,
      thisArgument,
    }: Invocation): readonly {
      readonly method: string;
      readonly receivers: readonly ValueOrigin[];
    }[] => {
      if (kind === 'bind') {
        return [];
      }
      const replacedReceivers =
        kind === 'direct' || thisArgument === null ? [] : traceOrigins(thisArgument, sourceCode);
      return traceOrigins(callee, sourceCode).flatMap(({ node, path }) => {
        const method = path.at(-1) ?? null;
        return method === null
          ? []
          : [{ method, receivers: [{ node, path: path.slice(0, -1) }, ...replacedReceivers] }];
      });
    };

    const readRoot = (call: TSESTree.CallExpression): ReturnType<typeof readStringSchemaRoot> =>
      listPossibleInvocations(call, sourceCode)
        .filter(({ kind }) => kind !== 'bind')
        .flatMap(({ callee }) => traceOrigins(callee, sourceCode))
        .map(readStringSchemaRoot)
        .find((root) => root !== null) ?? null;

    const listSchemaMethodCalls = (call: TSESTree.CallExpression) =>
      readRoot(call) === null
        ? listPossibleInvocations(call, sourceCode)
            .flatMap(listMethodCalls)
            .filter(({ method }) => !TERMINAL_SCHEMA_METHODS.has(method))
        : [];

    const collectChain = (
      origins: readonly ValueOrigin[],
      collected: ReadonlySet<TSESTree.CallExpression> = new Set(),
    ): ReadonlySet<TSESTree.CallExpression> => {
      const pending = new Set(
        origins.flatMap(({ node, path }) =>
          path.length === 0 && node.type === AST_NODE_TYPES.CallExpression && !collected.has(node)
            ? [node]
            : [],
        ),
      );
      return pending.size === 0
        ? collected
        : collectChain(
            [...pending].flatMap(listSchemaMethodCalls).flatMap(({ receivers }) => receivers),
            new Set([...collected, ...pending]),
          );
    };

    const isStringSchema = (call: TSESTree.CallExpression): boolean =>
      [...collectChain([{ node: call, path: [] }])].some((link) => readRoot(link) !== null);

    const readCheck = (call: TSESTree.CallExpression): string | null =>
      readRoot(call)?.check ??
      listSchemaMethodCalls(call).find(({ method }) => VALIDATION_METHODS.has(method))?.method ??
      null;

    const findFirstCheck = (receivers: readonly ValueOrigin[]): string | null => {
      const checked = [...collectChain(receivers)]
        .toReversed()
        .find((call) => readCheck(call) !== null && isStringSchema(call));
      return checked === undefined ? null : readCheck(checked);
    };

    const isTrimmingMethod = (method: string, args: Invocation['arguments']): boolean =>
      method === TRIM_METHOD ||
      (TRANSFORM_METHODS.has(method) &&
        args?.[0] !== undefined &&
        traceOrigins(args[0], sourceCode).some(isTrimCallback));

    return {
      CallExpression(node) {
        const check = listPossibleInvocations(node, sourceCode)
          .flatMap((invocation) =>
            listMethodCalls(invocation).filter(({ method }) =>
              isTrimmingMethod(method, invocation.arguments),
            ),
          )
          .map(({ receivers }) => findFirstCheck(receivers))
          .find((candidate) => candidate !== null);
        if (check) {
          context.report({ node, messageId: 'noTrimAfterCheck', data: { check } });
        }
      },
    };
  },
});
