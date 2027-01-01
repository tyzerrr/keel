import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { parseQaMark, parseQaMarkValue, renderQaMark } from './qa-mark.ts';
import { QaCommentBodySchema } from './qa-mark.type.ts';

const TEMPLATES_PATH = resolve(
  import.meta.dirname,
  '../../../.claude/skills/keel-qa-loop/loop-templates.md',
);

const RUN = 'qr_20261231_030200_c0ffee12';
const FIRST_FAIL = 'qr_20261231_021141_deadbeef';
const OLD_RUN = 'qr_20261230_010203_0badcafe';
const TESTED = 'a1'.repeat(20);
const QA_SHA = 'b2'.repeat(20);
const PR_HEAD = 'c3'.repeat(20);
const EVIDENCE = 'd4'.repeat(32);

const EXPECTED = { run: RUN, tested: TESTED, qaSha: QA_SHA, prHead: PR_HEAD };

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

const renderV2 = (change: Readonly<Record<string, unknown>> = {}): string =>
  renderQaMark(parseQaMarkValue({ ...PASSED_VALUE, ...change })._unsafeUnwrap());

const V2_LINE = renderV2();
const LEGACY_LINE = `<!-- keel-qa run=${RUN} tested=${TESTED} qa-sha=${QA_SHA} pr-head=${PR_HEAD} -->`;
const OLD_LEGACY_LINE = LEGACY_LINE.replace(RUN, OLD_RUN);
const OLD_V2_LINE = renderV2({ runId: OLD_RUN });

const LookupSchema = z.object({
  pr: z.number(),
  prHeadRefOid: z.string(),
  expectedTestedBranchHead: z.string(),
  latestQaComment: z
    .object({
      url: z.string(),
      createdAt: z.string(),
      rawMarker: z.string(),
      parsed: z
        .object({
          run: z.string(),
          tested: z.string(),
          qaSha: z.string(),
          prHead: z.string(),
        })
        .strict()
        .nullable(),
    })
    .nullable(),
});

const FAKE_GH = `#!/bin/sh
case "$*" in
  "pr view 660 --repo example/app --json headRefOid --jq .headRefOid") echo ${TESTED} ;;
  "pr view 659 --repo example/app --json number,headRefName,headRefOid,comments") cat "$FAKE_GH_PR" ;;
  *) echo "unexpected gh invocation: $*" >&2; exit 1 ;;
esac
`;

const readLookupCommand = (): string => {
  const blocks = [...readFileSync(TEMPLATES_PATH, 'utf8').matchAll(/^```bash\n([\s\S]*?)^```$/gm)]
    .map((match) => match[1] ?? '')
    .filter((block) => block.includes('latestQaComment:'));
  expect(blocks).toHaveLength(1);
  return blocks
    .join('')
    .replaceAll('<検証実行したブランチのPR番号>', '660')
    .replaceAll('<対象PR番号>', '659')
    .replaceAll('<owner>/<repo>', 'example/app');
};

const lookUp = (bodies: readonly string[]): z.infer<typeof LookupSchema> => {
  const root = mkdtempSync(join(tmpdir(), 'keel-qa-mark-readers-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const prPath = join(root, 'pr.json');
  const ghPath = join(root, 'gh');
  writeFileSync(
    prPath,
    JSON.stringify({
      number: 659,
      headRefName: 'feat/invoices',
      headRefOid: PR_HEAD,
      comments: bodies.map((body, index) => ({
        body,
        url: `https://example.com/comments/${index}`,
        createdAt: `2026-12-31T00:00:0${index}Z`,
      })),
    }),
  );
  writeFileSync(ghPath, FAKE_GH);
  chmodSync(ghPath, 0o755);
  const result = spawnSync('bash', ['-c', `set -euo pipefail\n${readLookupCommand()}`], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, FAKE_GH_PR: prPath },
    timeout: 20_000,
  });
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
  return LookupSchema.parse(JSON.parse(result.stdout));
};

const readLatest = (bodies: readonly string[]) => lookUp(bodies).latestQaComment;

