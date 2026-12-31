import { describe, expect, expectTypeOf, it } from 'vitest';
import type { BRAND } from 'zod';
import { type QaRunId, QaRunIdSchema } from './qa.type.ts';
import { isPassingQaMark, parseQaMark, parseQaMarkValue, renderQaMark } from './qa-mark.ts';
import {
  type QaAcceptedVerdict,
  type QaCommentBody,
  QaCommentBodySchema,
  type QaEvidenceSha256,
  type QaMark,
  type QaMarkItem,
  type QaMarkLine,
  QaMarkVerdictSchema,
  type QaRepeatedAttemptCount,
  type QaUnverifiedDelta,
} from './qa-mark.type.ts';
import { QaReportVerdictSchema } from './qa-report.type.ts';

const RUN = 'qr_20261231_030200_c0ffee12';
const FIRST_FAIL = 'qr_20261231_021141_deadbeef';
const TESTED = 'a1'.repeat(20);
const QA_SHA = 'b2'.repeat(20);
const PR_HEAD = 'c3'.repeat(20);
const EVIDENCE = 'd4'.repeat(32);

const PASSED_LINE = `<!-- keel-qa v=2 run=${RUN} tested=${TESTED} qa-sha=${QA_SHA} pr=659 pr-head=${PR_HEAD} delta=suite verdict=passed attempts=1 flaky=0 first-fail=none evidence=github-release:${EVIDENCE} dropped=0 -->`;
const FLAKY_PASSED_LINE = `<!-- keel-qa v=2 run=${RUN} tested=${TESTED} qa-sha=${QA_SHA} pr=659 pr-head=${TESTED} delta=none verdict=passed attempts=13 flaky=2 first-fail=${FIRST_FAIL} evidence=github-release:${EVIDENCE} dropped=10 -->`;
const FAILED_LINE = `<!-- keel-qa v=2 run=${RUN} tested=${TESTED} qa-sha=${QA_SHA} pr=659 pr-head=${PR_HEAD} delta=suite verdict=failed attempts=1 flaky=0 first-fail=${RUN} evidence=none dropped=0 -->`;
const LEGACY_LINE = `<!-- keel-qa run=${RUN} tested=${TESTED} qa-sha=${QA_SHA} pr-head=${PR_HEAD} -->`;

const PASSED_VALUE = {
  runId: RUN,
  testedSha: TESTED,
  qaSha: QA_SHA,
  pr: 659,
  prHeadSha: PR_HEAD,
  unverifiedDelta: 'suite',
  verdict: 'passed',
  attempts: 1,
  flaky: 0,
  firstFailRunId: null,
  evidence: EVIDENCE,
  dropped: 0,
};

const FAILED_VALUE = { ...PASSED_VALUE, verdict: 'failed', firstFailRunId: RUN, evidence: null };

const newBody = (text: string): QaCommentBody => QaCommentBodySchema.parse(text);

const readMark = (text: string): QaMark => parseQaMark(newBody(text))._unsafeUnwrap();

const newMark = (value: unknown): QaMark => parseQaMarkValue(value)._unsafeUnwrap();

const newMalformed = (item: QaMarkItem | null) => ({ code: 'mark_malformed', item });

const replaceItem = (item: QaMarkItem, value: string): string =>
  PASSED_LINE.replace(new RegExp(` ${item}=[^ ]+`), () => ` ${item}=${value}`);

