import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { unwrapExpression } from './expression.ts';
import { newFakeTimerTracker } from './fake-timers.ts';
import { inspectCode } from './testing/inspect-code.ts';

const listCalls = (
  code: string,
  sourceCode: ReturnType<typeof inspectCode>,
): readonly TSESTree.CallExpression[] => {
  const calls = [...code.matchAll(/\(/g)].flatMap(
    ({ index }): readonly TSESTree.CallExpression[] => {
      const node = sourceCode.getNodeByRangeIndex(index);
      return node?.type === AST_NODE_TYPES.CallExpression ? [node] : [];
    },
  );
  return [...new Set(calls)].toSorted((a, b) => a.range[0] - b.range[0] || b.range[1] - a.range[1]);
};

const readProbes = (code: string): readonly boolean[] => {
  const sourceCode = inspectCode(code);
  const calls = listCalls(code, sourceCode);
  const tracker = newFakeTimerTracker(sourceCode);
  const probes = calls.filter((call) => !tracker.recordSwitch(call));
  return probes
    .filter((call) => sourceCode.getText(unwrapExpression(call.callee)) === 'probe')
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
    ['call での切り替え', "it('a', () => { vi.useFakeTimers.call(vi); probe(); });"],
    [
      'Reflect.apply での切り替え',
      "it('a', () => { Reflect.apply(vi.useFakeTimers, vi, []); probe(); });",
    ],
    [
      'bind した関数での切り替え',
      "const fake = vi.useFakeTimers.bind(vi); it('a', () => { fake(); probe(); });",
    ],
    ['再代入のない let の別名', "let v = vi; it('a', () => { v.useFakeTimers(); probe(); });"],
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

  it.each([
    ['undefined', 'vi.useFakeTimers(undefined);'],
    ['空のオブジェクト', 'vi.useFakeTimers({});'],
    ['toFake のないオプション', "vi.useFakeTimers({ now: 0, 'loopLimit': 5 });"],
    ['両方を含む toFake', "vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] });"],
    ['引用符付きのキー', "vi.useFakeTimers({ 'toFake': ['setInterval', `setTimeout`] });"],
    [
      '型のラッパー',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] as const } satisfies Options);",
    ],
    ['const のオプション', 'const options = { now: 0 }; vi.useFakeTimers(options);'],
    [
      'const の別名のオプション',
      "const base = { toFake: ['setTimeout', 'setInterval'] }; const options = base; vi.useFakeTimers(options);",
    ],
    ['shouldAdvanceTime: false', 'vi.useFakeTimers({ shouldAdvanceTime: false });'],
    [
      'shouldAdvanceTime: false を含む const のオプション',
      'const options = { shouldAdvanceTime: false }; vi.useFakeTimers(options);',
    ],
    [
      '両方を含む toFake と shouldAdvanceTime: false',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'], shouldAdvanceTime: false });",
    ],
    ['advanceTimeDelta だけ', 'vi.useFakeTimers({ advanceTimeDelta: 20 });'],
    [
      '繰り返し使う const のオプション',
      'const options = { now: 0 }; vi.useFakeTimers(options); vi.useRealTimers(); vi.useFakeTimers(options);',
    ],
  ])('引数が %s なら偽タイマーを有効とみなす', (_name, enable) => {
    expect(readProbes(`it('a', () => { ${enable} probe(); });`)).toEqual([true]);
  });

  it.each([
    ['Date だけの toFake', "vi.useFakeTimers({ toFake: ['Date'] });"],
    ['setInterval の欠けた toFake', "vi.useFakeTimers({ toFake: ['setTimeout'] });"],
    ['setTimeout の欠けた toFake', "vi.useFakeTimers({ toFake: ['setInterval'] });"],
    ['空の toFake', 'vi.useFakeTimers({ toFake: [] });'],
    ['配列でない toFake', 'vi.useFakeTimers({ toFake: timers });'],
    [
      '変数に入れた配列の toFake',
      "const toFake = ['setTimeout', 'setInterval']; vi.useFakeTimers({ toFake });",
    ],
    [
      '読めない要素を含む toFake',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', name] });",
    ],
    [
      'スプレッドを含む toFake',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', ...rest] });",
    ],
    ['穴のある toFake', "vi.useFakeTimers({ toFake: ['setTimeout', , 'setInterval'] });"],
    [
      '重複した toFake',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'], toFake: ['Date'] });",
    ],
    ['getter の toFake', "vi.useFakeTimers({ get toFake() { return ['Date']; } });"],
    ['toNotFake', "vi.useFakeTimers({ toNotFake: ['setTimeout'] });"],
    ['getter の now', 'vi.useFakeTimers({ get now() { return 0; } });'],
    [
      '一部だけを有効にする getter の now',
      "vi.useFakeTimers({ get now() { vi.useFakeTimers({ toFake: ['Date'] }); return 0; } });",
    ],
    ['setter の now', 'vi.useFakeTimers({ set now(value) {} });'],
    ['メソッドの now', 'vi.useFakeTimers({ now() { return 0; } });'],
    ['__proto__ の toFake', "vi.useFakeTimers({ __proto__: { toFake: ['Date'] } });"],
    ['引用符付きの __proto__', "vi.useFakeTimers({ '__proto__': { toFake: ['Date'] } });"],
    [
      '__proto__ を含む const のオプション',
      "const options = { __proto__: { toFake: ['Date'] } }; vi.useFakeTimers(options);",
    ],
    ['shouldAdvanceTime: true', 'vi.useFakeTimers({ shouldAdvanceTime: true });'],
    ['引用符付きの shouldAdvanceTime', "vi.useFakeTimers({ 'shouldAdvanceTime': true });"],
    ['変数の shouldAdvanceTime', 'vi.useFakeTimers({ shouldAdvanceTime: advances });'],
    ['省略記法の shouldAdvanceTime', 'vi.useFakeTimers({ shouldAdvanceTime });'],
    [
      'const に入れた false の shouldAdvanceTime',
      'const advances = false; vi.useFakeTimers({ shouldAdvanceTime: advances });',
    ],
    [
      'shouldAdvanceTime: true の const のオプション',
      'const options = { shouldAdvanceTime: true }; vi.useFakeTimers(options);',
    ],
    [
      '両方を含む toFake と shouldAdvanceTime: true',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'], shouldAdvanceTime: true });",
    ],
    [
      'advanceTimeDelta と shouldAdvanceTime: true',
      'vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 20 });',
    ],
    ['スプレッドを含むオプション', 'vi.useFakeTimers({ now: 0, ...options });'],
    ['算出キー', "vi.useFakeTimers({ [name]: ['Date'] });"],
    ['引数のスプレッド', 'vi.useFakeTimers(...args);'],
    ['関数の返り値', 'vi.useFakeTimers(newOptions());'],
    ['条件式', 'vi.useFakeTimers(enabled ? { now: 0 } : { now: 1 });'],
    ['宣言のない識別子', 'vi.useFakeTimers(options);'],
    ['null', 'vi.useFakeTimers(null);'],
    ['隠された undefined', 'const undefined = newOptions(); vi.useFakeTimers(undefined);'],
    ['let のオプション', 'let options = { now: 0 }; vi.useFakeTimers(options);'],
    [
      '分岐を含む const のオプション',
      'const options = enabled ? custom : { now: 0 }; vi.useFakeTimers(options);',
    ],
    [
      '分割代入したオプション',
      'const { options } = { options: { now: 0 } }; vi.useFakeTimers(options);',
    ],
    [
      'Date だけの const のオプション',
      "const options = { toFake: ['Date'] }; vi.useFakeTimers(options);",
    ],
    [
      'プロパティを書き換えた const のオプション',
      "const options = { now: 0 }; options.toFake = ['Date']; vi.useFakeTimers(options);",
    ],
    [
      'ほかの関数に渡した const のオプション',
      "const options = { now: 0 }; Object.assign(options, { toFake: ['Date'] }); vi.useFakeTimers(options);",
    ],
    [
      '別名の元を書き換えた const のオプション',
      "const base = { now: 0 }; const options = base; base.toFake = ['Date']; vi.useFakeTimers(options);",
    ],
    ['循環した const のオプション', 'const a = b; const b = a; vi.useFakeTimers(a);'],
    ['自分自身を指す const のオプション', 'const a = a; vi.useFakeTimers(a);'],
  ])('引数が %s なら偽タイマーを有効とみなさない', (_name, enable) => {
    expect(readProbes(`it('a', () => { ${enable} probe(); });`).at(-1)).toBe(false);
  });

  it.each([
    ['export const', 'export const options = { now: 0 };'],
    ['export { }', 'const options = { now: 0 }; export { options };'],
    ['export default', 'const options = { now: 0 }; export default options;'],
    ['export const の別名', 'export const base = { now: 0 }; const options = base;'],
  ])('ほかのモジュールへ公開したオプション（%s）では有効とみなさない', (_name, header) => {
    expect(readProbes(`${header} it('a', () => { vi.useFakeTimers(options); probe(); });`)).toEqual(
      [false],
    );
  });

  it('公開していないファイル直下の const のオプションでは有効とみなす', () => {
    expect(
      readProbes(
        "const options = { now: 0 }; it('a', () => { vi.useFakeTimers(options); probe(); });",
      ),
    ).toEqual([true]);
  });

  it('import したオプションでは偽タイマーを有効とみなさない', () => {
    expect(
      readProbes(
        "import { options } from './options.ts'; it('a', () => { vi.useFakeTimers(options); probe(); });",
      ),
    ).toEqual([false]);
  });

  it.each([
    [
      '一部だけの有効化に続けた全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '外側の beforeEach で一部だけ有効にした後の全部の有効化',
      "beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); }); it('a', () => { vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '実時間に合わせて進む有効化に続けた全部の有効化',
      "it('a', () => { vi.useFakeTimers({ shouldAdvanceTime: true }); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '実時間に合わせて進む有効化から実タイマーへ戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers({ shouldAdvanceTime: true }); vi.useRealTimers(); vi.useFakeTimers(); probe(); });",
      [true],
    ],
    [
      '実タイマーへの復帰を挟んだ全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.useRealTimers(); vi.useFakeTimers(); probe(); });",
      [true],
    ],
    [
      '内側での一部だけの有効化',
      "beforeEach(() => { vi.useFakeTimers(); }); it('a', () => { probe(); vi.useRealTimers(); vi.useFakeTimers({ toFake: ['Date'] }); probe(); });",
      [true, false],
    ],
    [
      '一部だけの有効化から不確実に戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); (enabled ? vi.useRealTimers : noop)(); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '一部だけの有効化から分岐の中で戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); if (cond) { vi.useRealTimers(); } vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '一部だけの有効化から && で戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); cond && vi.useRealTimers(); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '一部だけの有効化から同じ分岐の中で戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); if (cond) { vi.useRealTimers(); vi.useFakeTimers(); probe(); } });",
      [true],
    ],
    [
      '一部だけの有効化から finally で戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); try { noop(); } finally { vi.useRealTimers(); } vi.useFakeTimers(); probe(); });",
      [true],
    ],
    [
      '全部の有効化から不確実に戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers(); (enabled ? vi.useRealTimers : noop)(); probe(); vi.useFakeTimers(); probe(); });",
      [false, true],
    ],
    [
      '分岐の中の一部だけの有効化に続けた全部の有効化',
      "it('a', () => { if (cond) { vi.useFakeTimers({ toFake: ['Date'] }); } vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      'call での一部だけの有効化に続けた全部の有効化',
      "it('a', () => { vi.useFakeTimers.call(vi, { toFake: ['Date'] }); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      'let の別名での一部だけの有効化に続けた全部の有効化',
      "it('a', () => { let enable = vi.useFakeTimers; enable({ toFake: ['Date'] }); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '条件式での一部だけの有効化に続けた全部の有効化',
      "it('a', () => { (enabled ? vi.useFakeTimers : noop)({ toFake: ['Date'] }); vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      '間接的な一部だけの有効化から実タイマーへ戻した後の全部の有効化',
      "it('a', () => { vi.useFakeTimers.call(vi, { toFake: ['Date'] }); vi.useRealTimers(); vi.useFakeTimers(); probe(); });",
      [true],
    ],
    [
      '呼び出すまでの bind した有効化',
      "it('a', () => { const enable = vi.useFakeTimers.bind(vi, { toFake: ['Date'] }); vi.useFakeTimers(); probe(); });",
      [true],
    ],
    [
      '引数での一部だけの有効化',
      "it('a', () => { vi.useFakeTimers(); probe(vi.useFakeTimers({ toFake: ['Date'] })); });",
      [false],
    ],
    [
      'beforeAll での一部だけの有効化を afterEach で戻す',
      "beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); }); afterEach(() => { vi.useRealTimers(); }); it('a', () => { vi.useFakeTimers(); probe(); });",
      [false],
    ],
    [
      'afterEach での一部だけの有効化に続く beforeEach',
      "beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); vi.useFakeTimers({ toFake: ['Date'] }); }); it('a', () => {}); it('b', () => { probe(); });",
      [false],
    ],
    [
      'テストの後ろに直書きした一部だけの有効化',
      "it('a', () => { vi.useFakeTimers(); probe(); }); vi.useFakeTimers({ toFake: ['Date'] });",
      [false],
    ],
  ])('%s を vitest の実行時の動きに合わせて判定する', (_name, code, expected) => {
    expect(readProbes(code)).toEqual(expected);
  });

  it('切り替えの前後で結果が変わる', () => {
    expect(
      readProbes(
        "it('a', () => { probe(); vi.useFakeTimers(); probe(); vi.useRealTimers(); probe(); });",
      ),
    ).toEqual([false, true, false]);
  });

  it.each([
    ['call', 'vi.useRealTimers.call(vi);'],
    ['apply', 'vi.useRealTimers.apply(vi, []);'],
    ['Reflect.apply', 'Reflect.apply(vi.useRealTimers, vi, []);'],
    ['カンマ式', '(0, vi.useRealTimers)();'],
    ['bind の即時呼び出し', 'vi.useRealTimers.bind(vi)();'],
    ['オプショナルチェーン', 'vi?.useRealTimers?.();'],
    ['let の別名', 'let v = vi; v.useRealTimers();'],
    ['再代入した別名', 'let v = other; v = vi; v.useRealTimers();'],
    ['メソッドの let の別名', 'let back = vi.useRealTimers; back();'],
    ['分割代入', 'const { useRealTimers } = vi; useRealTimers();'],
    ['名前を変えた let の分割代入', 'let { useRealTimers: back } = vi; back();'],
    ['残余の分割代入', 'const { fn, ...rest } = vi; rest.useRealTimers();'],
    ['変数に入れた bind', 'const back = vi.useRealTimers.bind(vi); back();'],
    ['別名の call', 'let back = vi.useRealTimers; back.call(vi);'],
    [
      '別の bind も代入される変数',
      'let back = vi.useRealTimers; if (enabled) { back = other.run.bind(other); } back();',
    ],
    ['オブジェクトのプロパティ', 'const timers = { back: vi.useRealTimers }; timers.back();'],
    ['定数のブラケット記法', "const name = 'useRealTimers'; vi[name]();"],
    ['条件式', '(enabled ? vi.useRealTimers : noop)();'],
    ['論理式', '(custom ?? vi.useRealTimers)();'],
    ['二重の型アサーション', '(vi as unknown as Timers).useRealTimers();'],
    ['非 null アサーション', 'vi!.useRealTimers();'],
    ['出どころの分からないオブジェクト', 'const { vi: v } = context; v.useRealTimers();'],
  ])('%s で実タイマーに戻した後は偽タイマーを有効とみなさない', (_name, restore) => {
    expect(
      readProbes(`it('a', () => { vi.useFakeTimers(); probe(); ${restore} probe(); });`),
    ).toEqual([true, false]);
  });

  it.each([
    ['別名 import', "import { vi as v } from 'vitest';", 'v', 'v.useRealTimers();'],
    ['別名 import の call', "import { vi as v } from 'vitest';", 'v', 'v.useRealTimers.call(v);'],
    ['名前空間 import', "import * as t from 'vitest';", 't.vi', 't.vi.useRealTimers();'],
    [
      '名前空間 import の let の別名',
      "import * as t from 'vitest';",
      't.vi',
      'let v = t.vi; v.useRealTimers();',
    ],
  ])('%s で実タイマーに戻した後は偽タイマーを有効とみなさない', (_name, header, owner, restore) => {
    expect(
      readProbes(
        `${header} it('a', () => { ${owner}.useFakeTimers(); probe(); ${restore} probe(); });`,
      ),
    ).toEqual([true, false]);
  });

  it.each([
    [
      '内側の beforeEach での間接的な復帰',
      "beforeEach(() => { vi.useFakeTimers(); }); describe('s', () => { beforeEach(() => { vi.useRealTimers.call(vi); }); it('a', () => { probe(); }); });",
      [false],
    ],
    [
      '有効化に続けた復帰',
      "it('a', () => { vi.useFakeTimers().useRealTimers(); probe(); });",
      [false],
    ],
    [
      '復帰後の再度の有効化',
      "it('a', () => { vi.useFakeTimers(); vi.useRealTimers.call(vi); probe(); vi.useFakeTimers(); probe(); });",
      [false, true],
    ],
    [
      '呼び出すまでの bind',
      "it('a', () => { vi.useFakeTimers(); const back = vi.useRealTimers.bind(vi); probe(); back(); probe(); });",
      [true, false],
    ],
    [
      'afterEach での間接的な復帰',
      "beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers.call(vi); }); it('a', () => { probe(); });",
      [true],
    ],
    [
      '別のメソッドの間接呼び出し',
      "it('a', () => { vi.useFakeTimers(); vi.advanceTimersByTime.call(vi, 1); probe(); });",
      [true],
    ],
  ])('%s を位置どおりに判定する', (_name, code, expected) => {
    expect(readProbes(code)).toEqual(expected);
  });

  it.each([
    ['引数での復帰', 'vi.useFakeTimers(); probe(vi.useRealTimers());', false],
    ['引数での間接的な復帰', 'vi.useFakeTimers(); probe(vi.useRealTimers.call(vi));', false],
    ['呼び出し先での復帰', 'vi.useFakeTimers(); (vi.useRealTimers(), probe)();', false],
    ['復帰の引数', 'vi.useFakeTimers(); vi.useRealTimers(probe());', true],
    ['間接的な復帰の引数', 'vi.useFakeTimers(); vi.useRealTimers.call(vi, probe());', true],
    ['引数での有効化', 'probe(vi.useFakeTimers());', false],
    ['呼び出し先での有効化', '(vi.useFakeTimers(), probe)();', false],
    ['有効化の引数', 'vi.useFakeTimers({ now: probe() });', false],
  ])('同じ式の中の切り替え（%s）を評価順に判定する', (_name, body, expected) => {
    expect(readProbes(`it('a', () => { ${body} });`)).toEqual([expected]);
    expect(readProbes(`describe('s', () => { ${body} });`)).toEqual([expected]);
  });

  it('待機かもしれない呼び出し自身の切り替えは、その呼び出しの判定に使わない', () => {
    const code = "it('a', () => { vi.useFakeTimers(); (enabled ? vi.useRealTimers : probe)(); });";
    const sourceCode = inspectCode(code);
    const tracker = newFakeTimerTracker(sourceCode);
    const calls = listCalls(code, sourceCode);
    calls.forEach((call) => {
      tracker.recordSwitch(call);
    });
    const last = calls.at(-1);
    expect(last && sourceCode.getText(last)).toBe('(enabled ? vi.useRealTimers : probe)()');
    expect(last && tracker.isFakeAt(last)).toBe(true);
  });

  it('new の呼び出し先での復帰の後は、偽タイマーを有効とみなさない', () => {
    const code =
      "it('a', () => { vi.useFakeTimers(); new (vi.useRealTimers(), Promise)((resolve) => setTimeout(resolve, 100)); });";
    const sourceCode = inspectCode(code);
    const tracker = newFakeTimerTracker(sourceCode);
    listCalls(code, sourceCode).forEach((call) => {
      tracker.recordSwitch(call);
    });
    const node = sourceCode.getNodeByRangeIndex(code.indexOf('new '));
    expect(node?.type).toBe(AST_NODE_TYPES.NewExpression);
    expect(node && tracker.isFakeAt(node)).toBe(false);
  });

  it.each([
    ['互いに代入し合う変数', 'let a = b; let b = a; a.useRealTimers(); a(); a.call(b);'],
    ['自分自身への再代入', 'let v = vi; v = v.next; v = v; v.other(); v();'],
    ['bind の循環', 'let run = noop; run = run.bind(vi); run = run.bind(vi); run();'],
    ['自分を含むオブジェクト', 'let o = { ...o, back: o.back }; o.back(); o.back.call(o);'],
    [
      '多数の再代入',
      `let v = vi; ${Array.from({ length: 40 }, () => 'v = v.with(v);').join(' ')} v.other();`,
    ],
  ])('循環した束縛（%s）でも判定が終わる', (_name, cycle) => {
    expect(
      readProbes(
        `it('a', () => { ${cycle} vi.useFakeTimers(); probe(); vi.useRealTimers(); probe(); });`,
      ),
    ).toEqual([true, false]);
  });

  it.each([
    ['有効化', 'vi.useFakeTimers();', true],
    ['一部だけの有効化', "vi.useFakeTimers({ toFake: ['Date'] });", true],
    ['復帰', 'vi.useRealTimers();', true],
    ['タイマーかもしれない呼び出し', '(enabled ? vi.useRealTimers : setTimeout)(run, 10);', false],
    ['有効化かもしれない呼び出し', '(enabled ? vi.useFakeTimers : setTimeout)(run, 10);', false],
    ['無関係な呼び出し', 'setTimeout(run, 10);', false],
  ])('%s が切り替えだけの呼び出しかを返す', (_name, code, expected) => {
    const sourceCode = inspectCode(code);
    const tracker = newFakeTimerTracker(sourceCode);
    expect(listCalls(code, sourceCode).map((call) => tracker.recordSwitch(call))).toEqual([
      expected,
    ]);
  });
});
