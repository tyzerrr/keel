import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findEnclosingFunction,
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
} from './ast.ts';
import { climbWrappers, unwrapExpression } from './expression.ts';
import type { FakeTimerTracker, TimerFrame, TimerPhase, TimerSwitch } from './fake-timers.type.ts';
import { readInvocation } from './invocation.ts';
import { isMethodReference } from './origin.ts';
import type { TraceState, ValueOrigin } from './origin.type.ts';

const VITEST_MODULE = 'vitest';

const VITEST_OBJECT_NAMES: ReadonlySet<string | null> = new Set(['vi', 'vitest']);

const CALLBACK_PHASES: ReadonlyMap<string | null, TimerPhase> = new Map([
  ['describe', 'collect'],
  ['suite', 'collect'],
  ['beforeAll', 'beforeAll'],
  ['beforeEach', 'beforeEach'],
  ['it', 'test'],
  ['test', 'test'],
  ['afterEach', 'afterEach'],
  ['afterAll', 'afterAll'],
]);

const HOOK_PHASES: ReadonlySet<TimerPhase> = new Set([
  'beforeAll',
  'beforeEach',
  'afterEach',
  'afterAll',
]);

const TEARDOWN_PHASES: ReadonlySet<TimerPhase> = new Set(['afterEach', 'afterAll']);

const PRECEDING_HOOK_PHASES: Readonly<Record<TimerPhase, readonly TimerPhase[]>> = {
  collect: [],
  beforeAll: [],
  beforeEach: ['beforeAll', 'afterEach'],
  test: ['beforeAll', 'afterEach', 'beforeEach'],
  afterEach: ['beforeAll', 'afterEach', 'beforeEach'],
  afterAll: ['beforeAll', 'beforeEach', 'afterEach'],
};

const CONDITIONAL_PARENT_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.IfStatement,
  AST_NODE_TYPES.SwitchCase,
  AST_NODE_TYPES.CatchClause,
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

const CONDITIONAL_ASSIGNMENT_OPERATORS: ReadonlySet<string> = new Set(['&&=', '||=', '??=']);

const MAX_ALIASES = 8;

const readImportedPath = (node: TSESLint.Scope.Definition['node']): ValueOrigin['path'] | null => {
  if (
    node.parent?.type !== AST_NODE_TYPES.ImportDeclaration ||
    node.parent.importKind === 'type' ||
    node.parent.source.value !== VITEST_MODULE
  ) {
    return null;
  }
  if (node.type !== AST_NODE_TYPES.ImportSpecifier) {
    return [];
  }
  return node.importKind === 'type' ? null : [readImportedName(node)];
};

const readDestructuredPath = (
  binding: TSESTree.Node,
  root: TSESTree.BindingName,
): ValueOrigin['path'] => {
  if (binding === root) {
    return [];
  }
  const { parent } = binding;
  if (parent?.type === AST_NODE_TYPES.AssignmentPattern && parent.left === binding) {
    return readDestructuredPath(parent, root);
  }
  return parent?.type === AST_NODE_TYPES.Property && parent.value === binding
    ? [...readDestructuredPath(parent.parent, root), readPropertyKeyName(parent)]
    : [null];
};

const readVitestPath = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  aliases = 0,
): ValueOrigin['path'] | null => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const owner = readVitestPath(target.object, sourceCode, aliases);
    return owner === null ? null : [...owner, readMemberPropertyName(target)];
  }
  if (target.type !== AST_NODE_TYPES.Identifier || aliases > MAX_ALIASES) {
    return null;
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(target), target)?.defs ?? [];
  const [definition] = definitions;
  if (definition === undefined) {
    return VITEST_OBJECT_NAMES.has(target.name) ? [target.name] : null;
  }
  if (definition.type === TSESLint.Scope.DefinitionType.ImportBinding) {
    return readImportedPath(definition.node);
  }
  if (
    definition.type !== TSESLint.Scope.DefinitionType.Variable ||
    definition.parent.kind !== 'const' ||
    definition.node.init === null
  ) {
    return null;
  }
  const source = readVitestPath(definition.node.init, sourceCode, aliases + 1);
  if (source === null || definition.node.id.type === AST_NODE_TYPES.Identifier) {
    return source;
  }
  return [...source, ...readDestructuredPath(definition.name, definition.node.id)];
};