describe('印の生成と解析の往復', () => {
  it('設計で決めた順の 1 行を生成する', () => {
    expect(renderQaMark(newMark(PASSED_VALUE))).toBe(PASSED_LINE);
  });

  it('印の 1 行を、項目ごとの値として読む', () => {
    expect(readMark(PASSED_LINE)).toEqual(PASSED_VALUE);
  });

  it.each(
    QaMarkVerdictSchema.options.flatMap((verdict) => {
      const value = {
        ...PASSED_VALUE,
        verdict,
        firstFailRunId: verdict === 'failed' ? RUN : null,
      };
      return [
        value,
        { ...value, attempts: 3 },
        { ...value, attempts: 3, firstFailRunId: FIRST_FAIL },
        { ...value, attempts: 3, flaky: 2, firstFailRunId: FIRST_FAIL },
        { ...value, unverifiedDelta: 'none', prHeadSha: TESTED },
        { ...value, unverifiedDelta: 'other', dropped: Number.MAX_SAFE_INTEGER },
        { ...value, testedSha: 'e5'.repeat(32), prHeadSha: 'f6'.repeat(32) },
      ];
    }),
  )('生成して解析すると元の値に、もう一度生成すると元の行に戻る: %o', (value) => {
    const line = renderQaMark(newMark(value));

    expect(readMark(line)).toEqual(value);
    expect(renderQaMark(readMark(line))).toBe(line);
  });

  it.each(
    ['failed', 'guard_violation'].flatMap((verdict) =>
      [1, 2].map((attempts) => ({ verdict, attempts })),
    ),
  )(
    '合格でない $verdict は、$attempts 回目の今回の実行が first-fail であることと、証跡なしを表せる',
    ({ verdict, attempts }) => {
      const value = { ...FAILED_VALUE, verdict, attempts };
      const line = renderQaMark(newMark(value));

      expect(line).toContain(` first-fail=${RUN} evidence=none `);
      expect(readMark(line)).toEqual(value);
    },
  );

  it.each([
    { name: '同じ時刻で乱数だけが大きい', firstFailRunId: 'qr_20261231_030200_ffffffff' },
    { name: '同じ時刻で乱数だけが小さい', firstFailRunId: 'qr_20261231_030200_00000000' },
    { name: '1 秒前', firstFailRunId: 'qr_20261231_030159_ffffffff' },
    { name: '前の日の遅い時刻', firstFailRunId: 'qr_20261230_235959_ffffffff' },
  ])('$nameの runId は first-fail にできる', ({ firstFailRunId }) => {
    const value = { ...PASSED_VALUE, attempts: 2, firstFailRunId };

    expect(readMark(renderQaMark(newMark(value)))).toEqual(value);
  });

  it('not_run を除く、報告の判定のすべてを扱う', () => {
    expect(['not_run', ...QaMarkVerdictSchema.options].toSorted()).toEqual(
      QaReportVerdictSchema.options.toSorted(),
    );
  });
});

describe('isPassingQaMark', () => {
  it('passed のときだけ真を返す', () => {
    const marks = QaMarkVerdictSchema.options.map((verdict) =>
      newMark({ ...PASSED_VALUE, verdict, firstFailRunId: verdict === 'failed' ? RUN : null }),
    );

    expect(marks.filter(isPassingQaMark).map(({ verdict }) => verdict)).toEqual(['passed']);
  });

  it('delta がどの値でも、答えを変えない', () => {
    const marks = [
      newMark(PASSED_VALUE),
      newMark({ ...PASSED_VALUE, unverifiedDelta: 'other' }),
      newMark({ ...PASSED_VALUE, unverifiedDelta: 'none', prHeadSha: TESTED }),
    ];

    expect(marks.map(isPassingQaMark)).toEqual([true, true, true]);
  });

  it('検証を通っていない値を、型で受け付けない', () => {
    expectTypeOf(isPassingQaMark).parameter(0).toEqualTypeOf<QaMark>();
    expectTypeOf<{ verdict: 'passed' }>().not.toMatchTypeOf<
      Parameters<typeof isPassingQaMark>[0]
    >();
    expectTypeOf<Omit<QaMark, typeof BRAND>>().not.toMatchTypeOf<
      Parameters<typeof isPassingQaMark>[0]
    >();
  });

  it('delta は、信じてはいけない値だと分かる名前と型で持つ', () => {
    expectTypeOf<QaMark['unverifiedDelta']>().toEqualTypeOf<QaUnverifiedDelta>();
    expectTypeOf<QaMark>().not.toHaveProperty('delta');
  });
});

