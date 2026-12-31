import { describe, expect, it } from 'vitest';
import { renderProgram } from './testing/call-program.ts';
import {
  listCallFormPrograms,
  listConstPrograms,
  listLongChainPrograms,
} from './testing/call-program-grammar.ts';
import {
  inspectProgram,
  NO_FAILURE,
  PROGRAMS_PER_TEST,
  splitPrograms,
  summarize,
} from './testing/program-oracle.ts';

const PROGRAM_GROUPS = [
  { name: 'const を 2 段重ねた束縛', programs: listConstPrograms(), count: 1764 },
  { name: '呼び出しの書き方', programs: listCallFormPrograms(), count: 288 },
  { name: '追跡の上限をまたぐ別名の鎖', programs: listLongChainPrograms(), count: 1008 },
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
});
