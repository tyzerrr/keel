import { err, ok, Result } from 'neverthrow';
import {
  type QaAssumptionId,
  type QaCaseStatus,
  type QaCoverageUnavailableReason,
  type QaMismatchedObligation,
  type QaObligation,
  QaObligationIdSchema,
  type QaObligationKind,
  type QaPhaseResult,
  type QaRunCoverage,
  type QaRunReport,
  type QaTestCase,
  type QaTestCategory,
  QaTestCategorySchema,
  type QaTestFailure,
  type QaTitleWarning,
  type QaUnreadableObservation,
} from './qa.type.ts';
import {
  type QaAttemptOutcome,
  QaAttemptOutcomeSchema,
  type QaBrokenRunReason,
  QaBrokenRunReasonSchema,
  type QaOutOfScopeRuns,
} from './qa-attempts.type.ts';
import type {
  QaReportAttemptHistory,
  QaReportAttempts,
  QaReportAttemptsUnavailable,
  QaReportBrokenRun,
} from './qa-attempts-report.type.ts';
import type { QaDelta } from './qa-delta.type.ts';
import {
  type QaEvidenceDrop,
  type QaEvidenceDropReason,
  QaEvidenceDropReasonSchema,
  type QaEvidenceKind,
} from './qa-evidence.type.ts';
import type { QaEvidenceUrl } from './qa-evidence-release.type.ts';
import { compareAssumptionIds } from './qa-guard.ts';
import { redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import {
  AT_SIGN_PATTERN,
  type QaCoverageWaiver,
  type QaMarkdownBlock,
  QaMarkdownBlockSchema,
  type QaMarkdownInline,
  QaMarkdownInlineSchema,
  type QaNoteText,
  QaNoteTextSchema,
  type QaReportErrorCode,
  type QaReportIssue,
  type QaReportLimits,
  QaReportLimitsSchema,
  type QaReportMarkdown,
  QaReportMarkdownSchema,
  QaReportMessageSchema,
  type QaReportTarget,
  type QaReportVerdict,
  type QaTriageEntry,
  type QaTriageNotes,
  QaTriageTestIdSchema,
  type QaTriageVerdict,
  QaTriageVerdictSchema,
  QaWaiverVerdictSchema,
} from './qa-report.type.ts';
import type { QaReportEvidenceNote } from './qa-report-evidence.type.ts';
import { QA_SUITE_ROOT } from './qa-suite-path.ts';

const newInline = (text: string): QaMarkdownInline => QaMarkdownInlineSchema.parse(text);

const newBlock = (text: string): QaMarkdownBlock => QaMarkdownBlockSchema.parse(text);

const inline = (
  strings: TemplateStringsArray,
  ...values: readonly (QaMarkdownInline | number)[]
): QaMarkdownInline =>
  newInline(strings.map((text, index) => `${text}${values[index] ?? ''}`).join(''));

const joinInline = (
  items: readonly QaMarkdownInline[],
  separator: QaMarkdownInline,
): QaMarkdownInline => newInline(items.join(separator));

const MAX_REPORT_LENGTH = 60_000;

const BYTES_PER_KB = 1_000;

const MAX_AHEAD_COMMITS = 20;

const MAX_CHANGED_PATHS = 20;

const MAX_CHANGED_PATH_LENGTH = 200;

const OVERFLOWING_FAILURE_COUNT = 500;

const OVERFLOWING_CASE_COUNT = 2_800;

const MAX_EXPECTATIONS_PER_FAILURE = 10;

const SHORT_SHA_LENGTH = 7;

const MAX_ATTEMPT_ROWS = 20;

const MAX_BROKEN_RUNS = 10;

const MAX_FLAKY_TEST_IDS = 10;

const MAX_FLAKY_TEST_ID_LENGTH = 200;

const MAX_MARKER_VALUE_LENGTH = 64;

const FULL_LIMITS = QaReportLimitsSchema.parse({
  showPhases: true,
  showCoverageLists: true,
  maxCases: null,
  maxFailures: null,
  maxMessageLength: 1_500,
});

const TIGHTEST_LIMITS = QaReportLimitsSchema.parse({
  showPhases: false,
  showCoverageLists: false,
  maxCases: 200,
  maxFailures: 30,
  maxMessageLength: 300,
});

const REDUCTION_STEPS: readonly QaReportLimits[] = [
  FULL_LIMITS,
  { ...FULL_LIMITS, showPhases: false },
  { ...FULL_LIMITS, showPhases: false, maxCases: TIGHTEST_LIMITS.maxCases },
  {
    ...FULL_LIMITS,
    showPhases: false,
    maxCases: TIGHTEST_LIMITS.maxCases,
    showCoverageLists: false,
  },
  { ...TIGHTEST_LIMITS, maxMessageLength: FULL_LIMITS.maxMessageLength },
  TIGHTEST_LIMITS,
];

const CATEGORY_LABELS = {
  H: inline`正常系`,
  V: inline`検証`,
  B: inline`境界値`,
  R: inline`権限`,
  T: inline`テナント越え`,
  S: inline`状態遷移`,
  C: inline`競合・発散`,
  G: inline`仕様ギャップ`,
} satisfies Record<QaTestCategory, QaMarkdownInline>;

const COMMA = inline`, `;

const SLASH = inline` / `;

const EMPTY_LINE = inline``;

const DASH = inline`-`;

const CELL_SEPARATOR = inline` | `;

const TABLE_RULE_CELL = inline`---`;

const PIPE = inline`|`;

const BODY_TAIL_OMISSION = inline`本文の末尾`;

const SMALL_INTEGER_INLINES: readonly QaMarkdownInline[] = Array.from(
  { length: 32 },
  (_, value) => inline`${value}`,
);

const renderCount = (value: number): QaMarkdownInline =>
  SMALL_INTEGER_INLINES[value] ?? inline`${value}`;

const EMPTY_CODE = inline`（空）`;

const STATUS_MARKS = {
  passed: inline`✅`,
  failed: inline`❌`,
  skipped: inline`⏭`,
  not_run: inline`➖`,
} satisfies Record<QaCaseStatus, QaMarkdownInline>;

const OBLIGATION_KIND_LABELS = {
  unauthenticated: inline`未認証`,
  role_allow: inline`ロール許可`,
  role_deny: inline`ロール拒否`,
  cross_tenant: inline`他テナント`,
} satisfies Record<QaObligationKind, QaMarkdownInline>;

const ATTEMPTS_HEADING = inline`### 同じ案件・同じコミットでの QA のやり直し`;

const ATTEMPT_OUTCOME_LABELS = {
  passed: inline`✅ 合格`,
  passed_with_pending: inline`⚠️ 合格（未確定の点あり）`,
  failed: inline`⛔ 不合格`,
  guard_violation: inline`🚫 ガード違反`,
  not_run: inline`❔ 実行不能`,
  unfinished: inline`➖ 終わらなかった`,
  unreadable: inline`❔ 報告を読めない`,
} satisfies Record<QaAttemptOutcome, QaMarkdownInline>;

const UNVERIFIED_OUTCOME_LABELS = {
  passed: null,
  passed_with_pending: null,
  failed: null,
  guard_violation: inline`ガード違反`,
  not_run: inline`実行不能`,
  unfinished: inline`終わらなかった`,
  unreadable: inline`報告を読めない`,
} satisfies Record<QaAttemptOutcome, QaMarkdownInline | null>;

export const QA_BROKEN_RUN_LABELS = {
  start_missing: inline`開始の記録が無い`,
  start_unreadable: inline`開始の記録を読めない`,
  head_sha_invalid: inline`開始の記録のコミットが不正`,
  report_unreadable: inline`報告を読めない`,
  report_inconsistent: inline`報告の内容が食い違う`,
} satisfies Record<QaBrokenRunReason, QaMarkdownInline>;

const IS_REPORT_BROKEN = {
  start_missing: false,
  start_unreadable: false,
  head_sha_invalid: false,
  report_unreadable: true,
  report_inconsistent: true,
} satisfies Record<QaBrokenRunReason, boolean>;

const COVERAGE_HEADING = inline`### 権限マトリクスの網羅`;

const UNPARSED_FEATURE_LABEL = '（タイトル規約外）';

const TRIAGE_HEADING_PATTERN = /^### (.*)$/;

const WAIVER_HEADING_PATTERN = /^### 未実施:(.*)$/;

const TRIAGE_VERDICT_PATTERN = /^- 判定案:(.*)$/;

const BLANK_LINE_PATTERN = /^[ \t]*$/;

const SYMBOL_PATTERN = /[!-/:-?[-`{-~]/g;

const PIPE_PATTERN = /(?<!\\)((?:\\\\)*)\|/g;

const newIssue = (code: QaReportErrorCode, message: string): QaReportIssue => ({
  code,
  message: QaReportMessageSchema.parse(message),
});

const newReportMarkdown = (markdown: string): QaReportMarkdown =>
  QaReportMarkdownSchema.parse(markdown);

const groupByKey = <Item>(
  items: readonly Item[],
  readKey: (item: Item) => string,
): ReadonlyMap<string, readonly Item[]> => {
  const keyed = items
    .map((item) => ({ key: readKey(item), item }))
    .toSorted((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  const starts = keyed.flatMap(({ key }, index) =>
    key === keyed[index - 1]?.key ? [] : [{ key, index }],
  );
  return new Map(
    starts.map(({ key, index }, order) => [
      key,
      keyed.slice(index, starts[order + 1]?.index).map(({ item }) => item),
    ]),
  );
};

const newNoteText = (lines: readonly string[]): QaNoteText => {
  const start = lines.findIndex((line) => !BLANK_LINE_PATTERN.test(line));
  return QaNoteTextSchema.parse(
    lines
      .slice(start === -1 ? lines.length : start)
      .join('\n')
      .trimEnd(),
  );
};

const newNoteBody = (lines: readonly string[]): QaNoteText =>
  newNoteText(lines.filter((line) => !TRIAGE_VERDICT_PATTERN.test(line)));

const parseVerdictLine = <Verdict extends QaTriageVerdict>(params: {
  readonly label: string;
  readonly lines: readonly string[];
  readonly allowed: readonly Verdict[];
}): Result<Verdict, QaReportIssue> => {
  const { label, lines, allowed } = params;
  const verdicts = lines.flatMap((line) => {
    const value = TRIAGE_VERDICT_PATTERN.exec(line)?.[1];
    return value === undefined ? [] : [value.trim()];
  });
  const expected = `"- 判定案: <${allowed.join('|')}>"`;
  if (verdicts.length !== 1) {
    return err(
      newIssue(
        'triage_invalid',
        `${label}: ${expected} の行がちょうど 1 つ必要です（${verdicts.length} 行ありました）`,
      ),
    );
  }
  const verdict = allowed.find((candidate) => candidate === verdicts[0]);
  return verdict === undefined
    ? err(
        newIssue(
          'triage_invalid',
          `${label}: 判定案 "${verdicts[0] ?? ''}" は使えません。${expected} のいずれかを書いてください`,
        ),
      )
    : ok(verdict);
};

const readHeading = (lines: readonly string[], pattern: RegExp): string =>
  (pattern.exec(lines[0] ?? '')?.[1] ?? '').trim();

const parseTriageEntry = (lines: readonly string[]): Result<QaTriageEntry, QaReportIssue> => {
  const testId = QaTriageTestIdSchema.safeParse(readHeading(lines, TRIAGE_HEADING_PATTERN));
  if (!testId.success) {
    return err(newIssue('triage_invalid', '判定案の見出し "### <testId>" に testId がありません'));
  }
  const rest = lines.slice(1);
  return parseVerdictLine({
    label: testId.data,
    lines: rest,
    allowed: QaTriageVerdictSchema.options,
  }).map((verdict) => ({ testId: testId.data, verdict, body: newNoteBody(rest) }));
};

const parseCoverageWaiver = (lines: readonly string[]): Result<QaCoverageWaiver, QaReportIssue> => {
  const obligationId = QaObligationIdSchema.safeParse(readHeading(lines, WAIVER_HEADING_PATTERN));
  if (!obligationId.success) {
    return err(
      newIssue('triage_invalid', '申告の見出し "### 未実施: <必須ケースの id>" に id がありません'),
    );
  }
  const rest = lines.slice(1);
  return parseVerdictLine({
    label: `未実施: ${obligationId.data}`,
    lines: rest,
    allowed: QaWaiverVerdictSchema.options,
  }).map((verdict) => ({ obligationId: obligationId.data, verdict, body: newNoteBody(rest) }));
};

const requireUnique = (params: {
  readonly ids: readonly string[];
  readonly label: string;
}): Result<void, QaReportIssue> => {
  const { ids, label } = params;
  const firstIndexes = new Map(ids.map((id, index): [string, number] => [id, index]).toReversed());
  const duplicated = [...new Set(ids.filter((id, index) => firstIndexes.get(id) !== index))];
  return duplicated.length === 0
    ? ok(undefined)
    : err(newIssue('triage_duplicate', `${label}が複数あります: ${duplicated.join(', ')}`));
};

const isWaiverSection = (lines: readonly string[]): boolean =>
  WAIVER_HEADING_PATTERN.test(lines[0] ?? '');

export const parseQaTriageNotes = (markdown: string): Result<QaTriageNotes, QaReportIssue> => {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const starts = lines.flatMap((line, index) => (TRIAGE_HEADING_PATTERN.test(line) ? [index] : []));
  const sections = starts.map((start, index) => lines.slice(start, starts[index + 1]));
  return Result.combine(
    sections.filter((section) => !isWaiverSection(section)).map(parseTriageEntry),
  )
    .andThen((entries) =>
      Result.combine(sections.filter(isWaiverSection).map(parseCoverageWaiver)).map((waivers) => ({
        preface: newNoteText(lines.slice(0, starts[0])),
        entries,
        waivers,
      })),
    )
    .andThen((notes) =>
      requireUnique({
        ids: notes.entries.map((entry) => entry.testId),
        label: '同じ testId の判定案',
      })
        .andThen(() =>
          requireUnique({
            ids: notes.waivers.map((waiver) => waiver.obligationId),
            label: '同じ id の未実施の申告',
          }),
        )
        .map(() => notes),
    );
};

export const checkQaTriageCoverage = (params: {
  readonly notes: QaTriageNotes | null;
  readonly failedIds: readonly string[];
  readonly requireAll: boolean;
}): Result<void, QaReportIssue> => {
  const triagedIds: readonly string[] = params.notes?.entries.map((entry) => entry.testId) ?? [];
  const triaged = new Set(triagedIds);
  const failed = new Set(params.failedIds);
  const unknown = triagedIds.filter((testId) => !failed.has(testId));
  if (unknown.length > 0) {
    return err(
      newIssue(
        'triage_unknown_test',
        `失敗していないテストの判定案があります: ${unknown.join(', ')}`,
      ),
    );
  }
  const missing = params.failedIds.filter((testId) => !triaged.has(testId));
  return params.requireAll && missing.length > 0
    ? err(
        newIssue(
          'triage_missing',
          `判定案の無い失敗があります。--notes のファイルに追記してください: ${missing.join(', ')}`,
        ),
      )
    : ok(undefined);
};

const listCoverageGaps = (coverage: QaRunCoverage): readonly QaMarkdownInline[] =>
  coverage.status === 'unavailable'
    ? [inline`権限マトリクス判定不能`]
    : [
        ...(coverage.untested.length === 0
          ? []
          : [inline`権限マトリクス未実施 ${coverage.untested.length} 件`]),
        ...(coverage.total === 0 ? [inline`権限マトリクス必須 0 件`] : []),
        ...(coverage.unreadable.length === 0
          ? []
          : [inline`観測を読めないテスト ${coverage.unreadable.length} 件`]),
      ];

const hasOpenPoints = ({ tests, coverage }: QaRunReport): boolean =>
  tests.pending.length > 0 || listCoverageGaps(coverage).length > 0;

const joinPending = (
  pending: readonly QaAssumptionId[],
  localPaths: QaLocalPaths,
): QaMarkdownInline =>
  joinInline(
    pending.map((id) => renderText(id, localPaths)),
    COMMA,
  );

const listOpenPoints = (
  { tests, coverage }: QaRunReport,
  localPaths: QaLocalPaths,
): readonly QaMarkdownInline[] => [
  ...(tests.pending.length === 0
    ? []
    : [inline`人間承認待ち: ${joinPending(tests.pending, localPaths)}`]),
  ...listCoverageGaps(coverage),
];

export const classifyQaReportVerdict = (report: QaRunReport): QaReportVerdict => {
  if (report.ok) {
    return hasOpenPoints(report) ? 'passed_with_pending' : 'passed';
  }
  return report.category === 'check_failed'
    ? 'failed'
    : report.category === 'guard_violation'
      ? 'guard_violation'
      : 'not_run';
};

const describeVerdict = (report: QaRunReport, localPaths: QaLocalPaths): QaMarkdownInline => {
  const headings = {
    passed: inline`✅ 合格`,
    passed_with_pending: inline`⚠️ 合格（${joinInline(listOpenPoints(report, localPaths), SLASH)}）`,
    failed: inline`⛔ 不合格（失敗 ${report.tests.failed} 件）`,
    guard_violation: inline`🚫 ガード違反`,
    not_run: inline`❔ 実行不能（${renderText(report.category, localPaths)}）`,
  } satisfies Record<QaReportVerdict, QaMarkdownInline>;
  return headings[classifyQaReportVerdict(report)];
};

const redactText = (text: string, localPaths: QaLocalPaths): string =>
  (localPaths.projects.length === 0 && localPaths.homes.length === 0) || !text.includes('/')
    ? text
    : redactLocalPaths(text, localPaths);

const joinLines = (text: string): string => {
  const lines = text.replace(/[\r\n]\s*/g, '\n').split('\n');
  return lines.map((line, index) => (index < lines.length - 1 ? line.trimEnd() : line)).join(' ');
};

const renderText = (text: string, localPaths: QaLocalPaths): QaMarkdownInline =>
  newInline(
    joinLines(redactText(text, localPaths)).trim().replace(SYMBOL_PATTERN, String.raw`\$&`),
  );

const renderQuote = (text: QaNoteText, localPaths: QaLocalPaths): readonly QaMarkdownBlock[] =>
  text.length === 0
    ? []
    : redactText(text, localPaths)
        .replaceAll('<', '＜')
        .split('\n')
        .map((line) => newBlock(line.length === 0 ? '>' : `> ${line}`));

const longestBacktickRun = (text: string): number =>
  [...text.matchAll(/`+/g)].reduce((longest, match) => Math.max(longest, match[0].length), 0);

const renderCodeSpan = (text: string, localPaths: QaLocalPaths): QaMarkdownInline => {
  const line = joinLines(redactText(text, localPaths));
  if (line.length === 0) {
    return EMPTY_CODE;
  }
  const longest = longestBacktickRun(line);
  const delimiter = '`'.repeat(longest + 1);
  const padding = longest === 0 ? '' : ' ';
  return newInline(`${delimiter}${padding}${line}${padding}${delimiter}`);
};

const renderCodeBlock = (text: string): readonly QaMarkdownBlock[] => {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(text) + 1));
  return [`${fence}text`, text, fence].map(newBlock);
};