describe('壊れた印', () => {
  const REPLACEMENTS = [
    ...' 019afgAFz=-_:<>!',
    '\t',
    '\r',
    '\n',
    '\u00a0',
    '\u200b',
    '\uff11',
    '\uff41',
  ];

  const listDamagedLines = (line: string): readonly string[] =>
    Array.from({ length: line.length }, (_, index) => index).flatMap((index) => {
      const head = line.slice(0, index);
      const tail = line.slice(index + 1);
      return [
        head,
        `${head}${tail}`,
        ...REPLACEMENTS.flatMap((character) => [
          `${head}${character}${tail}`,
          `${head}${character}${line.slice(index)}`,
        ]),
      ].filter((damaged) => damaged !== line);
    });

  it('壊す前の印は、合格 2 つと不合格 1 つとして読める', () => {
    expect(
      [PASSED_LINE, FLAKY_PASSED_LINE, FAILED_LINE].map((line) => isPassingQaMark(readMark(line))),
    ).toEqual([true, true, false]);
  });

  it('1 回目で落ちた印は、どの 1 か所を壊しても合格と読まれない', () => {
    const passing = listDamagedLines(FAILED_LINE).filter((damaged) =>
      parseQaMark(newBody(damaged)).map(isPassingQaMark).unwrapOr(false),
    );

    expect(passing).toEqual([]);
  });

  const listMisreadLines = (line: string): readonly string[] => {
    const original = JSON.stringify(readMark(line));
    return listDamagedLines(line).filter((damaged) =>
      parseQaMark(newBody(damaged)).match(
        (mark) => renderQaMark(mark) !== damaged || JSON.stringify(mark) === original,
        () => false,
      ),
    );
  };

  it.each([
    { name: '1 回で合格した印', line: PASSED_LINE },
    { name: '揺れた後に合格した印', line: FLAKY_PASSED_LINE },
    { name: '1 回目で落ちた印', line: FAILED_LINE },
  ])(
    '$name を全位置で消す・置き換える・差し込む・切ると、失敗か、書いてあるとおりの別の値になる',
    ({ line }) => {
      expect(listDamagedLines(line).length).toBeGreaterThan(line.length * 40);
      expect(listMisreadLines(line)).toEqual([]);
    },
  );

  it.each([PASSED_LINE, FLAKY_PASSED_LINE, FAILED_LINE])(
    '途中で切った印は、どの位置でも読めない: %s',
    (line) => {
      const readable = Array.from({ length: line.length }, (_, index) =>
        line.slice(0, index),
      ).filter((truncated) => parseQaMark(newBody(truncated)).isOk());

      expect(readable).toEqual([]);
    },
  );
});

describe('印の版', () => {
  it.each([
    { name: 'v の無い旧版', line: LEGACY_LINE },
    { name: 'v=1', line: PASSED_LINE.replace('v=2', 'v=1') },
    { name: 'v=3', line: PASSED_LINE.replace('v=2', 'v=3') },
    { name: 'v=02', line: PASSED_LINE.replace('v=2', 'v=02') },
    { name: 'v=20', line: PASSED_LINE.replace('v=2', 'v=20') },
    { name: '空の v', line: PASSED_LINE.replace('v=2', 'v=') },
    { name: '大文字の V', line: PASSED_LINE.replace('v=2', 'V=2') },
    { name: '全角の 2', line: PASSED_LINE.replace('v=2', 'v=\uff12') },
    { name: '項目の無い印', line: '<!-- keel-qa -->' },
  ])('$name は、対応していない版として失敗する', ({ line }) => {
    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual({
      code: 'mark_version_unsupported',
    });
  });

  it.each([
    { name: '閉じの無い旧版', line: LEGACY_LINE.slice(0, -' -->'.length) },
    { name: '後ろに文字のある旧版', line: `${LEGACY_LINE}合格` },
    { name: '閉じの無い v=3', line: PASSED_LINE.replace('v=2', 'v=3').slice(0, -1) },
    { name: '値も壊れた v=3', line: replaceItem('pr', '0').replace('v=2', 'v=3') },
  ])('閉じや項目より先に版を見るので、$name は対応していない版として失敗する', ({ line }) => {
    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual({
      code: 'mark_version_unsupported',
    });
  });

  it('v=2 の閉じと項目の両方が壊れていれば、項目より先に閉じの誤りとして失敗する', () => {
    const line = replaceItem('pr', '0').slice(0, -1);

    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual(newMalformed(null));
  });

  it('v が先頭に無ければ、v の書き間違いとして失敗する', () => {
    const line = PASSED_LINE.replace(`v=2 run=${RUN}`, `run=${RUN} v=2`);

    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual(newMalformed('v'));
  });
});

