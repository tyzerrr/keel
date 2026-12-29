import type { TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { listFirstArgumentCalls, listPossibleInvocations } from './origin.ts';
import type { TraceOptions } from './origin.type.ts';
import {
  executeProgram,
  MADE_TRAIL,
  PROBE_ARGUMENT,
  PROBE_THIS,
  renderProgram,
} from './testing/call-program.ts';
import type {
  CallProgram,
  ExecutedCall,
  FirstArgument,
  KnownCall,
  ProgramExecution,
  StaticCall,
  StaticReading,
} from './testing/call-program.type.ts';
import {
  listCallFormPrograms,
  listConstPrograms,
  listDeepPrograms,
  listKeyedPrograms,
  listLetPrograms,
  listLongChainPrograms,
  listMakerPrograms,
  listPairPrograms,
  listPropertyPrograms,
  listReceivedValuePrograms,
  listUntracedSiblings,
} from './testing/call-program-grammar.ts';
import { inspectCode } from './testing/inspect-code.ts';

const MAX_TRACED_VARIABLES = 8;

const MUTABLE: TraceOptions = { mutable: true };

const DEFAULT: TraceOptions = {};

const parseProgram = (program: CallProgram) => {
  const code = renderProgram(program);
  const sourceCode = inspectCode(code);
  const calls = [...code.matchAll(/probe\(/g)].map(({ index }) => {
    const probe = sourceCode.getNodeByRangeIndex(index)?.parent;
    const call = probe?.type === 'CallExpression' ? probe.arguments[0] : undefined;
    if (call?.type !== 'CallExpression') {
      throw new Error('前提条件: probe(呼び出し式) があるはず');
    }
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
  if (reading === undefined) {
    throw new Error('前提条件: probe(呼び出し式) があるはず');
  }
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

const inspectProgram = (program: CallProgram) => {
  const execution = executeProgram(program);
  if (execution === null) {
    throw new Error('前提条件: 実行の記録が決まった形で返るはず');
  }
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

const summarize = (failures: readonly string[]) => ({
  count: failures.length,
  examples: failures.slice(0, 5),
});

const NO_FAILURE = { count: 0, examples: [] };

const PROGRAMS_PER_TEST = 150;

const splitPrograms = <T>(name: string, items: readonly T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => ({
    name: `${name} (${index + 1})`,
    items: items.slice(index * size, (index + 1) * size),
  }));

const PROGRAM_GROUPS = [
  { name: 'const を 2 段重ねた束縛', programs: listConstPrograms(), count: 1764 },
  { name: '呼び出しの書き方', programs: listCallFormPrograms(), count: 288 },
  { name: '追跡の上限をまたぐ別名の鎖', programs: listLongChainPrograms(), count: 1008 },
  { name: 'let への再代入と循環', programs: listLetPrograms(), count: 1452 },
  { name: '代入以外で値を受け取る変数', programs: listReceivedValuePrograms(), count: 162 },
  { name: '算出キーを含むオブジェクト', programs: listKeyedPrograms(), count: 144 },
  { name: '深いプロパティと伸びる経路', programs: listDeepPrograms(), count: 105 },
  { name: 'プロパティへの代入', programs: listPropertyPrograms(), count: 72 },
  { name: '2 つのプロパティと複数の呼び出し', programs: listPairPrograms(), count: 180 },
  { name: '関数が返す関数', programs: listMakerPrograms(), count: 120 },
];

describe('listPossibleInvocations と listFirstArgumentCalls を実行結果と突き合わせる', () => {
  it.each(PROGRAM_GROUPS)('$name を重複なく列挙する', ({ programs, count }) => {
    expect(programs).toHaveLength(count);
    expect(new Set(programs.map(renderProgram)).size).toBe(count);
  });

  it.each(
    PROGRAM_GROUPS.flatMap(({ name, programs }) =>
      splitPrograms(name, programs, PROGRAMS_PER_TEST),
    ),
  )('$name: 呼び出しを取りこぼさず、誤った具体値も根拠のない不明も返さない', ({ items }) => {
    expect(summarize(items.flatMap((program) => inspectProgram(program).failures))).toEqual(
      NO_FAILURE,
    );
  });

  it.each(splitPrograms('追えない枝の兄弟', listUntracedSiblings(), 10))(
    '$name: 追える枝の候補は変わらず、取りこぼしも誤った具体値もない',
    ({ items }) => {
      const allFailures = items.flatMap(({ base, mixed }) => {
        const expected = [...inspectProgram(base).concreteKeys];
        return mixed.flatMap((program) => {
          const { failures, concreteKeys } = inspectProgram(program);
          return [
            ...failures,
            ...expected
              .filter((key) => !concreteKeys.has(key))
              .map((key) => `${renderProgram(program)} → 巻き添え: ${key}`),
          ];
        });
      });
      expect(summarize(allFailures)).toEqual(NO_FAILURE);
    },
  );
});
