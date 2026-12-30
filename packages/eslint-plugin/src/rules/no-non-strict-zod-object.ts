import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers } from '../expression.ts';
import { extractRelativeSegment, isTestFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import { readModuleExport, readResolvedMemberName, traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const APPS_TYPE_FILE_PATTERN = /(?:^|\/)apps\/(?:[^/]+\/)*src\/.+\.type\.(?:[cm]?ts|tsx)$/;

const SHARED_TYPE_FILE_PATTERN = /(?:^|\/)packages\/shared\/src\/.+\.type\.(?:[cm]?ts|tsx)$/;

const TYPE_FILE_MARKER_PATTERN = /\.type(?=\.[^./]+$)/;

const API_QA_DIRECTORY = 'apps/api/src/__qa/';

const UNDO_STRICT_METHODS: ReadonlySet<string> = new Set(['passthrough', 'strip', 'catchall']);

const FACTORY_FORWARDING_NAMES: ReadonlySet<string | null> = new Set([
  'default',
  'z',
  'call',
  'apply',
]);

const isTargetFilename = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    (APPS_TYPE_FILE_PATTERN.test(normalized) || SHARED_TYPE_FILE_PATTERN.test(normalized)) &&
    !isTestFile(normalized.replace(TYPE_FILE_MARKER_PATTERN, '')) &&
    extractRelativeSegment(normalized, API_QA_DIRECTORY) === null
  );
};

const isZodModule = (source: string): boolean =>
  source === 'zod' || source === '@hono/zod-openapi' || source.startsWith('zod/');

const readZodFactoryName = (origin: ValueOrigin): string | null => {
  const moduleExport = readModuleExport(origin);
  if (moduleExport === null || !isZodModule(moduleExport.source)) {
    return null;
  }
  const [name, ...rest] = [moduleExport.name, ...moduleExport.path].filter(
    (step) => !FACTORY_FORWARDING_NAMES.has(step),
  );
  return rest.length === 0 ? (name ?? null) : null;
};

const hasStrictInChain = (
  current: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  state: { readonly strict: boolean; readonly typeChecked: boolean } = {
    strict: false,
    typeChecked: true,
  },
): boolean => {
  const outer = climbWrappers(current, { branches: true });
  const member = outer.parent;
  if (member?.type !== AST_NODE_TYPES.MemberExpression || member.object !== outer) {
    return state.strict;
  }
  const outerCallee = climbWrappers(member);
  const outerCall = outerCallee.parent;
  if (outerCall?.type !== AST_NODE_TYPES.CallExpression || outerCall.callee !== outerCallee) {
    return state.strict;
  }
  const typeChecked =
    state.typeChecked &&
    climbWrappers(current, { wrappers: 'checked' }) === outer &&
    outerCallee === member &&
    !member.optional &&
    !outerCall.optional;
  const methodName = readResolvedMemberName(member, sourceCode);
  const undoesStrict = methodName === null || UNDO_STRICT_METHODS.has(methodName);
  const appliesStrict = typeChecked && readMemberPropertyName(member) === 'strict';
  return hasStrictInChain(outerCall, sourceCode, {
    strict: appliesStrict || (state.strict && !undoesStrict),
    typeChecked,
  });
};

export const noNonStrictZodObjectRule = createRule<[], 'requireStrictZodObject'>({
  name: 'no-non-strict-zod-object',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require .strict() on every Zod / @hono/zod-openapi z.object(...) schema chain in application and shared *.type.* files',
    },
    schema: [],
    messages: {
      requireStrictZodObject:
        'z.object(...) のスキーマには .strict() を付けて未知キーを拒否してください（例: z.object({ ... }).strict()）。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetFilename(context.filename)) {
      return {};
    }

    const listFactoryNames = (callee: TSESTree.Node): readonly (string | null)[] =>
      traceOrigins(callee, context.sourceCode, { mutable: true }).map(readZodFactoryName);

    return {
      CallExpression(node) {
        const { kind, callee } = readInvocation(node);
        if (kind === 'bind') {
          return;
        }
        const factoryNames = listFactoryNames(callee);
        if (
          factoryNames.includes('looseObject') ||
          (factoryNames.includes('object') && !hasStrictInChain(node, context.sourceCode))
        ) {
          context.report({ node, messageId: 'requireStrictZodObject' });
        }
      },
    };
  },
});