describe('印を読む場所', () => {
  it.each([
    { name: '空の本文', body: '' },
    { name: '2 行目の印', body: `合格しました\n${PASSED_LINE}` },
    { name: '空行の次の印', body: `\n${PASSED_LINE}` },
    { name: 'CRLF の空行の次の印', body: `\r\n${PASSED_LINE}` },
    { name: 'コードブロックの中の印', body: `\`\`\`\n${PASSED_LINE}\n\`\`\`` },
    { name: '名前が続く別の印', body: PASSED_LINE.replace('keel-qa', 'keel-qa-loop') },
    { name: '名前の大文字', body: PASSED_LINE.replace('keel-qa', 'Keel-QA') },
    { name: '空白の無い開始', body: PASSED_LINE.replace('<!-- ', '<!--') },
  ])('1 行目に印が無い（$name）なら、印が無いと答える', ({ body }) => {
    expect(parseQaMark(newBody(body))._unsafeUnwrapErr()).toEqual({ code: 'mark_missing' });
  });

  it('1 行目が不合格の印なら、2 行目に合格の印があっても不合格と読む', () => {
    expect(readMark(`${FAILED_LINE}\n${PASSED_LINE}`).verdict).toBe('failed');
  });

  it('1 行目が壊れた印なら、2 行目の合格の印を読まない', () => {
    const broken = replaceItem('pr', '0');

    expect(parseQaMark(newBody(`${broken}\n${PASSED_LINE}`))._unsafeUnwrapErr()).toEqual(
      newMalformed('pr'),
    );
  });

  it.each(['\n', '\r\n', '\n本文', '\r\n本文\r\n'])(
    '1 行目の改行 %j は LF でも CRLF でも読む',
    (rest) => {
      expect(readMark(`${PASSED_LINE}${rest}`)).toEqual(PASSED_VALUE);
    },
  );

  it.each([
    { name: '改行の無い CR', body: `${PASSED_LINE}\r` },
    { name: 'CR だけの改行', body: `${PASSED_LINE}\r本文` },
    { name: '2 つ続く CR', body: `${PASSED_LINE}\r\r\n` },
    { name: '後ろの空白', body: `${PASSED_LINE} \n本文` },
    { name: '後ろの文字', body: `${PASSED_LINE}合格` },
    { name: '後ろのコメント', body: `${PASSED_LINE}<!-- -->` },
    { name: '並んだ 2 つの印', body: `${PASSED_LINE}${PASSED_LINE}` },
    { name: '空白を挟んだ 2 つの印', body: `${PASSED_LINE} ${PASSED_LINE}` },
    { name: '前の空白', body: ` ${PASSED_LINE}` },
    { name: '前の文字', body: `合格 ${PASSED_LINE}` },
    { name: '前の BOM', body: `\ufeff${PASSED_LINE}` },
    { name: 'バッククォート', body: `\`${PASSED_LINE}\`` },
    { name: '行の区切り文字 U+2028', body: `${PASSED_LINE}\u2028本文` },
  ])('印の前後に余計な文字がある（$name）なら失敗する', ({ body }) => {
    expect(parseQaMark(newBody(body))._unsafeUnwrapErr()).toEqual(newMalformed(null));
  });
});

