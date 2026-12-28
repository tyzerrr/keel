import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const ALLOW_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9_.-]*';
const SAFE_ALLOW_PATTERN = `^(?:${ALLOW_SEGMENT}/)+${ALLOW_SEGMENT}\\.[cm]?[jt]sx?$`;
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self']);
const VITEST_MODULES: ReadonlySet<string> = new Set(['vitest']);
const VITEST_OBJECT_NAMES: ReadonlySet<string> = new Set(['vi', 'vitest']);
const TIMERS_MODULES: ReadonlySet<string> = new Set(['timers', 'node:timers']);
const TIMERS_PROMISES_MODULES: ReadonlySet<string> = new Set([
  'timers/promises',
  'node:timers/promises',
]);
const TIMER_NAMES: ReadonlySet<string> = new Set(['setTimeout', 'setInterval']);
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const SUITE_CALL_NAMES: ReadonlySet<string> = new Set(['describe', 'suite']);
const TEST_CALL_NAMES: ReadonlySet<string> = new Set(['it', 'test']);
const SETUP_HOOK_NAMES: ReadonlySet<string> = new Set(['beforeEach', 'beforeAll']);
const MAX_ALIAS_DEPTH = 5;

const matchesAllowPattern = (normalizedFilename: string, pattern: string): boolean =>
  normalizedFilename === pattern || normalizedFilename.endsWith(`/${pattern}`);

const unwrapExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPropertyKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readDestructuredKeyForBinding = (binding: TSESTree.Node): string | null => {
  const parent =
    binding.parent?.type === AST_NODE_TYPES.AssignmentPattern && binding.parent.left === binding
      ? binding.parent.parent
      : binding.parent;
  if (
    parent?.type === AST_NODE_TYPES.Property &&
    parent.parent?.type === AST_NODE_TYPES.ObjectPattern
  ) {
    return readPropertyKeyName(parent);
  }
  return null;
};

const isGlobalObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const defs = variable?.defs ?? [];
  if (defs.length === 0) {
    return GLOBAL_OBJECTS.has(target.name);
  }
  return (
    variable !== null &&
    defs.some(
      (def) =>
        def.node.type === AST_NODE_TYPES.VariableDeclarator &&
        def.node.id.type === AST_NODE_TYPES.Identifier &&
        def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        def.parent.kind === 'const' &&
        isGlobalObject(def.node.init, variable.scope, depth + 1),
    )
  );
};

const isModuleObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  modules: ReadonlySet<string>,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  if (
    variable.defs.some(
      (def) =>
        (def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
          def.node.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
        def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        def.parent.importKind !== 'type' &&
        modules.has(def.parent.source.value),
    )
  ) {
    return true;
  }
  const [def] = variable.defs;
  return (
    def?.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.node.id.type === AST_NODE_TYPES.Identifier &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    isModuleObject(def.node.init, variable.scope, modules, depth + 1)
  );
};

const isTimersPromisesObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(target) === 'promises' &&
      isModuleObject(target.object, scope, TIMERS_MODULES, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  return variable.defs.some((def) => {
    if (
      (def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
        def.node.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      def.parent.importKind !== 'type' &&
      TIMERS_PROMISES_MODULES.has(def.parent.source.value)
    ) {
      return true;
    }
    if (
      def.node.type === AST_NODE_TYPES.ImportSpecifier &&
      def.node.importKind !== 'type' &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      def.parent.importKind !== 'type' &&
      TIMERS_MODULES.has(def.parent.source.value) &&
      readImportedName(def.node) === 'promises'
    ) {
      return true;
    }
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const' &&
      def.node.init !== null
    ) {
      if (def.node.id.type === AST_NODE_TYPES.Identifier) {
        return isTimersPromisesObject(def.node.init, variable.scope, depth + 1);
      }
      return (
        def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
        readDestructuredKeyForBinding(def.name) === 'promises' &&
        isModuleObject(def.node.init, variable.scope, TIMERS_MODULES, depth + 1)
      );
    }
    return false;
  });
};

const isSchedulerObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(target) === 'scheduler' &&
      isTimersPromisesObject(target.object, scope, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  return variable.defs.some((def) => {
    if (
      def.node.type === AST_NODE_TYPES.ImportSpecifier &&
      def.node.importKind !== 'type' &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      def.parent.importKind !== 'type' &&
      TIMERS_PROMISES_MODULES.has(def.parent.source.value) &&
      readImportedName(def.node) === 'scheduler'
    ) {
      return true;
    }
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const' &&
      def.node.init !== null
    ) {
      if (def.node.id.type === AST_NODE_TYPES.Identifier) {
        return isSchedulerObject(def.node.init, variable.scope, depth + 1);
      }
      return (
        def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
        readDestructuredKeyForBinding(def.name) === 'scheduler' &&
        isTimersPromisesObject(def.node.init, variable.scope, depth + 1)
      );
    }
    return false;
  });
};

const isVitestTimerObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (target?.type === AST_NODE_TYPES.MemberExpression) {
    const prop = readMemberPropertyName(target);
    return (
      prop !== null &&
      VITEST_OBJECT_NAMES.has(prop) &&
      isModuleObject(target.object, scope, VITEST_MODULES, depth + 1)
    );
  }
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const defs = variable?.defs ?? [];
  if (defs.length === 0) {
    return VITEST_OBJECT_NAMES.has(target.name);
  }
  return (
    variable !== null &&
    defs.some((def) => {
      if (
        def.node.type === AST_NODE_TYPES.ImportSpecifier &&
        def.node.importKind !== 'type' &&
        def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        def.parent.importKind !== 'type' &&
        VITEST_MODULES.has(def.parent.source.value)
      ) {
        return VITEST_OBJECT_NAMES.has(readImportedName(def.node));
      }
      return (
        def.node.type === AST_NODE_TYPES.VariableDeclarator &&
        def.node.id.type === AST_NODE_TYPES.Identifier &&
        def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        def.parent.kind === 'const' &&
        isVitestTimerObject(def.node.init, variable.scope, depth + 1)
      );
    })
  );
};

const resolveTimerKind = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): 'promiseTimeout' | 'setInterval' | 'setTimeout' | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(target);
    if (methodName === 'wait' && isSchedulerObject(target.object, scope, depth + 1)) {
      return 'promiseTimeout';
    }
    if (methodName === null || !TIMER_NAMES.has(methodName)) {
      return null;
    }
    if (isTimersPromisesObject(target.object, scope, depth + 1)) {
      return 'promiseTimeout';
    }
    if (
      isGlobalObject(target.object, scope, depth + 1) ||
      isModuleObject(target.object, scope, TIMERS_MODULES, depth + 1)
    ) {
      return methodName === 'setInterval' ? 'setInterval' : 'setTimeout';
    }
    return null;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    if (target.name === 'setInterval') {
      return 'setInterval';
    }
    return target.name === 'setTimeout' ? 'setTimeout' : null;
  }
  for (const def of variable.defs) {
    if (
      def.node.type === AST_NODE_TYPES.ImportSpecifier &&
      def.node.importKind !== 'type' &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      def.parent.importKind !== 'type'
    ) {
      const imported = readImportedName(def.node);
      if (!TIMER_NAMES.has(imported)) {
        continue;
      }
      if (TIMERS_PROMISES_MODULES.has(def.parent.source.value)) {
        return 'promiseTimeout';
      }
      if (TIMERS_MODULES.has(def.parent.source.value)) {
        return imported === 'setInterval' ? 'setInterval' : 'setTimeout';
      }
    }
    if (
      def.node.type === AST_NODE_TYPES.ImportDefaultSpecifier &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      def.parent.importKind !== 'type' &&
      TIMERS_PROMISES_MODULES.has(def.parent.source.value)
    ) {
      return 'promiseTimeout';
    }
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const' &&
      def.node.init !== null
    ) {
      if (def.node.id.type === AST_NODE_TYPES.Identifier) {
        return resolveTimerKind(def.node.init, variable.scope, depth + 1);
      }
      if (def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
        const key = readDestructuredKeyForBinding(def.name);
        if (key === 'wait' && isSchedulerObject(def.node.init, variable.scope, depth + 1)) {
          return 'promiseTimeout';
        }
        if (key === null || !TIMER_NAMES.has(key)) {
          continue;
        }
        if (isTimersPromisesObject(def.node.init, variable.scope, depth + 1)) {
          return 'promiseTimeout';
        }
        if (
          isGlobalObject(def.node.init, variable.scope, depth + 1) ||
          isModuleObject(def.node.init, variable.scope, TIMERS_MODULES, depth + 1)
        ) {
          return key === 'setInterval' ? 'setInterval' : 'setTimeout';
        }
      }
    }
  }
  return null;
};

const isZeroLiteral = (node: TSESTree.Node | null | undefined): boolean => {
  const target = unwrapExpression(node);
  return target?.type === AST_NODE_TYPES.Literal && target.value === 0;
};