const escapeCell = (cell: QaMarkdownInline): QaMarkdownInline =>
  cell.includes('|') ? newInline(cell.replace(PIPE_PATTERN, String.raw`$1\|`)) : cell;

const renderRow = (cells: readonly QaMarkdownInline[]): QaMarkdownInline =>
  newInline(`| ${cells.map(escapeCell).join(CELL_SEPARATOR)} |`);

const renderTable = (params: {
  readonly header: readonly QaMarkdownInline[];
  readonly rows: readonly (readonly QaMarkdownInline[])[];
}): readonly QaMarkdownInline[] => [
  renderRow(params.header),
  inline`|${joinInline(
    params.header.map(() => TABLE_RULE_CELL),
    PIPE,
  )}|`,
  ...params.rows.map(renderRow),
];

const renderMarkerValue = (value: string, localPaths: QaLocalPaths): QaMarkdownInline => {
  const safe = redactText(value, localPaths)
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, MAX_MARKER_VALUE_LENGTH);
  return newInline(safe.length === 0 ? 'invalid' : safe);
};

const renderMarker = (params: {
  readonly report: QaRunReport;
  readonly testedSha: string;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): QaMarkdownInline => {
  const { report, testedSha, target, localPaths } = params;
  const run = renderMarkerValue(report.runId, localPaths);
  const tested = renderMarkerValue(testedSha, localPaths);
  const qaSha = renderMarkerValue(report.guard.qaSha ?? 'none', localPaths);
  const prHead = renderMarkerValue(target?.headSha ?? 'none', localPaths);
  return inline`<!-- keel-qa run=${run} tested=${tested} qa-sha=${qaSha} pr-head=${prHead} -->`;
};

const renderDetails = (
  summary: QaMarkdownInline,
  body: readonly QaMarkdownBlock[],
): readonly QaMarkdownBlock[] => [
  inline`<details><summary>${summary}</summary>`,
  inline``,
  ...body,
  inline``,
  inline`</details>`,
];

const truncateText = (text: string, maxLength: number): string => {
  const characters = [...text];
  return characters.length <= maxLength ? text : `${characters.slice(0, maxLength).join('')}…`;
};

const renderTenths = (value: number): QaMarkdownInline => newInline(value.toFixed(1));

const formatDuration = (durationMs: number | null): QaMarkdownInline => {
  if (durationMs === null) {
    return DASH;
  }
  return durationMs < 1_000
    ? inline`${durationMs}ms`
    : inline`${renderTenths(durationMs / 1_000)}s`;
};

const describeGuard = (report: QaRunReport, localPaths: QaLocalPaths): QaMarkdownInline => {
  if (report.guard.ok) {
    return inline`✅ 違反なし`;
  }
  const reason =
    report.error === null ? inline`` : inline`: ${renderText(report.error.message, localPaths)}`;
  const { protectedDiff } = report.guard;
  const diff =
    protectedDiff.length === 0
      ? inline``
      : inline`（${joinInline(
          protectedDiff.map((path) => renderCodeSpan(path, localPaths)),
          COMMA,
        )}）`;
  return inline`🚫 違反あり${reason}${diff}`;
};

const describeCoverage = (coverage: QaRunCoverage, localPaths: QaLocalPaths): QaMarkdownInline => {
  if (coverage.status === 'unavailable') {
    return inline`判定できず（${renderText(coverage.reason, localPaths)}）`;
  }
  const { total, covered, mismatched, untested, unreadable } = coverage;
  return joinInline(
    [
      inline`必須 ${total} 件`,
      inline`宣言どおり ${covered.length}`,
      inline`宣言と不一致 ${mismatched.length}`,
      inline`未実施 ${untested.length}`,
      ...(unreadable.length === 0 ? [] : [inline`観測を読めないテスト ${unreadable.length} 件`]),
    ],
    SLASH,
  );
};

const renderTargetRows = (
  target: QaReportTarget | null,
  localPaths: QaLocalPaths,
): readonly (readonly QaMarkdownInline[])[] =>
  target === null
    ? []
    : [
        [
          inline`対象 PR`,
          inline`#${target.pr}（head ${renderCodeSpan(target.headSha, localPaths)}）`,
        ],
        [
          inline`PR head との差`,
          target.ahead.length === 0
            ? inline`なし（PR head そのものを検証）`
            : inline`PR head より **${target.ahead.length} コミット先**を検証（下記）`,
        ],
      ];

const joinCounts = (
  counts: readonly { readonly label: QaMarkdownInline; readonly count: number }[],
  unit: QaMarkdownInline,
): QaMarkdownInline =>
  joinInline(
    counts
      .filter(({ count }) => count > 0)
      .map(({ label, count }) => inline`${label} ${count} ${unit}`),
    SLASH,
  );

const EVIDENCE_KIND_LABELS = {
  full: inline`画面と trace を含む種類`,
  text: inline`文章だけの種類`,
} satisfies Record<QaEvidenceKind, QaMarkdownInline>;

const DROP_REASON_LABELS = {
  symbolic_link: inline`シンボリックリンク`,
  hard_link: inline`ハードリンク`,
  not_regular_file: inline`通常のファイルでない`,
  unreadable: inline`読めない`,
  name_unsupported: inline`使えない名前`,
  too_large: inline`大きすぎる`,
  bundle_too_large: inline`合計が上限を超える`,
  too_many_files: inline`数が上限を超える`,
  not_an_image: inline`画像でない`,
  trace_unreadable: inline`trace の中を確かめられない`,
  secret_found: inline`既知の秘密がある`,
} satisfies Record<QaEvidenceDropReason, QaMarkdownInline>;

const newLinkTarget = (url: QaEvidenceUrl): QaMarkdownInline => newInline(`<${new URL(url).href}>`);

const describeEvidence = (
  evidence: QaReportEvidenceNote,
  localPaths: QaLocalPaths,
): QaMarkdownInline => {
  if (evidence.status === 'omitted') {
    return inline`なし（\`--no-evidence\`）`;
  }
  const { assetName, url, kind, bytes } = evidence;
  return inline`[${renderCodeSpan(assetName, localPaths)}](${newLinkTarget(url)})（${EVIDENCE_KIND_LABELS[kind]}、${Math.ceil(bytes / BYTES_PER_KB)} KB）`;
};

const renderDroppedEvidence = (dropped: readonly QaEvidenceDrop[]): readonly QaMarkdownBlock[] => {
  const counts = QaEvidenceDropReasonSchema.options.map((target) => ({
    label: DROP_REASON_LABELS[target],
    count: dropped.filter(({ reason }) => reason === target).length,
  }));
  return dropped.length === 0
    ? []
    : [
        inline`> 証跡に入れなかったもの: ${dropped.length} 件（${joinCounts(counts, inline`件`)}）。パスは、証跡の中の \`manifest.json\` にあります。`,
      ];
};

const renderEvidenceNotice = (
  evidence: QaReportEvidenceNote | null,
): readonly QaMarkdownBlock[] => {
  if (evidence === null) {
    return [];
  }
  return evidence.status === 'published'
    ? renderDroppedEvidence(evidence.dropped)
    : [
        inline`> ⚠️ **証跡なしで投稿しています。** 実行の報告・ログ・画面を、この PR から確かめることはできません。`,
      ];
};

const renderSummary = (params: {
  readonly report: QaRunReport;
  readonly evidence: QaReportEvidenceNote | null;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { report, target, evidence, localPaths } = params;
  const { git, guard, tests } = report;
  const dirtyMark = git.dirty ? inline`（未コミット変更あり）` : inline``;
  return renderTable({
    header: [inline`項目`, inline`値`],
    rows: [
      ...renderTargetRows(target, localPaths),
      [
        inline`QA 実行コミット`,
        inline`${renderCodeSpan(git.sha ?? 'unknown', localPaths)}${dirtyMark}`,
      ],
      [
        inline`QA_SHA（凍結スイート）`,
        guard.qaSha === null ? inline`未指定` : renderCodeSpan(guard.qaSha, localPaths),
      ],
      [inline`実行 ID`, renderCodeSpan(report.runId, localPaths)],
      ...(evidence === null ? [] : [[inline`証跡`, describeEvidence(evidence, localPaths)]]),
      [
        inline`終了コード`,
        inline`${renderCodeSpan(String(report.exitCode), localPaths)}（${renderCodeSpan(report.category, localPaths)}）`,
      ],
      [
        inline`テスト`,
        inline`listed ${tests.listed} / executed ${tests.executed} / passed ${tests.passed} / failed ${tests.failed} / skipped ${tests.skipped}`,
      ],
      [inline`改ざんガード`, describeGuard(report, localPaths)],
      [inline`権限マトリクス`, describeCoverage(report.coverage, localPaths)],
      [
        inline`人間承認待ち（\`@pending\`）`,
        tests.pending.length === 0 ? inline`なし` : joinPending(tests.pending, localPaths),
      ],
    ],
  });
};

const shortenSha = (sha: string, localPaths: QaLocalPaths): QaMarkdownInline =>
  renderCodeSpan(redactText(sha, localPaths).slice(0, SHORT_SHA_LENGTH), localPaths);

const renderAheadNotice = (params: {
  readonly testedSha: string;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { testedSha, target, localPaths } = params;
  if (target === null || target.ahead.length === 0) {
    return [];
  }
  const { pr, ahead } = target;
  const rest = ahead.length - MAX_AHEAD_COMMITS;
  return [
    inline`> ⚠️ この結果は PR #${pr} の head そのものではなく、その上に ${ahead.length} コミットを積んだ ${shortenSha(testedSha, localPaths)} に対するものです。下のコミットが取り込まれるまで、この PR 単体には当てはまりません。`,
    inline`>`,
    ...ahead
      .slice(0, MAX_AHEAD_COMMITS)
      .map(
        ({ sha, subject }) =>
          inline`> - ${shortenSha(sha, localPaths)} ${renderText(subject, localPaths)}`,
      ),
    ...(rest > 0 ? [inline`> - …ほか ${rest} 件`] : []),
  ];
};

const renderDeltaNotice = (params: {
  readonly target: QaReportTarget | null;
  readonly delta: QaDelta | null;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { target, delta, localPaths } = params;
  if (target === null || delta?.kind !== 'other' || delta.reason !== 'not_suite_file') {
    return [];
  }
  const { paths } = delta;
  const rest = paths.length - MAX_CHANGED_PATHS;
  return [
    inline`> ⚠️ **PR の head から、QA スイート（${renderCodeSpan(`${QA_SUITE_ROOT}/`, localPaths)}）のテスト以外も変わっています（${paths.length} 件）。** この合否は、PR #${target.pr} だけの内容に対するものではありません。`,
    inline`>`,
    ...paths
      .slice(0, MAX_CHANGED_PATHS)
      .map(
        (path) =>
          inline`> - ${renderCodeSpan(truncateText(redactText(path, localPaths), MAX_CHANGED_PATH_LENGTH), localPaths)}`,
      ),
    ...(rest > 0 ? [inline`> - …ほか ${rest} 件`] : []),
  ];
};

const renderFlakyTestId = (testId: string, localPaths: QaLocalPaths): QaMarkdownInline =>
  renderText(truncateText(redactText(testId, localPaths), MAX_FLAKY_TEST_ID_LENGTH), localPaths);

const describeFlakyTests = (
  testIds: readonly string[],
  localPaths: QaLocalPaths,
): QaMarkdownInline => {
  if (testIds.length === 0) {
    return inline`: 0 件`;
  }
  const rest = testIds.length - MAX_FLAKY_TEST_IDS;
  const shown = joinInline(
    testIds.slice(0, MAX_FLAKY_TEST_IDS).map((testId) => renderFlakyTestId(testId, localPaths)),
    COMMA,
  );
  return inline`（${testIds.length} 件）: ${shown}${rest > 0 ? inline` ほか ${rest} 件` : EMPTY_LINE}`;
};

const renderAttemptWarning = (params: {
  readonly history: QaReportAttemptHistory;
  readonly accepted: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { history, accepted, localPaths } = params;
  const { attempts, flaky, firstFailRunId } = history.mark;
  return firstFailRunId === null || (flaky === 0 && !accepted)
    ? []
    : [
        inline`> ⚠️ **同じコミットで QA の結果が変わっています。** この実行は ${attempts} 回目の試行です。最初に落ちた実行: ${renderCodeSpan(firstFailRunId, localPaths)}`,
        inline`>`,
        inline`> 前に落ちて今回通ったケース${describeFlakyTests(history.flakyTestIds, localPaths)}`,
      ];
};

const countUnverified = (attempts: QaReportAttemptHistory['attempts']) => {
  const counts = QaAttemptOutcomeSchema.options.flatMap((target) => {
    const label = UNVERIFIED_OUTCOME_LABELS[target];
    return label === null
      ? []
      : [{ label, count: attempts.filter(({ outcome }) => outcome === target).length }];
  });
  return { counts, total: counts.reduce((sum, { count }) => sum + count, 0) };
};

const renderUnverifiedWarning = (params: {
  readonly history: QaReportAttemptHistory;
  readonly accepted: boolean;
}): readonly QaMarkdownBlock[] => {
  const { counts, total } = countUnverified(params.history.attempts.slice(0, -1));
  return !params.accepted || total === 0
    ? []
    : [
        inline`> ⚠️ **前の試行のうち ${total} 回は、合格か不合格かを確かめられません。** 同じ案件・同じコミットで前に流した実行の内訳: ${joinCounts(counts, inline`回`)}`,
      ];
};

const renderLaterFailureWarning = ({
  counted,
  failed,
}: QaReportAttemptHistory['laterRuns']): readonly QaMarkdownBlock[] =>
  failed === 0
    ? []
    : [
        inline`> ⚠️ **この報告は、最新の実行のものではありません。** この実行より後に、同じ案件・同じコミットで ${counted} 回流し、うち ${failed} 回が落ちています。`,
      ];

const describeOmittedAttempts = (
  omitted: QaReportAttemptHistory['attempts'],
  localPaths: QaLocalPaths,
): QaMarkdownInline => {
  const failed = omitted.filter(
    ({ outcome, failedTestIds }) => outcome === 'failed' || failedTestIds.length > 0,
  );
  const [first] = failed;
  const { counts, total } = countUnverified(omitted);
  return joinInline(
    [
      ...(first === undefined
        ? []
        : [
            inline`うち ${failed.length} 回は落ちています。最初に落ちた実行: ${renderCodeSpan(first.runId, localPaths)}`,
          ]),
      ...(total === 0 ? [] : [inline`省いた中には、${joinCounts(counts, inline`回`)}があります。`]),
    ],
    inline`。`,
  );
};

const renderAttemptTable = (
  attempts: QaReportAttemptHistory['attempts'],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => {
  const omitted = Math.max(0, attempts.length - MAX_ATTEMPT_ROWS);
  const table = renderTable({
    header: [
      inline`試行`,
      inline`実行 ID`,
      inline`開始時刻（UTC）`,
      inline`結果`,
      inline`落ちたケース`,
    ],
    rows: attempts
      .slice(omitted)
      .map(({ runId, startedAt, outcome, failedTestIds }, index) => [
        omitted + index + 1 === attempts.length
          ? inline`${attempts.length}（今回）`
          : inline`${omitted + index + 1}`,
        renderCodeSpan(runId, localPaths),
        renderCodeSpan(startedAt, localPaths),
        ATTEMPT_OUTCOME_LABELS[outcome],
        inline`${failedTestIds.length}`,
      ]),
  });
  return omitted === 0
    ? table
    : [
        ...table,
        EMPTY_LINE,
        inline`- 表は新しい ${MAX_ATTEMPT_ROWS} 回だけです。これより前の ${omitted} 回は省きました。${describeOmittedAttempts(attempts.slice(0, omitted), localPaths)}`,
      ];
};

const renderOutOfScopeRuns = (runs: QaOutOfScopeRuns): readonly QaMarkdownInline[] => {
  const counts = [
    { label: inline`別の案件`, count: runs.otherProject },
    { label: inline`部分実行`, count: runs.partial },
    { label: inline`\`--qa-sha\` なし`, count: runs.withoutQaSha },
    { label: inline`未コミットの変更あり`, count: runs.dirty },
    { label: inline`テストの前に環境の都合で停止`, count: runs.stoppedBeforeTest },
  ];
  return counts.every(({ count }) => count === 0)
    ? []
    : [inline`- 試行に数えなかった、これより前の実行: ${joinCounts(counts, inline`回`)}`];
};

const renderUnidentifiedRuns = (
  runs: readonly QaReportBrokenRun[],
): readonly QaMarkdownInline[] => {
  const counts = QaBrokenRunReasonSchema.options.map((target) => ({
    label: QA_BROKEN_RUN_LABELS[target],
    count: runs.filter(({ reason }) => reason === target).length,
  }));
  return runs.length === 0
    ? []
    : [inline`  - 実行 ID 不明: ${runs.length} 件（${joinCounts(counts, inline`件`)}）`];
};

const renderBrokenRuns = (
  runs: readonly QaReportBrokenRun[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownInline[] => {
  const identified = runs.flatMap(({ runId, reason }) =>
    runId === null ? [] : [{ runId, reason }],
  );
  const ordered = [
    ...identified.filter(({ reason }) => IS_REPORT_BROKEN[reason]),
    ...identified.filter(({ reason }) => !IS_REPORT_BROKEN[reason]),
  ];
  const rest = identified.length - MAX_BROKEN_RUNS;
  return runs.length === 0
    ? []
    : [
        inline`- 壊れた記録: ${runs.length} 件（開始の記録が壊れたものは、どのコミットの実行か分からないため、別のコミットの実行も含みます）`,
        ...ordered
          .slice(0, MAX_BROKEN_RUNS)
          .map(
            ({ runId, reason }) =>
              inline`  - ${renderCodeSpan(runId, localPaths)}: ${renderCodeSpan(reason, localPaths)}（${QA_BROKEN_RUN_LABELS[reason]}）`,
          ),
        ...(rest > 0 ? [inline`  - 実行 ID のある記録が、ほか ${rest} 件`] : []),
        ...renderUnidentifiedRuns(runs.filter(({ runId }) => runId === null)),
      ];
};

const renderAttemptHistory = (
  history: QaReportAttemptHistory,
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => {
  const { counted, failed } = history.laterRuns;
  const others = [
    ...renderOutOfScopeRuns(history.outOfScope),
    ...(counted === 0
      ? []
      : [inline`- この実行より後に始まった実行: ${counted} 回（うち落ちた実行 ${failed} 回）`]),
    ...renderBrokenRuns(history.brokenRuns, localPaths),
  ];
  return history.attempts.length === 1 && others.length === 0
    ? []
    : joinBlocks([[ATTEMPTS_HEADING], renderAttemptTable(history.attempts, localPaths), others]);
};

export const describeUnavailableQaAttempts = (
  attempts: QaReportAttemptsUnavailable,
): QaMarkdownInline => {
  switch (attempts.code) {
    case 'run_not_in_store':
      return inline`実行の記録が保存先に無い`;
    case 'store_unreadable':
      return inline`実行記録の保存先を読めない`;
    case 'current_run_missing':
      return inline`保存先に、この実行の記録が無い`;
    case 'current_run_unfinished':
      return inline`この実行の報告が、保存先に無い`;
    case 'current_run_out_of_scope':
      return inline`この実行が数える対象でない（部分実行、\`--qa-sha\` なし、未コミットの変更あり、コミット不明、テストの前に環境の都合で停止、のどれか）`;
    case 'current_run_broken':
      return inline`この実行の記録が壊れている（${QA_BROKEN_RUN_LABELS[attempts.reason]}）`;
  }
};

const renderAttempts = (
  attempts: QaReportAttempts,
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => {
  if (attempts.status === 'evaluated') {
    return renderAttemptHistory(attempts, localPaths);
  }
  return attempts.code === 'run_not_in_store'
    ? []
    : [
        inline`> 同じコミットでのやり直しは数えていません: ${describeUnavailableQaAttempts(attempts)}`,
      ];
};

const renderRunError = (
  report: QaRunReport,
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => {
  if (report.ok || report.category === 'check_failed') {
    return [];
  }
  const { code, phase, message, logPath } = report.error;
  const log =
    logPath === undefined ? inline`` : inline`（ログ: ${renderCodeSpan(logPath, localPaths)}）`;
  return [
    inline`> **実行エラー** ${renderCodeSpan(code, localPaths)}（フェーズ ${renderCodeSpan(phase, localPaths)}）: ${renderText(message, localPaths)}${log}`,
  ];
};

const describeFeature = (testCase: QaTestCase): string =>
  testCase.featureId ?? UNPARSED_FEATURE_LABEL;

const countByCategory = (group: readonly QaTestCase[], category: QaTestCategory): number =>
  group.reduce((total, testCase) => (testCase.category === category ? total + 1 : total), 0);

const countFailed = (group: readonly QaTestCase[]): number =>
  group.reduce((total, testCase) => (testCase.status === 'failed' ? total + 1 : total), 0);

const renderFeatureCounts = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => [
  inline`### 実施内容（カテゴリ別件数）`,
  EMPTY_LINE,
  ...renderTable({
    header: [
      inline`featureId`,
      ...QaTestCategorySchema.options.map(
        (category) => inline`${renderText(category, localPaths)} ${CATEGORY_LABELS[category]}`,
      ),
      inline`計`,
      inline`失敗`,
    ],
    rows: [...groupByKey(cases, describeFeature)].map(([label, group]) => [
      renderText(label, localPaths),
      ...QaTestCategorySchema.options.map((category) =>
        renderCount(countByCategory(group, category)),
      ),
      renderCount(group.length),
      renderCount(countFailed(group)),
    ]),
  }),
];

const describeExpect = ({ expect }: QaObligation, localPaths: QaLocalPaths): QaMarkdownInline =>
  expect.status === '2xx'
    ? renderText(expect.status, localPaths)
    : inline`${expect.status} ${renderCodeSpan(expect.code, localPaths)}`;

const listObligationCells = (
  obligation: QaObligation,
  localPaths: QaLocalPaths,
): readonly QaMarkdownInline[] => {
  const kind = OBLIGATION_KIND_LABELS[obligation.kind];
  return [
    kind,
    renderCodeSpan(`${obligation.method} ${obligation.route}`, localPaths),
    obligation.role === null ? kind : renderText(obligation.role, localPaths),
    describeExpect(obligation, localPaths),
  ];
};

const joinBlocks = (blocks: readonly (readonly QaMarkdownBlock[])[]): readonly QaMarkdownBlock[] =>
  blocks
    .filter((block) => block.length > 0)
    .flatMap((block, index) => (index === 0 ? block : [inline``, ...block]));

const renderWaivers = (
  waivers: readonly QaCoverageWaiver[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] =>
  waivers.length === 0
    ? []
    : renderDetails(
        inline`未実施の申告（${waivers.length} 件）`,
        joinBlocks(
          waivers.flatMap((waiver) => [
            [
              inline`**${renderCodeSpan(waiver.obligationId, localPaths)}** — ${renderText(waiver.verdict, localPaths)}`,
            ],
            renderQuote(waiver.body, localPaths),
          ]),
        ),
      );

const renderUntested = (params: {
  readonly untested: readonly QaObligation[];
  readonly waivers: readonly QaCoverageWaiver[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { untested, showLists, localPaths } = params;
  if (untested.length === 0) {
    return [];
  }
  const waivers = new Map<string, QaCoverageWaiver>(
    params.waivers.map((waiver) => [waiver.obligationId, waiver]),
  );
  return joinBlocks([
    [inline`**未実施（${untested.length} 件）** — スイートが試していない組み合わせ`],
    showLists
      ? renderTable({
          header: [inline`種別`, inline`API`, inline`操作者`, inline`宣言上の期待`, inline`判定案`],
          rows: untested.map((obligation) => {
            const waiver = waivers.get(obligation.id);
            return [
              ...listObligationCells(obligation, localPaths),
              waiver === undefined ? inline`（未記入）` : renderText(waiver.verdict, localPaths),
            ];
          }),
        })
      : [],
    showLists
      ? renderWaivers(
          untested.flatMap((obligation) => {
            const waiver = waivers.get(obligation.id);
            return waiver === undefined ? [] : [waiver];
          }),
          localPaths,
        )
      : [],
  ]);
};

const renderMismatched = (params: {
  readonly mismatched: readonly QaMismatchedObligation[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { mismatched, showLists, localPaths } = params;
  return mismatched.length === 0
    ? []
    : joinBlocks([
        [
          inline`**宣言と不一致（${mismatched.length} 件）** — 試したが、宣言どおりの応答が 1 回も観測されなかった組み合わせ`,
        ],
        showLists
          ? renderTable({
              header: [
                inline`種別`,
                inline`API`,
                inline`操作者`,
                inline`宣言上の期待`,
                inline`観測`,
              ],
              rows: mismatched.map(({ obligation, observed }) => [
                ...listObligationCells(obligation, localPaths),
                joinInline(
                  observed.map(({ status, testId }) =>
                    testId === null
                      ? inline`${status}`
                      : inline`${status}（${renderText(testId, localPaths)}）`,
                  ),
                  COMMA,
                ),
              ]),
            })
          : [],
      ]);
};

const renderUnreadable = (params: {
  readonly unreadable: readonly QaUnreadableObservation[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { unreadable, showLists, localPaths } = params;
  return unreadable.length === 0
    ? []
    : joinBlocks([
        [
          inline`**観測を読めなかったテスト（${unreadable.length} 件）** — このテストの API 呼び出しは網羅の判定に入っていない`,
        ],
        showLists
          ? renderTable({
              header: [inline`テスト`, inline`理由`],
              rows: unreadable.map(({ caseKey, testId, reason }) => [
                renderText(testId ?? caseKey, localPaths),
                renderCodeSpan(reason, localPaths),
              ]),
            })
          : [],
      ]);
};

const renderUnavailableCoverage = (
  coverage: { readonly reason: QaCoverageUnavailableReason; readonly message: string },
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => [
  COVERAGE_HEADING,
  inline``,
  inline`網羅を判定できなかった（${renderText(coverage.reason, localPaths)}）: ${renderText(coverage.message, localPaths)}`,
];

const renderCoverage = (params: {
  readonly coverage: QaRunCoverage;
  readonly waivers: readonly QaCoverageWaiver[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { coverage, waivers, showLists, localPaths } = params;
  if (coverage.status === 'unavailable') {
    return renderUnavailableCoverage(coverage, localPaths);
  }
  const { untested, mismatched, unreadable } = coverage;
  return untested.length + mismatched.length + unreadable.length === 0
    ? []
    : joinBlocks([
        [COVERAGE_HEADING],
        [
          inline`Feature Map の宣言（API ごとの許可ロール）から導出した必須ケースを、実行中の API 観測と突き合わせた結果。`,
        ],
        renderUntested({ untested, waivers, showLists, localPaths }),
        renderMismatched({ mismatched, showLists, localPaths }),
        renderUnreadable({ unreadable, showLists, localPaths }),
      ]);
};

const locateTest = ({ file, line }: { readonly file: string; readonly line: number }): string =>
  JSON.stringify([file, line]);

const identifyTest = (test: {
  readonly file: string;
  readonly line: number;
  readonly testId: string;
}): string => JSON.stringify([test.file, test.line, test.testId]);

const indexExpectations = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): ReadonlyMap<string, readonly QaMarkdownInline[]> => {
  const failed = cases.filter((testCase) => testCase.status === 'failed');
  return new Map(
    [...groupByKey(failed, locateTest), ...groupByKey(failed, identifyTest)].map(([key, group]) => {
      const expectations = [
        ...new Set(group.flatMap(({ expectation }) => (expectation === null ? [] : [expectation]))),
      ];
      const rest = expectations.length - MAX_EXPECTATIONS_PER_FAILURE;
      const texts = [
        ...expectations
          .slice(0, MAX_EXPECTATIONS_PER_FAILURE)
          .map((text) => renderText(text, localPaths)),
        ...(rest > 0 ? [inline`ほか ${rest} 件`] : []),
      ];
      return [key, texts.length === 0 ? [] : [inline`- 期待挙動: ${joinInline(texts, SLASH)}`]];
    }),
  );
};

const renderFailure = (params: {
  readonly failure: QaTestFailure;
  readonly expectations: ReadonlyMap<string, readonly QaMarkdownInline[]>;
  readonly entry: QaTriageEntry | undefined;
  readonly maxMessageLength: number;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { failure, expectations, entry, localPaths } = params;
  const { trace, screenshots } = failure.artifacts;
  const evidence = [
    ...(trace === null ? [] : [inline`trace ${renderCodeSpan(trace, localPaths)}`]),
    ...screenshots.map(
      (screenshot) => inline`screenshot ${renderCodeSpan(screenshot, localPaths)}`,
    ),
  ];
  const body: readonly QaMarkdownBlock[] =
    entry === undefined ? [] : renderQuote(entry.body, localPaths);
  const message = truncateText(failure.message, params.maxMessageLength);
  return [
    inline`#### ${renderText(failure.testId, localPaths)} — ${renderCodeSpan(failure.kind, localPaths)}`,
    inline``,
    inline`- 判定案: ${entry === undefined ? inline`（未記入）` : inline`**${renderText(entry.verdict, localPaths)}**`}`,
    ...(failure.oracle === null
      ? []
      : [inline`- oracle: ${renderCodeSpan(failure.oracle, localPaths)}`]),
    ...(expectations.get(identifyTest(failure)) ?? expectations.get(locateTest(failure)) ?? []),
    ...(body.length === 0 ? [] : [inline``, ...body, inline``]),
    inline`- 再現コマンド: ${renderCodeSpan(failure.reproduce, localPaths)}`,
    ...(evidence.length === 0 ? [] : [inline`- 証跡: ${joinInline(evidence, SLASH)}`]),
    inline`- fingerprint: ${renderCodeSpan(failure.fingerprint, localPaths)}`,
    inline``,
    ...renderDetails(inline`エラーメッセージ`, renderCodeBlock(message)),
  ];
};

const renderPending = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => {
  const pendingTests = cases.flatMap(({ pending, testId }) =>
    pending.map((id) => ({ id, testId })),
  );
  const testsById = groupByKey(pendingTests, ({ id }) => id);
  const ids = [...new Set(pendingTests.map(({ id }) => id))].toSorted(compareAssumptionIds);
  return ids.length === 0
    ? []
    : [
        inline`### 人間承認待ち（\`@pending\`）`,
        inline``,
        ...ids.map((id) => {
          const testIds = new Set(testsById.get(id)?.map(({ testId }) => testId));
          return inline`- ${renderText(id, localPaths)}: ${joinInline(
            [...testIds].map((testId) => renderText(testId, localPaths)),
            COMMA,
          )}`;
        }),
      ];
};

const renderTitleWarnings = (
  warnings: readonly QaTitleWarning[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] =>
  warnings.length === 0
    ? []
    : [
        inline`### タイトル規約違反（${warnings.length} 件）`,
        inline``,
        ...renderTable({
          header: [inline`ファイル`, inline`行`, inline`理由`, inline`タイトル`],
          rows: warnings.map((warning) => [
            renderText(warning.file, localPaths),
            inline`${warning.line}`,
            renderCodeSpan(warning.reason, localPaths),
            renderText(warning.title, localPaths),
          ]),
        }),
      ];

const renderCases = (params: {
  readonly cases: readonly QaTestCase[];
  readonly maxCases: number | null;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { cases, maxCases, localPaths } = params;
  return cases.length === 0
    ? []
    : renderDetails(
        inline`全テストケース（${cases.length} 件）`,
        renderTable({
          header: [inline`ID`, inline`結果`, inline`oracle`, inline`期待挙動`, inline`所要`],
          rows: cases
            .slice(0, maxCases ?? cases.length)
            .map((testCase) => [
              renderText(testCase.testId, localPaths),
              STATUS_MARKS[testCase.status],
              testCase.oracle === null ? DASH : renderCodeSpan(testCase.oracle, localPaths),
              testCase.expectation === null ? DASH : renderText(testCase.expectation, localPaths),
              formatDuration(testCase.durationMs),
            ]),
        }),
      );
};

const renderPhases = (
  phases: readonly QaPhaseResult[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] =>
  phases.length === 0
    ? []
    : renderDetails(
        inline`フェーズ`,
        renderTable({
          header: [inline`フェーズ`, inline`結果`, inline`所要`],
          rows: phases.map((phase) => [
            renderText(phase.name, localPaths),
            phase.ok ? inline`✅` : inline`❌`,
            formatDuration(phase.durationMs),
          ]),
        }),
      );

const describeOmissions = (
  report: QaRunReport,
  limits: QaReportLimits,
): readonly QaMarkdownInline[] => {
  const { cases, failures } = report.tests;
  const { coverage } = report;
  const { maxCases, maxFailures, maxMessageLength } = limits;
  const shownFailures = failures.slice(0, maxFailures ?? failures.length);
  const messagesCut =
    maxMessageLength < FULL_LIMITS.maxMessageLength &&
    shownFailures.some((failure) => [...failure.message].length > maxMessageLength);
  return [
    ...(limits.showPhases || report.phases.length === 0 ? [] : [inline`フェーズ`]),
    ...(maxCases === null || cases.length <= maxCases
      ? []
      : [inline`全テストケース（先頭 ${maxCases} 件のみ）`]),
    ...(limits.showCoverageLists ||
    coverage.status === 'unavailable' ||
    coverage.untested.length + coverage.mismatched.length + coverage.unreadable.length === 0
      ? []
      : [inline`権限マトリクスの一覧（件数のみ）`]),
    ...(maxFailures === null || failures.length <= maxFailures
      ? []
      : [inline`失敗の詳細（先頭 ${maxFailures} 件のみ）`]),
    ...(messagesCut ? [inline`エラーメッセージ（${maxMessageLength} 文字まで）`] : []),
  ];
};

const redactFailureMessages = (report: QaRunReport, localPaths: QaLocalPaths): QaRunReport => ({
  ...report,
  tests: {
    ...report.tests,
    failures: report.tests.failures.map((failure) => ({
      ...failure,
      message: redactText(failure.message, localPaths),
    })),
  },
});

const formatBlocks = (blocks: readonly (readonly QaMarkdownBlock[])[]): string =>
  `${blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join('\n'))
    .join('\n\n')}\n`;

const finalizeMarkdown = (markdown: string, localPaths: QaLocalPaths): string =>
  redactText(markdown.replace(AT_SIGN_PATTERN, '＠'), localPaths);

const findFittingMarkdown = (
  steps: readonly QaReportLimits[],
  renderStep: (limits: QaReportLimits) => string,
  index = 0,
): string | undefined => {
  const limits = steps[index];
  if (limits === undefined) {
    return undefined;
  }
  const markdown = renderStep(limits);
  return markdown.length <= MAX_REPORT_LENGTH
    ? markdown
    : findFittingMarkdown(steps, renderStep, index + 1);
};

const cutAtLineBoundary = (markdown: string): string => {
  const head = markdown.slice(0, MAX_REPORT_LENGTH);
  const lastNewline = head.lastIndexOf('\n');
  return lastNewline >= 0 ? head.slice(0, lastNewline + 1) : head;
};

export const renderQaReportMarkdown = (params: {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
  readonly target: QaReportTarget | null;
  readonly delta: QaDelta | null;
  readonly attempts: QaReportAttempts;
  readonly evidence: QaReportEvidenceNote | null;
  readonly localPaths: QaLocalPaths;
}): QaReportMarkdown => {
  const { notes, target, delta, attempts, evidence, localPaths } = params;
  const report = redactFailureMessages(params.report, localPaths);
  const { cases, failures, titleWarnings } = report.tests;
  const testedSha = report.git.sha ?? 'unknown';
  const { qaSha } = report.guard;
  const preface = notes === null ? [] : renderQuote(notes.preface, localPaths);
  const entries = new Map<string, QaTriageEntry>(
    notes?.entries.map((entry) => [entry.testId, entry]),
  );
  const expectations = indexExpectations(cases, localPaths);
  const headerBlock: readonly QaMarkdownBlock[] = [
    renderMarker({ report, testedSha, target, localPaths }),
    inline`## keel QA — ${describeVerdict(report, localPaths)}`,
  ];
  const attemptWarningBlock =
    attempts.status === 'evaluated'
      ? renderAttemptWarning({ history: attempts, accepted: report.ok, localPaths })
      : [];
  const unverifiedWarningBlock =
    attempts.status === 'evaluated'
      ? renderUnverifiedWarning({ history: attempts, accepted: report.ok })
      : [];
  const laterFailureWarningBlock =
    attempts.status === 'evaluated' ? renderLaterFailureWarning(attempts.laterRuns) : [];
  const summaryBlock = renderSummary({ report, target, evidence, localPaths });
  const evidenceNoticeBlock = renderEvidenceNotice(evidence);
  const aheadNoticeBlock = renderAheadNotice({ testedSha, target, localPaths });
  const deltaNoticeBlock = renderDeltaNotice({ target, delta, localPaths });
  const runErrorBlock = renderRunError(report, localPaths);
  const attemptsBlock = renderAttempts(attempts, localPaths);
  const featureCountsBlock = renderFeatureCounts(cases, localPaths);
  const failuresHeadingBlock: readonly QaMarkdownBlock[] =
    failures.length === 0 ? [] : [inline`### 失敗（${failures.length} 件）`];
  const pendingBlock = renderPending(cases, localPaths);
  const titleWarningsBlock = renderTitleWarnings(titleWarnings, localPaths);
  const prefaceBlock: readonly QaMarkdownBlock[] =
    preface.length === 0 ? [] : [inline`### QA Agent 所見`, EMPTY_LINE, ...preface];
  const reproduceBlock: readonly QaMarkdownBlock[] =
    qaSha === null
      ? []
      : [
          inline`### 再現`,
          EMPTY_LINE,
          inline`${renderCodeSpan(`pnpm exec keel qa run --json --qa-sha ${qaSha}`, localPaths)}（コミット ${renderCodeSpan(testedSha, localPaths)} 上で実行）`,
        ];

  const renderFinal = (
    limits: QaReportLimits,
    extraOmissions: readonly QaMarkdownInline[] = [],
  ): string => {
    const omissions = [...describeOmissions(report, limits), ...extraOmissions];
    return finalizeMarkdown(
      formatBlocks([
        headerBlock,
        attemptWarningBlock,
        unverifiedWarningBlock,
        laterFailureWarningBlock,
        summaryBlock,
        evidenceNoticeBlock,
        aheadNoticeBlock,
        deltaNoticeBlock,
        runErrorBlock,
        attemptsBlock,
        omissions.length === 0
          ? []
          : [inline`> 60,000 文字の上限に収めるため省略しました: ${joinInline(omissions, SLASH)}`],
        featureCountsBlock,
        renderCoverage({
          coverage: report.coverage,
          waivers: notes?.waivers ?? [],
          showLists: limits.showCoverageLists,
          localPaths,
        }),
        failuresHeadingBlock,
        ...failures.slice(0, limits.maxFailures ?? failures.length).map((failure) =>
          renderFailure({
            failure,
            expectations,
            entry: entries.get(failure.testId),
            maxMessageLength: limits.maxMessageLength,
            localPaths,
          }),
        ),
        pendingBlock,
        titleWarningsBlock,
        renderCases({ cases, maxCases: limits.maxCases, localPaths }),
        limits.showPhases ? renderPhases(report.phases, localPaths) : [],
        prefaceBlock,
        reproduceBlock,
      ]),
      localPaths,
    );
  };

  const hasNewlineLocalPath = [...localPaths.projects, ...localPaths.homes].some((path) =>
    path.includes('\n'),
  );
  const fixedOnlyLength = hasNewlineLocalPath
    ? 0
    : finalizeMarkdown(
        formatBlocks([
          headerBlock,
          attemptWarningBlock,
          unverifiedWarningBlock,
          laterFailureWarningBlock,
          summaryBlock,
          evidenceNoticeBlock,
          aheadNoticeBlock,
          deltaNoticeBlock,
          runErrorBlock,
          attemptsBlock,
          featureCountsBlock,
          failuresHeadingBlock,
          pendingBlock,
          titleWarningsBlock,
          prefaceBlock,
          reproduceBlock,
        ]),
        localPaths,
      ).length;

  if (fixedOnlyLength > MAX_REPORT_LENGTH) {
    return newReportMarkdown(cutAtLineBoundary(renderFinal(TIGHTEST_LIMITS, [BODY_TAIL_OMISSION])));
  }

  const steps = REDUCTION_STEPS.filter(
    ({ maxFailures, maxCases }) =>
      (failures.length < OVERFLOWING_FAILURE_COUNT || maxFailures !== null) &&
      (cases.length < OVERFLOWING_CASE_COUNT || maxCases !== null),
  );
  const fitting = findFittingMarkdown(steps, (limits) => renderFinal(limits));
  return newReportMarkdown(
    fitting ?? cutAtLineBoundary(renderFinal(TIGHTEST_LIMITS, [BODY_TAIL_OMISSION])),
  );
};