describe('項目の並び', () => {
  const items = PASSED_LINE.slice('<!-- keel-qa '.length, -' -->'.length).split(' ');
  const renderItems = (tokens: readonly string[]): string => `<!-- keel-qa ${tokens.join(' ')} -->`;

  it.each(items.slice(1).map((token, index) => ({ token, position: index + 1 })))(
    '$token を欠く・重ねる・次と入れ替えると失敗する',
    ({ token, position }) => {
      const before = items.slice(0, position);
      const after = items.slice(position + 1);
      const damaged = [
        [...before, ...after],
        [...before, token, token, ...after],
        [...items.slice(0, position - 1), token, ...items.slice(position - 1, position), ...after],
      ].map(renderItems);

      expect(damaged.map((line) => parseQaMark(newBody(line))._unsafeUnwrapErr().code)).toEqual([
        'mark_malformed',
        'mark_malformed',
        'mark_malformed',
      ]);
    },
  );

  it('欠けた項目の名前を返す', () => {
    const line = PASSED_LINE.replace(' evidence=', ' evidenc=');

    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual(newMalformed('evidence'));
  });

  it.each([
    { name: '途中', line: PASSED_LINE.replace(' pr=', ' note=ok pr='), item: 'pr' as const },
    { name: '末尾', line: PASSED_LINE.replace(' -->', ' note=ok -->'), item: null },
  ])('未知の項目が$nameにあると失敗する', ({ line, item }) => {
    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual(newMalformed(item));
  });

  it.each([
    { name: '2 つの空白', separator: '  ' },
    { name: 'タブ', separator: '\t' },
    { name: '改行しない空白', separator: '\u00a0' },
    { name: '全角の空白', separator: '\u3000' },
  ])('項目の区切りが$nameだと失敗する', ({ separator }) => {
    const line = PASSED_LINE.replace(' pr=', `${separator}pr=`);

    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual(newMalformed('pr'));
  });
});

describe('項目の値の形', () => {
  it.each<{ item: QaMarkItem; values: readonly string[] }>([
    { item: 'run', values: ['none', 'x', RUN.toUpperCase(), `${RUN}\u200b`, `${RUN}/..`] },
    ...(['tested', 'qa-sha', 'pr-head'] as const).map((item) => ({
      item,
      values: [
        '',
        'none',
        'unknown',
        'abc1234',
        'A1'.repeat(20),
        'a1'.repeat(21),
        `${'a1'.repeat(19)}g1`,
        `${'a1'.repeat(19)}a\uff11`,
        `${'a1'.repeat(20)}\u200b`,
        `${'a1'.repeat(20)}\t`,
      ],
    })),
    {
      item: 'pr',
      values: ['', '0', '01', '+1', '-1', '1.0', '1e3', '0x1', '\uff11', '9007199254740992'],
    },
    { item: 'delta', values: ['', 'None', 'app', 'suite,other'] },
    { item: 'verdict', values: ['', 'not_run', 'Passed', 'pass', 'passed\u200b', 'p\u0430ssed'] },
    { item: 'attempts', values: ['', '0', '01', '+1', '-1', '1.5', 'none', '9007199254740992'] },
    { item: 'flaky', values: ['', '00', '+0', '-0', '0.0', 'none'] },
    { item: 'first-fail', values: ['', 'None', 'null', 'x'] },
    {
      item: 'evidence',
      values: [
        '',
        'github-release:',
        'github-release:none',
        EVIDENCE,
        `sha256:${EVIDENCE}`,
        `github-release:${EVIDENCE.toUpperCase()}`,
        `github-release:${EVIDENCE.slice(1)}`,
        `github-release:${EVIDENCE}0`,
        `github-release:github-release:${EVIDENCE}`,
        `https://example.com/${EVIDENCE}`,
      ],
    },
    {
      item: 'dropped',
      values: ['', '00', '01', '+1', '-1', '0.5', '9007199254740992', '9'.repeat(400)],
    },
  ])('$item の形が違えば、値を直さずに、その項目の誤りとして失敗する', ({ item, values }) => {
    const issues = values.map((value) =>
      parseQaMark(newBody(replaceItem(item, value)))._unsafeUnwrapErr(),
    );

    expect(issues).toEqual(values.map(() => newMalformed(item)));
  });
});

