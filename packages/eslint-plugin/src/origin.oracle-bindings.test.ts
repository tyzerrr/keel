import { describe, expect, it } from 'vitest';
import { renderProgram } from './testing/call-program.ts';
import {
  listDeepPrograms,
  listKeyedPrograms,
  listLetPrograms,
  listMakerPrograms,
  listPairPrograms,
  listPropertyPrograms,
  listReceivedValuePrograms,
} from './testing/call-program-grammar.ts';
import {
  inspectProgram,
  NO_FAILURE,
  PROGRAMS_PER_TEST,
  splitPrograms,
  summarize,
} from './testing/program-oracle.ts';

const PROGRAM_GROUPS = [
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
});