const hasSpreadBefore = (
  elements: readonly (TSESTree.Node | null | undefined)[],
  index: number,
): boolean =>
  elements.slice(0, index).some((element) => element?.type === AST_NODE_TYPES.SpreadElement);

const isAllowedZeroTimeout = (
  call: TSESTree.CallExpression,
  mode: 'direct' | 'call' | 'apply' | 'bind',
): boolean => {
  if (mode === 'direct') {
    return !hasSpreadBefore(call.arguments, 1) && isZeroLiteral(call.arguments[1]);
  }
  if (mode === 'call' || mode === 'bind') {
    return !hasSpreadBefore(call.arguments, 2) && isZeroLiteral(call.arguments[2]);
  }
  const argsList = unwrapExpression(call.arguments[1]);
  return (
    !hasSpreadBefore(call.arguments, 1) &&
    argsList?.type === AST_NODE_TYPES.ArrayExpression &&
    !hasSpreadBefore(argsList.elements, 1) &&
    isZeroLiteral(argsList.elements[1] ?? null)
  );
};

const readVitestMethodName = (
  callee: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): 'useFakeTimers' | 'useRealTimers' | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(callee);
  if (target?.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(target);
    if (methodName !== 'useFakeTimers' && methodName !== 'useRealTimers') {
      return null;
    }
    return isVitestTimerObject(target.object, scope, depth + 1) ? methodName : null;
  }
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (!variable || !def) {
    return null;
  }
  if (
    def.node.type === AST_NODE_TYPES.ImportSpecifier &&
    def.node.importKind !== 'type' &&
    def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
    def.parent.importKind !== 'type' &&
    VITEST_MODULES.has(def.parent.source.value)
  ) {
    const imported = readImportedName(def.node);
    return imported === 'useFakeTimers' || imported === 'useRealTimers' ? imported : null;
  }
  if (
    def.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    def.node.init !== null
  ) {
    if (def.node.id.type === AST_NODE_TYPES.Identifier) {
      return readVitestMethodName(def.node.init, variable.scope, depth + 1);
    }
    if (def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
      const key = readDestructuredKeyForBinding(def.name);
      if (
        (key === 'useFakeTimers' || key === 'useRealTimers') &&
        isVitestTimerObject(def.node.init, variable.scope, depth + 1)
      ) {
        return key;
      }
    }
  }
  return null;
};