const readSwitchedToFake = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): boolean | null => {
  const [owner, method, ...rest] = readVitestPath(call.callee, sourceCode) ?? [];
  if (rest.length > 0 || !VITEST_OBJECT_NAMES.has(owner ?? null)) {
    return null;
  }
  if (method === 'useFakeTimers') {
    return true;
  }
  return method === 'useRealTimers' ? false : null;
};

const mayRestoreRealTimers = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): boolean => {
  const { kind, callee } = readInvocation(call);
  return kind !== 'bind' && isMethodReference(callee, sourceCode, 'useRealTimers');
};

const readRootName = (callee: TSESTree.Node): string | null => {
  const target = unwrapExpression(callee);
  switch (target.type) {
    case AST_NODE_TYPES.Identifier:
      return target.name;
    case AST_NODE_TYPES.MemberExpression:
      return readRootName(target.object);
    case AST_NODE_TYPES.CallExpression:
      return readRootName(target.callee);
    case AST_NODE_TYPES.TaggedTemplateExpression:
      return readRootName(target.tag);
    default:
      return null;
  }
};

const readCallbackReceiverName = (callback: TSESTree.Node): string | null => {
  const argument = climbWrappers(callback);
  const call = argument.parent;
  return call?.type === AST_NODE_TYPES.CallExpression && call.callee !== argument
    ? readRootName(call.callee)
    : null;
};

const listFrames = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): readonly TimerFrame[] => {
  const callback = findEnclosingFunction(node);
  if (callback === null) {
    return [{ container: sourceCode.ast, phase: 'collect' }];
  }
  const phase = CALLBACK_PHASES.get(readCallbackReceiverName(callback));
  const outer = listFrames(callback, sourceCode);
  return phase === undefined ? outer : [{ container: callback, phase }, ...outer];
};

const findDirectFrame = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): TimerFrame | undefined => {
  const container = findEnclosingFunction(node) ?? sourceCode.ast;
  return listFrames(node, sourceCode).find((frame) => frame.container === container);
};

const isConditionalPart = (node: TSESTree.Node, parent: TSESTree.Node): boolean => {
  switch (parent.type) {
    case AST_NODE_TYPES.LogicalExpression:
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.right === node;
    case AST_NODE_TYPES.AssignmentExpression:
      return parent.right === node && CONDITIONAL_ASSIGNMENT_OPERATORS.has(parent.operator);
    case AST_NODE_TYPES.ConditionalExpression:
      return parent.test !== node;
    case AST_NODE_TYPES.TryStatement:
      return parent.finalizer !== node;
    default:
      return CONDITIONAL_PARENT_TYPES.has(parent.type);
  }
};

const findCertainScope = (node: TSESTree.Node, container: TSESTree.Node): TSESTree.Node | null => {
  const { parent } = node;
  if (node === container || !parent) {
    return container;
  }
  if (isConditionalPart(node, parent)) {
    return node.type === AST_NODE_TYPES.BlockStatement ? node : null;
  }
  return findCertainScope(parent, container);
};