describe('項目どうしの整合', () => {
  it.each([
    {
      name: '証跡の無い passed',
      change: { evidence: null },
      items: { evidence: 'none' },
      item: 'evidence' as const,
    },
    {
      name: '証跡の無い passed_with_pending',
      change: { verdict: 'passed_with_pending', evidence: null },
      items: { verdict: 'passed_with_pending', evidence: 'none' },
      item: 'evidence' as const,
    },
    {
      name: 'delta=none なのに tested と pr-head が違う',
      change: { unverifiedDelta: 'none' },
      items: { delta: 'none' },
      item: 'delta' as const,
    },
    {
      name: 'delta=suite なのに tested と pr-head が同じ',
      change: { prHeadSha: TESTED },
      items: { 'pr-head': TESTED },
      item: 'delta' as const,
    },
    {
      name: 'delta=other なのに tested と pr-head が同じ',
      change: { unverifiedDelta: 'other', prHeadSha: TESTED },
      items: { delta: 'other', 'pr-head': TESTED },
      item: 'delta' as const,
    },
    {
      name: '1 回目の passed なのに揺れがある',
      change: { flaky: 1 },
      items: { flaky: '1' },
      item: 'flaky' as const,
    },
    {
      name: '1 回目の failed なのに揺れがある',
      change: { verdict: 'failed', flaky: 1, firstFailRunId: RUN },
      items: { verdict: 'failed', flaky: '1', 'first-fail': RUN },
      item: 'attempts' as const,
    },
    {
      name: '1 回目の passed なのに first-fail がある',
      change: { firstFailRunId: FIRST_FAIL },
      items: { 'first-fail': FIRST_FAIL },
      item: 'attempts' as const,
    },
    {
      name: '1 回目の failed なのに前の実行が first-fail',
      change: { verdict: 'failed', firstFailRunId: FIRST_FAIL },
      items: { verdict: 'failed', 'first-fail': FIRST_FAIL },
      item: 'first-fail' as const,
    },
    {
      name: '1 回目の guard_violation なのに前の実行が first-fail',
      change: { verdict: 'guard_violation', firstFailRunId: FIRST_FAIL },
      items: { verdict: 'guard_violation', 'first-fail': FIRST_FAIL },
      item: 'first-fail' as const,
    },
    {
      name: '1 回目の failed なのに first-fail が無い',
      change: { verdict: 'failed' },
      items: { verdict: 'failed' },
      item: 'first-fail' as const,
    },
    {
      name: '2 回目の failed なのに first-fail が無い',
      change: { verdict: 'failed', attempts: 2 },
      items: { verdict: 'failed', attempts: '2' },
      item: 'first-fail' as const,
    },
    {
      name: '揺れがあるのに first-fail が無い',
      change: { attempts: 2, flaky: 1 },
      items: { attempts: '2', flaky: '1' },
      item: 'flaky' as const,
    },
    {
      name: '揺れがある failed なのに今回の実行が first-fail',
      change: { verdict: 'failed', attempts: 2, flaky: 1, firstFailRunId: RUN },
      items: { verdict: 'failed', attempts: '2', flaky: '1', 'first-fail': RUN },
      item: 'first-fail' as const,
    },
    {
      name: '揺れがある guard_violation なのに今回の実行が first-fail',
      change: { verdict: 'guard_violation', attempts: 2, flaky: 1, firstFailRunId: RUN },
      items: { verdict: 'guard_violation', attempts: '2', flaky: '1', 'first-fail': RUN },
      item: 'first-fail' as const,
    },
    {
      name: 'passed なのに今回の実行が first-fail',
      change: { attempts: 2, firstFailRunId: RUN },
      items: { attempts: '2', 'first-fail': RUN },
      item: 'first-fail' as const,
    },
    {
      name: 'passed_with_pending なのに今回の実行が first-fail',
      change: { verdict: 'passed_with_pending', attempts: 2, firstFailRunId: RUN },
      items: { verdict: 'passed_with_pending', attempts: '2', 'first-fail': RUN },
      item: 'first-fail' as const,
    },
    {
      name: '今回より 1 秒後の実行が first-fail',
      change: { attempts: 2, firstFailRunId: 'qr_20261231_030201_00000000' },
      items: { attempts: '2', 'first-fail': 'qr_20261231_030201_00000000' },
      item: 'first-fail' as const,
    },
    {
      name: '今回より後の日の実行が first-fail',
      change: { attempts: 2, firstFailRunId: 'qr_20270101_000000_00000000' },
      items: { attempts: '2', 'first-fail': 'qr_20270101_000000_00000000' },
      item: 'first-fail' as const,
    },
  ])('$name 印は、作ることも読むこともできない', ({ change, items, item }) => {
    const line = Object.entries(items).reduce(
      (current, [name, value]) =>
        current.replace(new RegExp(` ${name}=[^ ]+`), () => ` ${name}=${value}`),
      PASSED_LINE,
    );

    expect(parseQaMarkValue({ ...PASSED_VALUE, ...change })._unsafeUnwrapErr()).toEqual(
      newMalformed(item),
    );
    expect(parseQaMark(newBody(line))._unsafeUnwrapErr()).toEqual(newMalformed(item));
  });

  it.each([
    { name: '未知の項目', value: { ...PASSED_VALUE, note: 'ok' }, item: null },
    {
      name: '項目の欠け',
      value: { ...PASSED_VALUE, dropped: undefined },
      item: 'dropped' as const,
    },
    { name: '小数', value: { ...PASSED_VALUE, pr: 1.5 }, item: 'pr' as const },
    { name: '安全でない整数', value: { ...PASSED_VALUE, pr: 1e21 }, item: 'pr' as const },
    { name: '文字列の数', value: { ...PASSED_VALUE, attempts: '1' }, item: 'attempts' as const },
    {
      name: '改行入りの SHA',
      value: { ...PASSED_VALUE, qaSha: `${QA_SHA}\n` },
      item: 'qa-sha' as const,
    },
    { name: 'オブジェクトでない値', value: null, item: null },
  ])('値の入口は、$name を拒否する', ({ value, item }) => {
    expect(parseQaMarkValue(value)._unsafeUnwrapErr()).toEqual(newMalformed(item));
  });

  it('検証を通っていない値は、中身が正しくても印の型にならない', () => {
    expectTypeOf<typeof PASSED_VALUE>().not.toMatchTypeOf<QaMark>();
    expectTypeOf<string>().not.toMatchTypeOf<QaMarkLine>();
    expectTypeOf<string>().not.toMatchTypeOf<QaCommentBody>();
    expectTypeOf(renderQaMark).parameter(0).toEqualTypeOf<QaMark>();
  });

  it('合格の印の型は、証跡なしを持てない', () => {
    expectTypeOf<
      Extract<QaMark, { verdict: 'passed' | 'passed_with_pending' }>['evidence']
    >().toEqualTypeOf<QaEvidenceSha256>();
    expectTypeOf<
      Extract<QaMark, { verdict: 'failed' | 'guard_violation' }>['evidence']
    >().toEqualTypeOf<QaEvidenceSha256 | null>();
  });

  it('first-fail の無い印の型は、failed と揺れを持てない', () => {
    type WithoutFailure = Extract<QaMark, { firstFailRunId: null }>;

    expectTypeOf<WithoutFailure['verdict']>().toEqualTypeOf<
      QaAcceptedVerdict | 'guard_violation'
    >();
    expectTypeOf<WithoutFailure['flaky']>().toEqualTypeOf<0>();
  });

  it('1 回目の印の型は揺れを持てず、first-fail のある合格の印の型は 1 回目を持てない', () => {
    expectTypeOf<
      Extract<QaMark, { attempts: 1; firstFailRunId: QaRunId }>['flaky']
    >().toEqualTypeOf<0>();
    expectTypeOf<
      Extract<QaMark, { verdict: QaAcceptedVerdict; firstFailRunId: QaRunId }>['attempts']
    >().toEqualTypeOf<QaRepeatedAttemptCount>();
  });

  it('検証済みの印を書き換えて、型の決まりを破ることはできない', () => {
    const failed = newMark(FAILED_VALUE);
    const passing = { ...failed, verdict: 'passed' as const, evidence: null };

    expectTypeOf(passing).not.toMatchTypeOf<QaMark>();
    expect(Object.isFrozen(failed)).toBe(true);
  });

  const passed = newMark(PASSED_VALUE);
  const sameHead = newMark({ ...PASSED_VALUE, unverifiedDelta: 'none', prHeadSha: TESTED });
  const flaky = newMark({ ...PASSED_VALUE, attempts: 3, flaky: 2, firstFailRunId: FIRST_FAIL });
  const unproven = newMark({ ...PASSED_VALUE, verdict: 'guard_violation', evidence: null });

  it.each<{ name: string; mark: QaMark; item: QaMarkItem }>([
    {
      name: 'runId を first-fail と同じにした合格',
      mark: { ...flaky, runId: flaky.firstFailRunId ?? flaky.runId },
      item: 'first-fail',
    },
    {
      name: 'runId を first-fail より前にした合格',
      mark: { ...flaky, runId: QaRunIdSchema.parse('qr_20261230_000000_c0ffee12') },
      item: 'first-fail',
    },
    {
      name: 'pr-head を tested と同じにした delta=suite',
      mark: { ...passed, prHeadSha: passed.testedSha },
      item: 'delta',
    },
    {
      name: 'tested を別のコミットにした delta=none',
      mark: { ...sameHead, testedSha: sameHead.qaSha },
      item: 'delta',
    },
    {
      name: 'delta だけを none にした印',
      mark: { ...passed, unverifiedDelta: sameHead.unverifiedDelta },
      item: 'delta',
    },
    {
      name: 'Object.assign で verdict を passed にした証跡なしのガード違反',
      mark: Object.assign({ ...unproven }, { verdict: 'passed' as const }),
      item: 'evidence',
    },
    {
      name: 'Object.assign で証跡を消した合格',
      mark: Object.assign({ ...passed }, { evidence: null }),
      item: 'evidence',
    },
  ])('型をすり抜けて整合を崩した印（$name）は、出した行を読むときに拒否する', ({ mark, item }) => {
    expect(parseQaMark(newBody(renderQaMark(mark)))._unsafeUnwrapErr()).toEqual(newMalformed(item));
  });
});

