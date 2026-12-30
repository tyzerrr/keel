import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findEnclosingFunction,
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from './ast.ts';
import { climbWrappers, unwrapExpression } from './expression.ts';
import type {
  FakeTimerTracker,
  TimerFrame,
  TimerMode,
  TimerPhase,
  TimerState,
  TimerSwitch,
} from './fake-timers.type.ts';
import { readInvocation } from './invocation.ts';
import { isMethodReference } from './origin.ts';
import type { TraceState, ValueOrigin } from './origin.type.ts';

const VITEST_MODULE = 'vitest';

const PROTOTYPE_KEY = '__proto__';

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

const AWAITED_TIMER_NAMES: readonly string[] = ['setTimeout', 'setInterval'];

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

const readSwitchMethod = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): 'useFakeTimers' | 'useRealTimers' | null => {
  const [owner, method, ...rest] = readVitestPath(call.callee, sourceCode) ?? [];
  if (rest.length > 0 || !VITEST_OBJECT_NAMES.has(owner ?? null)) {
    return null;
  }
  return method === 'useFakeTimers' || method === 'useRealTimers' ? method : null;
};

const listsAwaitedTimers = (node: TSESTree.Node): boolean => {
  const list = unwrapExpression(node);
  if (list.type !== AST_NODE_TYPES.ArrayExpression) {
    return false;
  }
  const names = list.elements.map((element) => readStaticString(unwrapExpression(element)));
  return !names.includes(null) && AWAITED_TIMER_NAMES.every((name) => names.includes(name));
};

const isFalseLiteral = (node: TSESTree.Node): boolean => {
  const value = unwrapExpression(node);
  return value.type === AST_NODE_TYPES.Literal && value.value === false;
};

const keepsAwaitedTimersFake = (property: TSESTree.ObjectLiteralElement): boolean => {
  if (
    property.type === AST_NODE_TYPES.SpreadElement ||
    property.computed ||
    property.kind !== 'init' ||
    property.method
  ) {
    return false;
  }
  const key = readPropertyKeyName(property);
  if (key === 'toFake') {
    return listsAwaitedTimers(property.value);
  }
  if (key === 'shouldAdvanceTime') {
    return isFalseLiteral(property.value);
  }
  return key !== null && key !== 'toNotFake' && key !== PROTOTYPE_KEY;
};

const isFakeTimersArgument = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): boolean => {
  const argument = climbWrappers(node);
  return (
    argument.parent?.type === AST_NODE_TYPES.CallExpression &&
    argument.parent.callee !== argument &&
    readSwitchMethod(argument.parent, sourceCode) === 'useFakeTimers'
  );
};

const readUnsharedConstValue = (
  identifier: TSESTree.Identifier,
  sourceCode: TraceState['sourceCode'],
): TSESTree.Expression | null => {
  const variable = ASTUtils.findVariable(sourceCode.getScope(identifier), identifier);
  const definition = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    definition?.type !== TSESLint.Scope.DefinitionType.Variable ||
    definition.parent.kind !== 'const' ||
    definition.parent.parent.type === AST_NODE_TYPES.ExportNamedDeclaration ||
    definition.node.id.type !== AST_NODE_TYPES.Identifier
  ) {
    return null;
  }
  const isUnshared = variable?.references.every(
    (reference) =>
      reference.init === true ||
      reference.identifier === identifier ||
      isFakeTimersArgument(reference.identifier, sourceCode),
  );
  return isUnshared === true ? definition.node.init : null;
};

const isUndefined = (node: TSESTree.Node, sourceCode: TraceState['sourceCode']): boolean =>
  node.type === AST_NODE_TYPES.Identifier &&
  node.name === 'undefined' &&
  (ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? []).length === 0;

const isFullyFakingConfig = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  aliases = 0,
): boolean => {
  const config = unwrapExpression(node);
  if (config.type === AST_NODE_TYPES.ObjectExpression) {
    return config.properties.every(keepsAwaitedTimersFake);
  }
  if (config.type !== AST_NODE_TYPES.Identifier || aliases > MAX_ALIASES) {
    return false;
  }
  if (isUndefined(config, sourceCode)) {
    return true;
  }
  const value = readUnsharedConstValue(config, sourceCode);
  return value !== null && isFullyFakingConfig(value, sourceCode, aliases + 1);
};

const readSwitchedMode = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): TimerMode | null => {
  const method = readSwitchMethod(call, sourceCode);
  if (method !== 'useFakeTimers') {
    return method === null ? null : 'real';
  }
  const [config] = call.arguments;
  return config === undefined || isFullyFakingConfig(config, sourceCode) ? 'fake' : 'uncertain';
};

const mayCallTimerMethod = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
  method: 'useFakeTimers' | 'useRealTimers',
): boolean => {
  const { kind, callee } = readInvocation(call);
  return kind !== 'bind' && isMethodReference(callee, sourceCode, method);
};

const nextTimerState = (state: TimerState, mode: TimerMode): TimerState => {
  if (mode === 'real' || mode === 'uncertain') {
    return mode;
  }
  if (state === 'uncertain') {
    return 'uncertain';
  }
  return mode === 'fake' ? 'fake' : 'real';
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
): readonly Omit<TimerSwitch, 'position' | 'mode'>[] => {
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

const readModeAt = (timerSwitch: TimerSwitch, node: TSESTree.Node): TimerMode =>
  timerSwitch.mode === 'real' && !isCertainAt(timerSwitch, node) ? 'maybe-real' : timerSwitch.mode;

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
    .filter((candidate) => candidate.mode !== 'fake' || isCertainAt(candidate, node))
    .toSorted((a, b) => a.position - b.position);
  const isBefore = ({ mode, position }: TimerSwitch): boolean =>
    mode === 'fake' ? position <= node.range[0] : position < node.range[1];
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
        (isBefore(candidate) || (phase !== 'collect' && candidate.mode !== 'fake')),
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
  const addSwitch = (call: TSESTree.CallExpression, mode: TimerMode): void => {
    switches.push(
      ...listPlacements(call, sourceCode).map((placement) => ({
        ...placement,
        position: call.range[1],
        mode,
      })),
    );
  };
  return {
    recordSwitch: (call) => {
      const mode = readSwitchedMode(call, sourceCode);
      if (mode !== null) {
        addSwitch(call, mode);
        return true;
      }
      if (mayCallTimerMethod(call, sourceCode, 'useFakeTimers')) {
        addSwitch(call, 'uncertain');
      } else if (mayCallTimerMethod(call, sourceCode, 'useRealTimers')) {
        addSwitch(call, 'maybe-real');
      }
      return false;
    },
    isFakeAt: (node) =>
      listAppliedSwitches(node, switches, sourceCode)
        .map((applied) => readModeAt(applied, node))
        .reduce<TimerState>(nextTimerState, 'real') === 'fake',
  };
};
