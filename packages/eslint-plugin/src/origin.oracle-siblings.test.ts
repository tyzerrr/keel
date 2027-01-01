import { describe, expect, it } from 'vitest';
import { renderProgram } from './testing/call-program.ts';
import { listUntracedSiblings } from './testing/call-program-grammar.ts';
import { inspectProgram, NO_FAILURE, splitPrograms, summarize } from './testing/program-oracle.ts';

describe('listPossibleInvocations と listFirstArgumentCalls を実行結果と突き合わせる', () => {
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