describe('keel-qa-loop の「対象 PR の最新 QA コメント」のコマンド', () => {
  it('今の形式の印から 4 つの値を取り出す', () => {
    expect(lookUp([`${LEGACY_LINE}\n## QA`])).toEqual({
      pr: 659,
      prHeadRefOid: PR_HEAD,
      expectedTestedBranchHead: TESTED,
      latestQaComment: {
        url: 'https://example.com/comments/0',
        createdAt: '2026-12-31T00:00:00Z',
        rawMarker: LEGACY_LINE,
        parsed: EXPECTED,
      },
    });
  });

  it('今の形式の、コミットが分からない印の値をそのまま取り出す', () => {
    const line = `<!-- keel-qa run=${RUN} tested=unknown qa-sha=none pr-head=none -->`;
    expect(readLatest([line])?.parsed).toEqual({
      run: RUN,
      tested: 'unknown',
      qaSha: 'none',
      prHead: 'none',
    });
  });

  it.each([
    { name: '合格', change: {}, expected: EXPECTED },
    {
      name: '揺れのある合格',
      change: {
        prHeadSha: TESTED,
        unverifiedDelta: 'none',
        attempts: 13,
        flaky: 2,
        firstFailRunId: FIRST_FAIL,
        dropped: 10,
      },
      expected: { ...EXPECTED, prHead: TESTED },
    },
    {
      name: '証跡の無い不合格',
      change: { verdict: 'failed', firstFailRunId: RUN, evidence: null },
      expected: EXPECTED,
    },
  ])('renderQaMark が書く v=2 の印から 4 つの値を取り出す: $name', ({ change, expected }) => {
    const line = renderV2(change);
    expect(readLatest([`${line}\n## QA`])).toMatchObject({ rawMarker: line, parsed: expected });
  });

  it.each([
    { name: '今の形式の後に v=2', bodies: [OLD_LEGACY_LINE, V2_LINE], line: V2_LINE },
    { name: 'v=2 の後に今の形式', bodies: [OLD_V2_LINE, LEGACY_LINE], line: LEGACY_LINE },
    { name: '後ろに QA 以外のコメント', bodies: [V2_LINE, `確認\n${OLD_V2_LINE}`], line: V2_LINE },
    { name: '改行が CRLF', bodies: [OLD_LEGACY_LINE, `${V2_LINE}\r\n## QA`], line: V2_LINE },
  ])('新旧が混ざっていても最新のコメントを選ぶ: $name', ({ bodies, line }) => {
    expect(readLatest(bodies)).toMatchObject({ rawMarker: line, parsed: EXPECTED });
  });

  it.each([
    {
      name: '今の形式に v=2 を足しただけ',
      line: LEGACY_LINE.replace('run=', 'v=2 run='),
      code: 'mark_malformed',
    },
    {
      name: '今の形式の末尾に v=2',
      line: LEGACY_LINE.replace(' -->', ' v=2 -->'),
      code: 'mark_malformed',
    },
    { name: '項目が欠けている', line: V2_LINE.replace(' delta=suite', ''), code: 'mark_malformed' },
    {
      name: '項目が重なっている',
      line: V2_LINE.replace(' pr=659', ` pr=659 run=${OLD_RUN}`),
      code: 'mark_malformed',
    },
    {
      name: '知らない項目がある',
      line: V2_LINE.replace(' -->', ' extra=1 -->'),
      code: 'mark_malformed',
    },
    {
      name: '順序が違う',
      line: V2_LINE.replace('v=2 ', '').replace(' -->', ' v=2 -->'),
      code: 'mark_malformed',
    },
    { name: '値が空', line: V2_LINE.replace(`run=${RUN}`, 'run='), code: 'mark_malformed' },
    { name: '= が無い', line: V2_LINE.replace('dropped=0', 'dropped'), code: 'mark_malformed' },
    { name: '空白が 2 つ続く', line: V2_LINE.replace(' pr=', '  pr='), code: 'mark_malformed' },
    {
      name: '途中で切れている',
      line: V2_LINE.slice(0, V2_LINE.indexOf(' delta=')),
      code: 'mark_malformed',
    },
    { name: '閉じていない', line: V2_LINE.replace(' -->', ''), code: 'mark_malformed' },
    { name: '知らない版', line: V2_LINE.replace('v=2', 'v=3'), code: 'mark_version_unsupported' },
  ])('壊れた v=2 の印は、今の形式や前のコメントで読み替えない: $name', ({ line, code }) => {
    const issue = parseQaMark(QaCommentBodySchema.parse(line))._unsafeUnwrapErr();
    expect(issue.code).toBe(code);
    expect(readLatest([OLD_LEGACY_LINE, line])).toMatchObject({ rawMarker: line, parsed: null });
  });

  it.each([
    { name: '項目が欠けている', line: LEGACY_LINE.replace(` pr-head=${PR_HEAD}`, '') },
    { name: '値が空', line: LEGACY_LINE.replace(`run=${RUN}`, 'run=') },
    { name: '閉じていない', line: LEGACY_LINE.replace(' -->', '') },
    { name: '項目が無い', line: '<!-- keel-qa -->' },
  ])('壊れた今の形式の印も、前のコメントで代用しない: $name', ({ line }) => {
    expect(readLatest([OLD_LEGACY_LINE, line])).toMatchObject({ rawMarker: line, parsed: null });
  });

  it.each([
    { name: '空白', line: ` ${V2_LINE}` },
    { name: 'BOM', line: `\uFEFF${V2_LINE}` },
    { name: '引用', line: `> ${V2_LINE}` },
    { name: 'バッククォート', line: `\`${V2_LINE}\`` },
    { name: '今の形式の前の空白', line: ` ${LEGACY_LINE}` },
  ])('印の前に文字があるコメントを飛ばして、前のコメントに戻らない: $name', ({ line }) => {
    const issue = parseQaMark(QaCommentBodySchema.parse(line))._unsafeUnwrapErr();
    expect(issue.code).toBe('mark_malformed');
    expect(readLatest([OLD_LEGACY_LINE, line])).toMatchObject({ rawMarker: line, parsed: null });
  });

  it.each([
    { name: '今の形式', line: LEGACY_LINE.replace(`tested=${TESTED}`, `tested=${TESTED}=x`) },
    { name: 'v=2', line: V2_LINE.replace(`tested=${TESTED}`, `tested=${TESTED}=x`) },
  ])('値の中の = より後ろを切り落とさない: $name', ({ line }) => {
    expect(readLatest([OLD_LEGACY_LINE, line])).toMatchObject({
      rawMarker: line,
      parsed: { ...EXPECTED, tested: `${TESTED}=x` },
    });
  });

  it('1 行目に印のあるコメントが無ければ null を返す', () => {
    expect(readLatest(['確認しました', `引用します\n> ${V2_LINE}`])).toBeNull();
  });
});