const listPlacements = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): readonly Omit<TimerSwitch, 'position' | 'isFake'>[] => {
  const frame = findDirectFrame(call, sourceCode);
  if (frame === undefined) {
    return [];
  }
  const { container, phase } = frame;
  const certainWithin = findCertainScope(call, container);
  const own = { ...frame, sourceHook: null, certainWithin };
  const suite = HOOK_PHASES.has(phase) ? findDirectFrame(container, sourceCode) : undefined;
  if (suite?.phase !== 'collect') {
    return [own];
  }
  const alwaysPrecedesTests = certainWithin === container && !TEARDOWN_PHASES.has(phase);
  return [
    own,
    {
      container: suite.container,
      phase,
      sourceHook: container,
      certainWithin: alwaysPrecedesTests ? findCertainScope(container, suite.container) : null,
    },
  ];
};

const isCertainAt = ({ certainWithin }: TimerSwitch, node: TSESTree.Node): boolean =>
  certainWithin !== null &&
  certainWithin.range[0] <= node.range[0] &&
  node.range[1] <= certainWithin.range[1];

const readPhase = (
  node: TSESTree.Node,
  frame: TimerFrame,
  sourceCode: TraceState['sourceCode'],
): TimerPhase =>
  frame.phase === 'collect' && findDirectFrame(node, sourceCode) === undefined
    ? 'test'
    : frame.phase;

const listAppliedSwitches = (
  node: TSESTree.Node,
  switches: readonly TimerSwitch[],
  sourceCode: TraceState['sourceCode'],
): readonly TimerSwitch[] => {
  const frames = listFrames(node, sourceCode);
  const [innermost] = frames;
  if (innermost === undefined) {
    return [];
  }
  const phase = readPhase(node, innermost, sourceCode);
  const suites = frames
    .filter((frame) => frame.phase === 'collect')
    .map(({ container }) => container)
    .toReversed();
  const bodies = frames
    .filter((frame) => frame.phase !== 'collect')
    .map(({ container }) => container);
  const candidates = switches
    .filter((candidate) => !candidate.isFake || isCertainAt(candidate, node))
    .toSorted((a, b) => a.position - b.position);
  const isBefore = ({ isFake, position }: TimerSwitch): boolean =>
    isFake ? position <= node.range[0] : position < node.range[1];
  const listHooked = (hookPhase: TimerPhase): readonly TimerSwitch[] =>
    suites.flatMap((suite) =>
      candidates.filter(
        ({ container, sourceHook, phase: switchedIn }) =>
          container === suite && sourceHook !== null && switchedIn === hookPhase,
      ),
    );
  const runsBeside = (candidate: TimerSwitch): boolean =>
    candidate.container === suites.at(-1)
      ? TEARDOWN_PHASES.has(phase) || isBefore(candidate)
      : !TEARDOWN_PHASES.has(phase);
  return [
    ...candidates.filter(
      (candidate) =>
        candidate.phase === 'collect' &&
        suites.includes(candidate.container) &&
        (isBefore(candidate) || (phase !== 'collect' && !candidate.isFake)),
    ),
    ...PRECEDING_HOOK_PHASES[phase].flatMap(listHooked),
    ...listHooked(phase).filter(
      (candidate) => candidate.sourceHook !== innermost.container && runsBeside(candidate),
    ),
    ...candidates.filter(
      (candidate) => bodies.includes(candidate.container) && isBefore(candidate),
    ),
  ];
};

export const newFakeTimerTracker = (sourceCode: TraceState['sourceCode']): FakeTimerTracker => {
  const switches: TimerSwitch[] = [];
  const addSwitch = (call: TSESTree.CallExpression, isFake: boolean): void => {
    switches.push(
      ...listPlacements(call, sourceCode).map((placement) => ({
        ...placement,
        position: call.range[1],
        isFake,
      })),
    );
  };
  return {
    recordSwitch: (call) => {
      const switchedToFake = readSwitchedToFake(call, sourceCode);
      if (switchedToFake !== null || mayRestoreRealTimers(call, sourceCode)) {
        addSwitch(call, switchedToFake ?? false);
      }
      return switchedToFake !== null;
    },
    isFakeAt: (node) => listAppliedSwitches(node, switches, sourceCode).at(-1)?.isFake ?? false,
  };
};