describe('長い入力', () => {
  it.each([
    { name: '空白', code: 'mark_missing', body: ' '.repeat(500_000) },
    {
      name: '開始の繰り返し',
      code: 'mark_version_unsupported',
      body: '<!-- keel-qa '.repeat(40_000),
    },
    {
      name: '印の後の空白',
      code: 'mark_malformed',
      body: `<!-- keel-qa v=2 ${' '.repeat(500_000)} -->`,
    },
    {
      name: '印の後の =',
      code: 'mark_malformed',
      body: `<!-- keel-qa v=2 run=${'='.repeat(500_000)} -->`,
    },
    {
      name: '項目の繰り返し',
      code: 'mark_malformed',
      body: `<!-- keel-qa v=2 ${`run=${RUN} `.repeat(20_000)}-->`,
    },
    { name: '長い数字', code: 'mark_malformed', body: replaceItem('dropped', '1'.repeat(500_000)) },
    { name: '長い SHA', code: 'mark_malformed', body: replaceItem('tested', 'a'.repeat(500_000)) },
    {
      name: '長い証跡',
      code: 'mark_malformed',
      body: replaceItem('evidence', 'github-release:'.repeat(40_000)),
    },
    { name: '改行の繰り返し', code: 'mark_missing', body: '\r\n'.repeat(250_000) },
    {
      name: 'CR の繰り返し',
      code: 'mark_malformed',
      body: `${PASSED_LINE}${'\r'.repeat(500_000)}\n`,
    },
  ])('$name が続く長い本文でも、1 秒以内に失敗を返す', ({ code, body }) => {
    const comment = newBody(body);
    const startedAt = performance.now();

    const result = parseQaMark(comment);

    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(result._unsafeUnwrapErr().code).toBe(code);
  });

  it('印の後ろの本文が長くても、1 行目だけを読む', () => {
    expect(readMark(`${PASSED_LINE}\n${PASSED_LINE.repeat(2_000)}`)).toEqual(PASSED_VALUE);
  });
});