const readCallBaseName = (callee: TSESTree.Node): string | null => {
  const target = unwrapExpression(callee);
  if (target?.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  if (target?.type === AST_NODE_TYPES.MemberExpression) {
    return readCallBaseName(target.object);
  }
  if (target?.type === AST_NODE_TYPES.CallExpression) {
    return readCallBaseName(target.callee);
  }
  if (target?.type === AST_NODE_TYPES.TaggedTemplateExpression) {
    return readCallBaseName(target.tag);
  }
  return null;
};

const readEnclosingContainers = (
  node: TSESTree.Node,
  program: TSESTree.Program,
): readonly TSESTree.Node[] => {
  const containers: TSESTree.Node[] = [];
  let current: TSESTree.Node | undefined = node.parent;
  while (current) {
    if (
      (current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        current.type === AST_NODE_TYPES.FunctionExpression) &&
      current.parent?.type === AST_NODE_TYPES.CallExpression &&
      current.parent.arguments.some((arg) => unwrapExpression(arg) === current)
    ) {
      const baseName = readCallBaseName(current.parent.callee);
      if (baseName !== null && (SUITE_CALL_NAMES.has(baseName) || TEST_CALL_NAMES.has(baseName))) {
        containers.push(current);
      }
    }
    current = current.parent;
  }
  containers.push(program);
  return containers;
};

const readTimerEventOwner = (
  node: TSESTree.Node,
  program: TSESTree.Program,
): { readonly container: TSESTree.Node; readonly viaSetupHook: boolean } | null => {
  let current: TSESTree.Node | undefined = node.parent;
  let viaSetupHook = false;
  while (current) {
    if (current.type === AST_NODE_TYPES.FunctionDeclaration) {
      return null;
    }
    if (
      current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionExpression
    ) {
      if (
        current.parent?.type === AST_NODE_TYPES.CallExpression &&
        current.parent.arguments.some((arg) => unwrapExpression(arg) === current)
      ) {
        const baseName = readCallBaseName(current.parent.callee);
        if (!viaSetupHook && baseName !== null && SETUP_HOOK_NAMES.has(baseName)) {
          viaSetupHook = true;
          current = current.parent.parent;
          continue;
        }
        if (
          baseName !== null &&
          (SUITE_CALL_NAMES.has(baseName) || (!viaSetupHook && TEST_CALL_NAMES.has(baseName)))
        ) {
          return { container: current, viaSetupHook };
        }
      }
      return null;
    }
    current = current.parent;
  }
  return { container: program, viaSetupHook };
};

export const noRealTimeWaitInTestsRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noRealTimeWaitInTests'
>({
  name: 'no-real-time-wait-in-tests',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow real-time waits (positive/dynamic setTimeout, setInterval, timers/promises) in test files without vi.useFakeTimers()',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string', pattern: SAFE_ALLOW_PATTERN },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noRealTimeWaitInTests:
        'テスト内で実時間待機（setTimeout / setInterval / timers/promises）を使うと実行環境依存の Flaky テストになります。Promise.withResolvers() で同期ゲートを作るか、マイクロタスク消化待ちには setImmediate / setTimeout(resolve, 0) を、タイマー挙動の検証には vi.useFakeTimers() を使ってください。',
    },
  },
  create(context, [options]) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (!TEST_FILE_PATTERN.test(normalizedFilename)) {
      return {};
    }
    const allowList = options.allow ?? [];
    if (allowList.some((pattern) => matchesAllowPattern(normalizedFilename, pattern))) {
      return {};
    }
    const { sourceCode } = context;
    const eventsByContainer = new Map<
      TSESTree.Node,
      {
        readonly pos: number;
        readonly kind: 'fake' | 'real';
        readonly viaSetupHook: boolean;
      }[]
    >();
    const candidates: TSESTree.CallExpression[] = [];

    const recordEvent = (
      program: TSESTree.Program,
      node: TSESTree.CallExpression,
      kind: 'fake' | 'real',
    ): void => {
      const owner = readTimerEventOwner(node, program);
      if (!owner) {
        return;
      }
      const list = eventsByContainer.get(owner.container);
      const event = { pos: node.range[0], kind, viaSetupHook: owner.viaSetupHook };
      if (list) {
        list.push(event);
      } else {
        eventsByContainer.set(owner.container, [event]);
      }
    };

    const isFakeTimerActive = (
      node: TSESTree.CallExpression,
      program: TSESTree.Program,
    ): boolean => {
      const containers = readEnclosingContainers(node, program);
      const callPos = node.range[0];
      for (const container of containers) {
        const events = eventsByContainer.get(container);
        if (!events) {
          continue;
        }
        const latestDirect = events
          .filter((event) => !event.viaSetupHook && event.pos < callPos)
          .reduce<{ readonly pos: number; readonly kind: 'fake' | 'real' } | null>(
            (latest, event) => (latest === null || event.pos > latest.pos ? event : latest),
            null,
          );
        const latestSetup = events
          .filter((event) => event.viaSetupHook)
          .reduce<{ readonly pos: number; readonly kind: 'fake' | 'real' } | null>(
            (latest, event) => (latest === null || event.pos > latest.pos ? event : latest),
            null,
          );
        const effectiveKind = latestDirect?.kind ?? latestSetup?.kind ?? null;
        if (effectiveKind === 'fake') {
          return true;
        }
        if (effectiveKind === 'real') {
          return false;
        }
      }
      return false;
    };

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        const vitestMethod = readVitestMethodName(node.callee, scope);
        if (vitestMethod !== null) {
          recordEvent(sourceCode.ast, node, vitestMethod === 'useFakeTimers' ? 'fake' : 'real');
          return;
        }
        const directKind = resolveTimerKind(node.callee, scope);
        if (directKind !== null) {
          if (directKind === 'setTimeout' && isAllowedZeroTimeout(node, 'direct')) {
            return;
          }
          candidates.push(node);
          return;
        }
        const callee = unwrapExpression(node.callee);
        if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const indirectMethod = readMemberPropertyName(callee);
        if (indirectMethod === null || !INDIRECT_CALL_METHODS.has(indirectMethod)) {
          return;
        }
        const innerKind = resolveTimerKind(callee.object, scope);
        if (innerKind === null) {
          return;
        }
        const mode =
          indirectMethod === 'call' ? 'call' : indirectMethod === 'apply' ? 'apply' : 'bind';
        if (innerKind === 'setTimeout' && isAllowedZeroTimeout(node, mode)) {
          return;
        }
        candidates.push(node);
      },
      'Program:exit'(program) {
        candidates.forEach((call) => {
          if (!isFakeTimerActive(call, program)) {
            context.report({ node: call, messageId: 'noRealTimeWaitInTests' });
          }
        });
      },
    };
  },
});
