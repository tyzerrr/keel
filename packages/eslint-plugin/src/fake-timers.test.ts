import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { newFakeTimerTracker } from './fake-timers.ts';
import { inspectCode } from './testing/inspect-code.ts';

const readProbes = (code: string): readonly boolean[] => {
  const sourceCode = inspectCode(code);
  const calls = [...code.matchAll(/\(/g)].flatMap(
    ({ index }): readonly TSESTree.CallExpression[] => {
      const node = sourceCode.getNodeByRangeIndex(index);
      return node?.type === AST_NODE_TYPES.CallExpression ? [node] : [];
    },
  );
  const tracker = newFakeTimerTracker(sourceCode);
  const probes = calls.filter((call) => !tracker.recordSwitch(call));
  return probes
    .filter((call) => sourceCode.getText(call.callee) === 'probe')
    .map((call) => tracker.isFakeAt(call));
};

describe('newFakeTimerTracker', () => {
  it.each([
    ['vi', "it('a', () => { vi.useFakeTimers(); probe(); });"],
    ['vitest', "it('a', () => { vitest.useFakeTimers(); probe(); });"],
    ['ブラケット記法', "it('a', () => { vi['useFakeTimers'](); probe(); });"],
    ['引数付き', "it('a', () => { vi.useFakeTimers({ now: 0 }); probe(); });"],
    ['ラッパー', "it('a', () => { (vi as any)!.useFakeTimers(); probe(); });"],
    [
      '別名 import',
      "import { vi as v } from 'vitest'; it('a', () => { v.useFakeTimers(); probe(); });",
    ],
    [
      '名前空間 import',
      "import * as t from 'vitest'; it('a', () => { t.vi.useFakeTimers(); probe(); });",
    ],
    ['const の別名', "const v = vi; it('a', () => { v.useFakeTimers(); probe(); });"],
    ['分割代入', "const { useFakeTimers: fake } = vi; it('a', () => { fake(); probe(); });"],
    ['ファイルの先頭', "vi.useFakeTimers(); it('a', () => { probe(); });"],
    [
      '外側の describe',
      "describe('s', () => { vi.useFakeTimers(); it('a', () => { probe(); }); });",
    ],
    [
      'beforeEach',
      "describe('s', () => { beforeEach(() => { vi.useFakeTimers(); }); it('a', () => { probe(); }); });",
    ],
    [
      '後ろに書いた beforeAll',
      "it('a', () => { probe(); }); beforeAll(() => { vi.useFakeTimers(); });",
    ],
    ['it.each', "it.each([1])('a', () => { vi.useFakeTimers(); probe(); });"],
    ['タグ付き it.each', "it.each`a`('a', () => { vi.useFakeTimers(); probe(); });"],
    ['入れ子の関数の中', "it('a', () => { vi.useFakeTimers(); run(() => probe()); });"],
  ])('%s による偽タイマーを有効とみなす', (_name, code) => {
    expect(readProbes(code)).toEqual([true]);
  });

  it.each([
    ['切り替えなし', "it('a', () => { probe(); });"],
    ['呼び出しより後ろ', "it('a', () => { probe(); vi.useFakeTimers(); });"],
    [
      '実タイマーへの復帰後',
      "it('a', () => { vi.useFakeTimers(); vi.useRealTimers(); probe(); });",
    ],
    [
      '内側での実タイマーへの復帰',
      "beforeEach(() => { vi.useFakeTimers(); }); describe('s', () => { beforeEach(() => { vi.useRealTimers(); }); it('a', () => { probe(); }); });",
    ],
    ['別のテスト', "it('a', () => { vi.useFakeTimers(); }); it('b', () => { probe(); });"],
    [
      '別の describe',
      "describe('a', () => { beforeEach(() => { vi.useFakeTimers(); }); }); describe('b', () => { it('t', () => { probe(); }); });",
    ],
    [
      '呼ばれない関数',
      "it('a', () => { const enable = () => { vi.useFakeTimers(); }; probe(); });",
    ],
    ['関数宣言', "function enable() { vi.useFakeTimers(); } it('a', () => { probe(); });"],
    ['afterEach', "afterEach(() => { vi.useFakeTimers(); }); it('a', () => { probe(); });"],
    ['無関係な vi', "const vi = newFake(); it('a', () => { vi.useFakeTimers(); probe(); });"],
    [
      '別モジュールの vi',
      "import { vi } from './vi.ts'; it('a', () => { vi.useFakeTimers(); probe(); });",
    ],
    [
      '型だけの import',
      "import type { vi } from 'vitest'; it('a', () => { vi.useFakeTimers(); probe(); });",
    ],
    ['条件次第の切り替え', "it('a', () => { (enabled ? vi.useFakeTimers : noop)(); probe(); });"],
    ['let の別名', "let v = vi; v = other; it('a', () => { v.useFakeTimers(); probe(); });"],
    ['参照だけ', "it('a', () => { run(vi.useFakeTimers); probe(); });"],
  ])('%s では偽タイマーを有効とみなさない', (_name, code) => {
    expect(readProbes(code)).toEqual([false]);
  });

  it.each([
    [
      '名前空間 import の入れ子の分割代入',
      "import * as t from 'vitest'; it('a', () => { const { vi: { useFakeTimers: fake } } = t; fake(); probe(); });",
    ],
    [
      'デフォルト値付きの分割代入',
      "it('a', () => { const { useFakeTimers: fake = noop } = vi; fake(); probe(); });",
    ],
  ])('%s による偽タイマーを有効とみなす', (_name, code) => {
    expect(readProbes(code)).toEqual([true]);
  });

  it.each([
    [
      'デフォルト値付きの入れ子',
      'const { missing: { useFakeTimers } = { useFakeTimers: () => {} } } = vi; useFakeTimers();',
    ],
    ['入れ子', 'const { other: { useFakeTimers: fake } } = vi; fake();'],
    ['配列', 'const [{ useFakeTimers: fake }] = vi; fake();'],
    ['デフォルト値の中', 'const { fake = ({ useFakeTimers }) => {} } = vi; fake();'],
    ['残余', 'const { ...useFakeTimers } = vi; useFakeTimers();'],
  ])('分割代入（%s）で取り出した別の関数では偽タイマーを有効とみなさない', (_name, enable) => {
    expect(readProbes(`it('a', () => { ${enable} probe(); });`)).toEqual([false]);
  });

  it.each([
    ['決して通らない if', 'if (false) { vi.useFakeTimers(); }'],
    ['if', 'if (cond) { vi.useFakeTimers(); }'],
    ['波括弧のない if', 'if (cond) vi.useFakeTimers();'],
    ['else', 'if (cond) { noop(); } else { vi.useFakeTimers(); }'],
    ['if の中のブロック', 'if (cond) { { vi.useFakeTimers(); } }'],
    ['&&', 'cond && vi.useFakeTimers();'],
    ['??', 'cond ?? vi.useFakeTimers();'],
    ['論理代入', 'cond ||= vi.useFakeTimers();'],
    ['条件演算子の前', 'cond ? vi.useFakeTimers() : noop();'],
    ['条件演算子の後ろ', 'cond ? noop() : vi.useFakeTimers();'],
    ['分割代入のデフォルト値', 'const { a = vi.useFakeTimers() } = cond;'],
    ['try', 'try { mayThrow(); vi.useFakeTimers(); } catch {}'],
    ['catch', 'try { mayThrow(); } catch { vi.useFakeTimers(); }'],
    ['case', 'switch (cond) { case 1: vi.useFakeTimers(); }'],
    ['case のブロック', 'switch (cond) { case 1: { vi.useFakeTimers(); } }'],
    ['for', 'for (const i = 0; cond; ) { vi.useFakeTimers(); }'],
    ['for-of', 'for (const a of list) { vi.useFakeTimers(); }'],
    ['for-in', 'for (const a in list) { vi.useFakeTimers(); }'],
    ['while', 'while (cond) { vi.useFakeTimers(); }'],
    ['do-while', 'do { if (cond) { break; } vi.useFakeTimers(); } while (cond);'],
  ])('条件付きの有効化（%s）は、分岐の外では有効とみなさない', (_name, enable) => {
    expect(readProbes(`it('a', () => { ${enable} probe(); });`)).toEqual([false]);
  });

  it.each([
    ['if', 'if (cond) { vi.useFakeTimers(); probe(); }'],
    ['if の中のブロック', 'if (cond) { { vi.useFakeTimers(); } probe(); }'],
    ['if の中の入れ子', 'if (cond) { vi.useFakeTimers(); if (other) { probe(); } }'],
    ['try', 'try { vi.useFakeTimers(); probe(); } finally { vi.useRealTimers(); }'],
    ['catch', 'try { mayThrow(); } catch { vi.useFakeTimers(); probe(); }'],
    ['finally の後', 'try { mayThrow(); } finally { vi.useFakeTimers(); } probe();'],
    ['case のブロック', 'switch (cond) { case 1: { vi.useFakeTimers(); probe(); } }'],
    ['for-of', 'for (const a of list) { vi.useFakeTimers(); probe(); }'],
    ['分岐の前', 'vi.useFakeTimers(); if (cond) { probe(); }'],
  ])('分岐と同じブロックか、必ず通る場所での有効化（%s）は有効とみなす', (_name, body) => {
    expect(readProbes(`it('a', () => { ${body} });`)).toEqual([true]);
    expect(readProbes(body)).toEqual([true]);
  });

  it.each([
    ['if', 'vi.useFakeTimers(); if (cond) { vi.useRealTimers(); } probe();'],
    ['&&', 'vi.useFakeTimers(); cond && vi.useRealTimers(); probe();'],
    ['同じブロック', 'try { vi.useFakeTimers(); vi.useRealTimers(); probe(); } catch {}'],
    ['内側の if', 'if (a) { vi.useFakeTimers(); if (b) { vi.useRealTimers(); } probe(); }'],
  ])('条件付きの復帰（%s）の後は、偽タイマーを有効とみなさない', (_name, body) => {
    expect(readProbes(`it('a', () => { ${body} });`)).toEqual([false]);
  });

  it.each([
    [
      'beforeEach の中の条件付きの有効化',
      "describe('s', () => { beforeEach(() => { if (cond) { vi.useFakeTimers(); } }); it('a', () => { probe(); }); });",
    ],
    [
      '条件付きで登録した beforeEach',
      "if (cond) { beforeEach(() => { vi.useFakeTimers(); }); } it('a', () => { probe(); });",
    ],
    [
      '&& で登録した beforeEach',
      "cond && beforeEach(() => { vi.useFakeTimers(); }); it('a', () => { probe(); });",
    ],
    [
      '呼ばれない関数の中の beforeEach',
      "const setup = () => { beforeEach(() => { vi.useFakeTimers(); }); }; it('a', () => { probe(); });",
    ],
    [
      'describe の直書きより後に動く beforeEach での復帰',
      "describe('s', () => { vi.useFakeTimers(); beforeEach(() => { vi.useRealTimers(); }); it('a', () => { probe(); }); });",
    ],
    [
      'ファイルの直書きより後に動く beforeEach での復帰',
      "vi.useFakeTimers(); beforeEach(() => { vi.useRealTimers(); }); it('a', () => { probe(); });",
    ],
    [
      '内側の直書きより後に動く外側の beforeEach での復帰',
      "beforeEach(() => { vi.useRealTimers(); }); describe('s', () => { vi.useFakeTimers(); it('a', () => { probe(); }); });",
    ],
    [
      'beforeAll より後に動く beforeEach での復帰',
      "beforeEach(() => { vi.useRealTimers(); }); beforeAll(() => { vi.useFakeTimers(); }); it('a', () => { probe(); });",
    ],
    [
      'beforeEach の中の有効化より前',
      "describe('s', () => { beforeEach(() => { probe(); vi.useFakeTimers(); }); it('a', () => {}); });",
    ],
    [
      'beforeAll の中の有効化より前',
      "describe('s', () => { beforeAll(() => { probe(); vi.useFakeTimers(); }); it('a', () => {}); });",
    ],
    [
      'beforeEach より先に動く beforeAll',
      "beforeEach(() => { vi.useFakeTimers(); }); beforeAll(() => { probe(); }); it('a', () => {});",
    ],
    [
      '有効化する beforeEach より前の beforeEach',
      "beforeEach(() => { probe(); }); beforeEach(() => { vi.useFakeTimers(); }); it('a', () => {});",
    ],
    [
      'beforeEach より先に動く describe の直書き',
      "describe('s', () => { beforeEach(() => { vi.useFakeTimers(); }); probe(); });",
    ],
    [
      'afterEach の中の復帰より後',
      "describe('s', () => { beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); probe(); }); it('a', () => {}); });",
    ],
    [
      'afterAll の中の復帰より後',
      "beforeAll(() => { vi.useFakeTimers(); }); afterAll(() => { vi.useRealTimers(); probe(); }); it('a', () => {});",
    ],
    [
      'ほかの afterEach で復帰する afterEach',
      "beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { probe(); }); afterEach(() => { vi.useRealTimers(); }); it('a', () => {});",
    ],
    [
      'afterEach で復帰した後の afterAll',
      "beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); }); afterAll(() => { probe(); }); it('a', () => {});",
    ],
    [
      'beforeAll だけの有効化を afterEach で戻した後のテスト',
      "beforeAll(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); }); it('a', () => {}); it('b', () => { probe(); });",
    ],
    [
      'beforeAll だけの有効化を同じ afterEach の後ろで戻す',
      "beforeAll(() => { vi.useFakeTimers(); }); afterEach(() => { probe(); vi.useRealTimers(); }); it('a', () => {}); it('b', () => {});",
    ],
    [
      'beforeAll だけの有効化を afterEach で戻した後の beforeEach',
      "beforeAll(() => { vi.useFakeTimers(); }); beforeEach(() => { probe(); }); afterEach(() => { vi.useRealTimers(); }); it('a', () => {}); it('b', () => {});",
    ],
    ['テストの後ろに直書きした有効化', "it('a', () => { probe(); }); vi.useFakeTimers();"],
    [
      'テストの後ろに直書きした復帰',
      "vi.useFakeTimers(); it('a', () => { probe(); }); vi.useRealTimers();",
    ],
    [
      'describe の後ろに直書きした復帰',
      "describe('s', () => { vi.useFakeTimers(); it('a', () => { probe(); }); }); vi.useRealTimers();",
    ],
  ])('vitest の実行順で実タイマーになる位置（%s）を有効とみなさない', (_name, code) => {
    expect(readProbes(code)).toEqual([false]);
  });

  it.each([
    [
      'beforeEach で有効にし afterEach で戻す',
      "beforeEach(() => vi.useFakeTimers()); afterEach(() => vi.useRealTimers()); it('t', () => probe());",
    ],
    [
      'beforeAll で有効にし afterAll で戻す',
      "beforeAll(() => { vi.useFakeTimers(); }); afterAll(() => { vi.useRealTimers(); }); it('t', () => { probe(); });",
    ],
    [
      '条件付きのブロックの中で登録した beforeEach',
      "if (cond) { beforeEach(() => { vi.useFakeTimers(); }); it('a', () => { probe(); }); }",
    ],
    [
      'beforeEach の中の有効化より後',
      "beforeEach(() => { vi.useFakeTimers(); probe(); }); it('a', () => {});",
    ],
    [
      '有効化する beforeEach より後の beforeEach',
      "beforeEach(() => { vi.useFakeTimers(); }); beforeEach(() => { probe(); }); it('a', () => {});",
    ],
    [
      'beforeAll より後に動く beforeEach',
      "beforeEach(() => { probe(); }); beforeAll(() => { vi.useFakeTimers(); }); it('a', () => {});",
    ],
    [
      '先に動く外側の beforeEach',
      "describe('s', () => { beforeEach(() => { probe(); }); it('a', () => {}); }); beforeEach(() => { vi.useFakeTimers(); });",
    ],
    [
      'afterEach の中の復帰より前',
      "beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { probe(); vi.useRealTimers(); }); it('a', () => {});",
    ],
    [
      '後から動く外側の afterEach での復帰',
      "beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); }); describe('s', () => { afterEach(() => { probe(); }); it('a', () => {}); });",
    ],
    [
      'テストから呼ぶ関数',
      "beforeEach(() => { vi.useFakeTimers(); }); const wait = () => { probe(); }; it('a', () => { wait(); });",
    ],
    [
      'describe に直書きした復帰より前の直書き',
      "describe('s', () => { vi.useFakeTimers(); probe(); vi.useRealTimers(); });",
    ],
  ])('vitest の実行順で偽タイマーになる位置（%s）を有効とみなす', (_name, code) => {
    expect(readProbes(code)).toEqual([true]);
  });

  it('切り替えの前後で結果が変わる', () => {
    expect(
      readProbes(
        "it('a', () => { probe(); vi.useFakeTimers(); probe(); vi.useRealTimers(); probe(); });",
      ),
    ).toEqual([false, true, false]);
  });
});
