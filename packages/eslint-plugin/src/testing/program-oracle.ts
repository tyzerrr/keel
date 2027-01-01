import type { TSESTree } from '@typescript-eslint/utils';
import { assert } from 'vitest';
import { listFirstArgumentCalls, listPossibleInvocations } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';
import {
  executeProgram,
  MADE_TRAIL,
  PROBE_ARGUMENT,
  PROBE_THIS,
  renderProgram,
} from './call-program.ts';
import type {
  CallProgram,
  ExecutedCall,
  FirstArgument,
  KnownCall,
  ProgramExecution,
  StaticCall,
  StaticReading,
} from './call-program.type.ts';
import { inspectCode } from './inspect-code.ts';

const MAX_TRACED_VARIABLES = 8;

const MUTABLE: TraceOptions = { mutable: true };

const DEFAULT: TraceOptions = {};

const parseProgram = (program: CallProgram) => {
  const code = renderProgram(program);
  const sourceCode = inspectCode(code);
  const calls = [...code.matchAll(/probe\(/g)].map(({ index }) => {
    const probe = sourceCode.getNodeByRangeIndex(index)?.parent;
    const call = probe?.type === 'CallExpression' ? probe.arguments[0] : undefined;
    assert(call?.type === 'CallExpression', '前提条件: probe(呼び出し式) があるはず');
    return call;
  });
  return { sourceCode, calls };
};

const readCall = (
  sourceCode: ReturnType<typeof inspectCode>,
  call: TSESTree.CallExpression,
  options: TraceOptions,
): StaticReading => ({
  calls: listPossibleInvocations(call, sourceCode, options).map((invocation) => ({
    kind: invocation.kind,
    callee: sourceCode.getText(invocation.callee),
    thisArgument:
      invocation.thisArgument === null ? null : sourceCode.getText(invocation.thisArgument),
    arguments: invocation.arguments?.map((argument) => sourceCode.getText(argument)) ?? null,
  })),
  firstArguments: listFirstArgumentCalls(call, sourceCode, options).map(
    ({ callee, thisArgument, firstArgument }) => ({
      callee: sourceCode.getText(callee),
      thisArgument: thisArgument === null ? null : sourceCode.getText(thisArgument),
      arguments: [sourceCode.getText(firstArgument)],
    }),
  ),
});

const readStatically = (
  { sourceCode, calls }: ReturnType<typeof parseProgram>,
  options: TraceOptions,
): StaticReading => {
  const reading = calls.map((call) => readCall(sourceCode, call, options)).at(-1);
  assert(reading !== undefined, '前提条件: probe(呼び出し式) があるはず');
  return reading;
};

const readExpectedKind = (
  form: CallProgram['form'],
  { thisArgument }: FirstArgument,
): StaticCall['kind'] => {
  if (form === 'partial') {
    return 'bind';
  }
  if (form === 'direct' && thisArgument === null) {
    return 'direct';
  }
  return form === 'call' && thisArgument === PROBE_THIS ? 'call' : 'bound';
};

const listDenotedCalls = (
  { reachableFunctions }: ProgramExecution,
  call: FirstArgument,
  opaqueNames: ReadonlySet<string> = new Set(),
): readonly KnownCall[] =>
  reachableFunctions
    .filter(
      ({ text, isBound }) => text === call.callee && !(isBound && opaqueNames.has(call.callee)),
    )
    .map(({ callee }) => ({
      callee,
      thisArgument: call.thisArgument,
      arguments: call.arguments ?? [],
    }));

const newCallKey = ({ callee, thisArgument, arguments: args }: KnownCall): string =>
  JSON.stringify([callee, thisArgument, args]);

const newFirstArgumentKey = (call: KnownCall): string =>
  newCallKey({ ...call, arguments: call.arguments.slice(0, 1) });

const listConcreteKeys = (
  execution: ProgramExecution,
  calls: readonly FirstArgument[],
): ReadonlySet<string> =>
  new Set(
    calls
      .filter((call) => call.arguments !== null)
      .flatMap((call) => listDenotedCalls(execution, call))
      .map(newCallKey),
  );

const isCutTrail = (trail: ExecutedCall['trail']): boolean =>
  new Set(trail).size < trail.length ||
  trail.length > MAX_TRACED_VARIABLES ||
  trail.includes(MADE_TRAIL);

const listRebindableNames = ({ statements }: CallProgram): ReadonlySet<string> =>
  new Set(
    statements
      .filter(({ kind }) =>
        ['let', 'declare', 'assign', 'guarded', 'each', 'element', 'rest'].includes(kind),
      )
      .map(({ name }) => name),
  );

const listOpaqueNames = ({ statements }: CallProgram): ReadonlySet<string> =>
  new Set(
    statements
      .filter(({ kind }) => ['param', 'caught', 'function'].includes(kind))
      .map(({ name }) => name),
  );

const listMissedCalls = (
  execution: ProgramExecution,
  { calls, firstArguments }: StaticReading,
  isUntraceable: (trail: ExecutedCall['trail']) => boolean,
): readonly string[] => {
  const concrete = listConcreteKeys(execution, calls);
  const concreteFirst = listConcreteKeys(execution, firstArguments);
  const unknownCallees = new Set(
    calls
      .filter((call) => call.arguments === null)
      .flatMap(({ callee }) => execution.reachableFunctions.filter(({ text }) => text === callee))
      .map(({ callee }) => callee),
  );
  return execution.executed
    .filter((call) => {
      const isListed =
        concrete.has(newCallKey(call)) &&
        (call.arguments[0] !== PROBE_ARGUMENT || concreteFirst.has(newFirstArgumentKey(call)));
      return !isListed && !(isUntraceable(call.trail) && unknownCallees.has(call.callee));
    })
    .map((call) => `取りこぼし: ${newCallKey(call)}`);
};

const listWrongCalls = (
  execution: ProgramExecution,
  { calls, firstArguments }: StaticReading,
  program: CallProgram,
): readonly string[] => {
  const opaqueNames = listOpaqueNames(program);
  const reachable = new Set(execution.reachableCalls.map(newCallKey));
  const reachableFirst = new Set(execution.reachableCalls.map(newFirstArgumentKey));
  const isWrong = (call: FirstArgument, known: ReadonlySet<string>): boolean => {
    const denoted = listDenotedCalls(execution, call, opaqueNames);
    const isKnown =
      denoted.length > 0
        ? denoted.every((denotedCall) => known.has(newCallKey(denotedCall)))
        : execution.uncallable.includes(call.callee);
    return call.arguments !== null && !isKnown;
  };
  return [
    ...calls.filter(
      (call) => isWrong(call, reachable) || call.kind !== readExpectedKind(program.form, call),
    ),
    ...firstArguments.filter((call) => isWrong(call, reachableFirst)),
  ].map((call) => `誤った具体値: ${JSON.stringify(call)}`);
};

const listNeedlessUnknowns = (
  program: CallProgram,
  { calls }: StaticReading,
): readonly string[] => {
  const hasBind = renderProgram({ ...program, form: 'direct' }).includes('.bind(');
  return calls
    .filter((call) => call.arguments === null && !hasBind)
    .map((call) => `根拠のない不明: ${JSON.stringify(call)}`);
};

export const inspectProgram = (
  program: CallProgram,
): { readonly failures: readonly string[]; readonly concreteKeys: ReadonlySet<string> } => {
  const execution = executeProgram(program);
  assert(execution !== null, '前提条件: 実行の記録が決まった形で返るはず');
  const parsed = parseProgram(program);
  const mutable = readStatically(parsed, MUTABLE);
  const immutable = readStatically(parsed, DEFAULT);
  const rebindable = listRebindableNames(program);
  const failures = [
    ...[
      ...listMissedCalls(execution, mutable, isCutTrail),
      ...listWrongCalls(execution, mutable, program),
      ...listNeedlessUnknowns(program, mutable),
    ].map((failure) => `mutable → ${failure}`),
    ...[
      ...listMissedCalls(
        execution,
        immutable,
        (trail) => isCutTrail(trail) || trail.some((name) => rebindable.has(name)),
      ),
      ...listWrongCalls(execution, immutable, program),
      ...listNeedlessUnknowns(program, immutable),
    ].map((failure) => `既定 → ${failure}`),
  ].map((failure) => `${renderProgram(program)} ${failure}`);
  const concreteKeys = new Set([
    ...[...listConcreteKeys(execution, mutable.calls)].map((key) => `mutable ${key}`),
    ...[...listConcreteKeys(execution, immutable.calls)].map((key) => `既定 ${key}`),
  ]);
  return { failures, concreteKeys };
};

export const summarize = (
  failures: readonly string[],
): { readonly count: number; readonly examples: readonly string[] } => ({
  count: failures.length,
  examples: failures.slice(0, 5),
});

export const NO_FAILURE = { count: 0, examples: [] };

export const PROGRAMS_PER_TEST = 150;

export const splitPrograms = <T>(
  name: string,
  items: readonly T[],
  size: number,
): readonly { readonly name: string; readonly items: readonly T[] }[] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => ({
    name: `${name} (${index + 1})`,
    items: items.slice(index * size, (index + 1) * size),
  }));
