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

const MAX_AHEAD_COMMITS = 20;

const OVERFLOWING_FAILURE_COUNT = 500;

const MAX_EXPECTATIONS_PER_FAILURE = 10;

const SHORT_SHA_LENGTH = 7;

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

const joinLines = (text: string): string => {
  const lines = text.replace(/[\r\n]\s*/g, '\n').split('\n');
  return lines.map((line, index) => (index < lines.length - 1 ? line.trimEnd() : line)).join(' ');
};

const renderText = (text: string, localPaths: QaLocalPaths): QaMarkdownInline =>
  newInline(
    joinLines(redactLocalPaths(text, localPaths)).trim().replace(SYMBOL_PATTERN, String.raw`\$&`),
  );

const renderQuote = (text: QaNoteText, localPaths: QaLocalPaths): readonly QaMarkdownBlock[] =>
  text.length === 0
    ? []
    : redactLocalPaths(text, localPaths)
        .replaceAll('<', '＜')
        .split('\n')
        .map((line) => newBlock(line.length === 0 ? '>' : `> ${line}`));

const longestBacktickRun = (text: string): number =>
  [...text.matchAll(/`+/g)].reduce((longest, match) => Math.max(longest, match[0].length), 0);

const renderCodeSpan = (text: string, localPaths: QaLocalPaths): QaMarkdownInline => {
  const line = joinLines(redactLocalPaths(text, localPaths));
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
  newInline(cell.replace(PIPE_PATTERN, String.raw`$1\|`));

const renderRow = (cells: readonly QaMarkdownInline[]): QaMarkdownInline =>
  inline`| ${joinInline(cells.map(escapeCell), inline` | `)} |`;

const renderTable = (params: {
  readonly header: readonly QaMarkdownInline[];
  readonly rows: readonly (readonly QaMarkdownInline[])[];
}): readonly QaMarkdownInline[] => [
  renderRow(params.header),
  inline`|${joinInline(
    params.header.map(() => inline`---`),
    inline`|`,
  )}|`,
  ...params.rows.map(renderRow),
];

const renderMarkerValue = (value: string, localPaths: QaLocalPaths): QaMarkdownInline => {
  const safe = redactLocalPaths(value, localPaths)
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
    return inline`-`;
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

const renderSummary = (params: {
  readonly report: QaRunReport;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): readonly QaMarkdownBlock[] => {
  const { report, target, localPaths } = params;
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
  renderCodeSpan(redactLocalPaths(sha, localPaths).slice(0, SHORT_SHA_LENGTH), localPaths);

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

const renderFeatureCounts = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => [
  inline`### 実施内容（カテゴリ別件数）`,
  inline``,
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
      ...QaTestCategorySchema.options.map(
        (category) => inline`${group.filter((testCase) => testCase.category === category).length}`,
      ),
      inline`${group.length}`,
      inline`${group.filter((testCase) => testCase.status === 'failed').length}`,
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

const readAssumptionNumber = (id: QaAssumptionId): number => Number(id.slice(1));

const renderPending = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): readonly QaMarkdownBlock[] => {
  const pendingTests = cases.flatMap(({ pending, testId }) =>
    pending.map((id) => ({ id, testId })),
  );
  const testsById = groupByKey(pendingTests, ({ id }) => id);
  const ids = [...new Set(pendingTests.map(({ id }) => id))].toSorted(
    (left, right) => readAssumptionNumber(left) - readAssumptionNumber(right),
  );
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
              testCase.oracle === null ? inline`-` : renderCodeSpan(testCase.oracle, localPaths),
              testCase.expectation === null
                ? inline`-`
                : renderText(testCase.expectation, localPaths),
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
      message: redactLocalPaths(failure.message, localPaths),
    })),
  },
});

const renderWithLimits = (params: {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
  readonly target: QaReportTarget | null;
  readonly limits: QaReportLimits;
  readonly extraOmissions: readonly QaMarkdownInline[];
  readonly localPaths: QaLocalPaths;
}): string => {
  const { report, notes, target, limits, localPaths } = params;
  const { cases, failures, titleWarnings } = report.tests;
  const testedSha = report.git.sha ?? 'unknown';
  const { qaSha } = report.guard;
  const preface = notes === null ? [] : renderQuote(notes.preface, localPaths);
  const omissions = [...describeOmissions(report, limits), ...params.extraOmissions];
  const entries = new Map<string, QaTriageEntry>(
    notes?.entries.map((entry) => [entry.testId, entry]),
  );
  const expectations = indexExpectations(cases, localPaths);
  const blocks: readonly (readonly QaMarkdownBlock[])[] = [
    [
      renderMarker({ report, testedSha, target, localPaths }),
      inline`## keel QA — ${describeVerdict(report, localPaths)}`,
    ],
    renderSummary({ report, target, localPaths }),
    renderAheadNotice({ testedSha, target, localPaths }),
    renderRunError(report, localPaths),
    omissions.length === 0
      ? []
      : [inline`> 60,000 文字の上限に収めるため省略しました: ${joinInline(omissions, SLASH)}`],
    renderFeatureCounts(cases, localPaths),
    renderCoverage({
      coverage: report.coverage,
      waivers: notes?.waivers ?? [],
      showLists: limits.showCoverageLists,
      localPaths,
    }),
    failures.length === 0 ? [] : [inline`### 失敗（${failures.length} 件）`],
    ...failures.slice(0, limits.maxFailures ?? failures.length).map((failure) =>
      renderFailure({
        failure,
        expectations,
        entry: entries.get(failure.testId),
        maxMessageLength: limits.maxMessageLength,
        localPaths,
      }),
    ),
    renderPending(cases, localPaths),
    renderTitleWarnings(titleWarnings, localPaths),
    renderCases({ cases, maxCases: limits.maxCases, localPaths }),
    limits.showPhases ? renderPhases(report.phases, localPaths) : [],
    preface.length === 0 ? [] : [inline`### QA Agent 所見`, inline``, ...preface],
    qaSha === null
      ? []
      : [
          inline`### 再現`,
          inline``,
          inline`${renderCodeSpan(`pnpm exec keel qa run --json --qa-sha ${qaSha}`, localPaths)}（コミット ${renderCodeSpan(testedSha, localPaths)} 上で実行）`,
        ],
  ];
  return `${blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join('\n'))
    .join('\n\n')}\n`;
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
  readonly localPaths: QaLocalPaths;
}): QaReportMarkdown => {
  const { notes, target, localPaths } = params;
  const report = redactFailureMessages(params.report, localPaths);
  const renderFinal = (
    limits: QaReportLimits,
    extraOmissions: readonly QaMarkdownInline[] = [],
  ): string =>
    redactLocalPaths(
      renderWithLimits({ report, notes, target, limits, extraOmissions, localPaths }).replace(
        AT_SIGN_PATTERN,
        '＠',
      ),
      localPaths,
    );
  const steps =
    report.tests.failures.length < OVERFLOWING_FAILURE_COUNT
      ? REDUCTION_STEPS
      : REDUCTION_STEPS.filter(({ maxFailures }) => maxFailures !== null);
  const fitting = steps
    .map((limits) => renderFinal(limits))
    .find((markdown) => markdown.length <= MAX_REPORT_LENGTH);
  return newReportMarkdown(
    fitting ?? cutAtLineBoundary(renderFinal(TIGHTEST_LIMITS, [inline`本文の末尾`])),
  );
};
