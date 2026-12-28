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
  type QaCoverageWaiver,
  type QaNoteContext,
  QaNoteContextSchema,
  type QaNoteFence,
  QaNoteFenceSchema,
  type QaNoteHtmlBlock,
  type QaNoteIndent,
  QaNoteIndentSchema,
  type QaNoteText,
  QaNoteTextSchema,
  type QaReportErrorCode,
  type QaReportIssue,
  type QaReportLimits,
  QaReportLimitsSchema,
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

const MAX_REPORT_LENGTH = 60_000;

const MAX_AHEAD_COMMITS = 20;

const SHORT_SHA_LENGTH = 7;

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
  H: '正常系',
  V: '検証',
  B: '境界値',
  R: '権限',
  T: 'テナント越え',
  S: '状態遷移',
  C: '競合・発散',
  G: '仕様ギャップ',
} as const satisfies Record<QaTestCategory, string>;

const STATUS_MARKS = {
  passed: '✅',
  failed: '❌',
  skipped: '⏭',
  not_run: '➖',
} as const satisfies Record<QaCaseStatus, string>;

const OBLIGATION_KIND_LABELS = {
  unauthenticated: '未認証',
  role_allow: 'ロール許可',
  role_deny: 'ロール拒否',
  cross_tenant: '他テナント',
} as const satisfies Record<QaObligationKind, string>;

const COVERAGE_HEADING = '### 権限マトリクスの網羅';

const UNPARSED_FEATURE_LABEL = '（タイトル規約外）';

const TRIAGE_HEADING_PATTERN = /^### (.*)$/;

const WAIVER_HEADING_PATTERN = /^### 未実施:(.*)$/;

const TRIAGE_VERDICT_PATTERN = /^- 判定案:(.*)$/;

const INLINE_TOKEN_PATTERN =
  /\\[\\`~]|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|`+|(?<=^[\s>*+\-\d.)]*)~{3,}|(?:\\|(?<![A-Za-z0-9]_*))@(?:pending:A\d+|[A-Za-z0-9](?:[\w./@-]*[A-Za-z0-9])?)/g;

const CODE_SPAN_PATTERN = /^(`+)[^`](?:.*[^`])?\1$/;

const UNPAIRED_MARKER_PATTERN = /^(?:`+|~+)$/;

const MENTION_TOKEN_PATTERN = /^\\?(@.*)$/;

const MENTION_PATTERN = /(?<![A-Za-z0-9]_*)@[A-Za-z0-9]/;

const BACKTICK_PATTERN = /\\*`/g;

const OPEN_MARKUP_PATTERN = /<[A-Za-z/!?][^<>]*|\]\([^)]*/g;

const PIPE_PATTERN = /\\*\|/g;

const TABLE_CELL_BOUNDARY_PATTERN = /(?<!\\)(?=\|)/;

const BLANK_LINE_PATTERN = /^[ \t]*$/;

const FENCE_START_PATTERN = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/;

const FENCE_END_PATTERN = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

const MAX_FENCE_INDENT = 3;

const LIST_ITEM_PATTERN = /^ {0,3}(?:[-*+]|1[.)]) {1,4}(?=\S)/;

const HTML_START_PATTERN =
  /^[\s>*+\-\d.)]*<(?:(!--)|(!\[CDATA\[)|(\?)|((?:pre|script|style|textarea)(?:[\s>]|$))|[a-z/!])/i;

const HTML_END_PATTERNS = {
  until_blank_line: BLANK_LINE_PATTERN,
  comment: /-->/,
  cdata: /\]\]>/,
  instruction: /\?>/,
  raw_text: /<\/(?:pre|script|style|textarea)>/i,
} as const satisfies Record<QaNoteHtmlBlock, RegExp>;

const INITIAL_NOTE_CONTEXT = QaNoteContextSchema.parse({
  fence: null,
  htmlBlock: null,
  listItemIndent: null,
  isAfterBlankLine: false,
});

const newIssue = (code: QaReportErrorCode, message: string): QaReportIssue => ({
  code,
  message: QaReportMessageSchema.parse(message),
});

const newNoteText = (lines: readonly string[]): QaNoteText =>
  QaNoteTextSchema.parse(
    lines
      .join('\n')
      .replace(/^(?:[ \t]*\n)+/, '')
      .trimEnd(),
  );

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
  const duplicated = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  return duplicated.length === 0
    ? ok(undefined)
    : err(newIssue('triage_duplicate', `${label}が複数あります: ${duplicated.join(', ')}`));
};

const isWaiverSection = (lines: readonly string[]): boolean =>
  WAIVER_HEADING_PATTERN.test(lines[0] ?? '');

export const parseQaTriageNotes = (markdown: string): Result<QaTriageNotes, QaReportIssue> => {
  const lines = markdown.split(/\r?\n/);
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
  const triaged: readonly string[] = params.notes?.entries.map((entry) => entry.testId) ?? [];
  const unknown = triaged.filter((testId) => !params.failedIds.includes(testId));
  if (unknown.length > 0) {
    return err(
      newIssue(
        'triage_unknown_test',
        `失敗していないテストの判定案があります: ${unknown.join(', ')}`,
      ),
    );
  }
  const missing = params.failedIds.filter((testId) => !triaged.includes(testId));
  return params.requireAll && missing.length > 0
    ? err(
        newIssue(
          'triage_missing',
          `判定案の無い失敗があります。--notes のファイルに追記してください: ${missing.join(', ')}`,
        ),
      )
    : ok(undefined);
};

const listCoverageGaps = (coverage: QaRunCoverage): readonly string[] =>
  coverage.status === 'unavailable'
    ? ['権限マトリクス判定不能']
    : [
        ...(coverage.untested.length === 0
          ? []
          : [`権限マトリクス未実施 ${coverage.untested.length} 件`]),
        ...(coverage.total === 0 ? ['権限マトリクス必須 0 件'] : []),
        ...(coverage.unreadable.length === 0
          ? []
          : [`観測を読めないテスト ${coverage.unreadable.length} 件`]),
      ];

const listOpenPoints = ({ tests, coverage }: QaRunReport): readonly string[] => [
  ...(tests.pending.length === 0 ? [] : [`人間承認待ち: ${tests.pending.join(', ')}`]),
  ...listCoverageGaps(coverage),
];

export const classifyQaReportVerdict = (report: QaRunReport): QaReportVerdict => {
  if (report.ok) {
    return listOpenPoints(report).length === 0 ? 'passed' : 'passed_with_pending';
  }
  return report.category === 'check_failed'
    ? 'failed'
    : report.category === 'guard_violation'
      ? 'guard_violation'
      : 'not_run';
};

const describeVerdict = (report: QaRunReport): string => {
  const headings = {
    passed: '✅ 合格',
    passed_with_pending: `⚠️ 合格（${listOpenPoints(report).join(' / ')}）`,
    failed: `⛔ 不合格（失敗 ${report.tests.failed} 件）`,
    guard_violation: '🚫 ガード違反',
    not_run: `❔ 実行不能（${report.category}）`,
  } satisfies Record<QaReportVerdict, string>;
  return headings[classifyQaReportVerdict(report)];
};

const joinLines = (text: string): string => text.replace(/\s*[\r\n]\s*/g, ' ');

const escapeDelimiter = (token: string): string => (token.length % 2 === 1 ? `\\${token}` : token);

const escapeBackticks = (text: string): string => text.replace(BACKTICK_PATTERN, escapeDelimiter);

const neutralizeMentions = (text: string, isInsideHtml = false): string =>
  text
    .replace(OPEN_MARKUP_PATTERN, escapeBackticks)
    .replace(
      INLINE_TOKEN_PATTERN,
      (token: string, _delimiter: string | undefined, offset: number, source: string): string => {
        if (UNPAIRED_MARKER_PATTERN.test(token)) {
          return token.replace(/[`~]/g, String.raw`\$&`);
        }
        if (isInsideHtml && CODE_SPAN_PATTERN.test(token) && MENTION_PATTERN.test(token)) {
          return neutralizeMentions(escapeBackticks(token), true);
        }
        const mention = MENTION_TOKEN_PATTERN.exec(token)?.[1];
        if (mention === undefined) {
          return token;
        }
        const before = source[offset - 1] === '`' ? ' ' : '';
        const after = source[offset + token.length] === '`' ? ' ' : '';
        return `${before}\`${mention}\`${after}`;
      },
    );

const renderPlainText = (text: string, localPaths: QaLocalPaths): string =>
  neutralizeMentions(joinLines(redactLocalPaths(text, localPaths)));

const neutralizeNoteLine = (line: string, isInsideHtml: boolean): string => {
  const hasSplittableSpan =
    MENTION_PATTERN.test(line) &&
    [...line.matchAll(INLINE_TOKEN_PATTERN)].some(
      ([token]) => CODE_SPAN_PATTERN.test(token) && token.includes('|'),
    );
  return (hasSplittableSpan ? line.split(TABLE_CELL_BOUNDARY_PATTERN) : [line])
    .map((part) => neutralizeMentions(part, isInsideHtml))
    .join('');
};

const newNoteFence = (marker: string, indent: number): QaNoteFence =>
  QaNoteFenceSchema.parse({ marker, indent });

const newNoteIndent = (prefix: string): QaNoteIndent => QaNoteIndentSchema.parse(prefix.length);

const measureIndent = (line: string): number =>
  [...(/^[ \t]*/.exec(line)?.[0] ?? '')].reduce(
    (width, character) => (character === '\t' ? width + 4 - (width % 4) : width + 1),
    0,
  );

const readFenceStart = (line: string, context: QaNoteContext): QaNoteFence | null => {
  const { htmlBlock, listItemIndent, isAfterBlankLine } = context;
  const marker = FENCE_START_PATTERN.exec(line)?.[1];
  const indent = measureIndent(line);
  const isInsideListItem =
    listItemIndent !== null &&
    indent >= listItemIndent &&
    indent <= listItemIndent + MAX_FENCE_INDENT;
  const canStart = indent <= MAX_FENCE_INDENT || isAfterBlankLine || isInsideListItem;
  return marker === undefined || htmlBlock !== null || !canStart
    ? null
    : newNoteFence(marker, indent);
};

const isFenceEnd = (line: string, fence: QaNoteFence): boolean =>
  (FENCE_END_PATTERN.exec(line)?.[1] ?? '').startsWith(fence.marker) &&
  measureIndent(line) <= fence.indent + MAX_FENCE_INDENT;

const renderFenceEnd = (fence: QaNoteFence, marker: string = fence.marker): string =>
  `${' '.repeat(fence.indent)}${marker}`;

const readHtmlBlockStart = (line: string): QaNoteHtmlBlock | null => {
  const match = HTML_START_PATTERN.exec(line);
  if (match === null) {
    return null;
  }
  const [, comment, cdata, instruction, rawText] = match;
  const block =
    comment !== undefined
      ? 'comment'
      : cdata !== undefined
        ? 'cdata'
        : instruction !== undefined
          ? 'instruction'
          : rawText !== undefined
            ? 'raw_text'
            : 'until_blank_line';
  return HTML_END_PATTERNS[block].test(line) ? 'until_blank_line' : block;
};

const readHtmlBlock = (line: string, current: QaNoteHtmlBlock | null): QaNoteHtmlBlock | null => {
  if (current === null || current === 'until_blank_line') {
    return BLANK_LINE_PATTERN.test(line) ? null : (readHtmlBlockStart(line) ?? current);
  }
  return HTML_END_PATTERNS[current].test(line) ? 'until_blank_line' : current;
};

const readListItemIndent = (
  line: string,
  current: QaNoteContext['listItemIndent'],
): QaNoteContext['listItemIndent'] => {
  const item = LIST_ITEM_PATTERN.exec(line)?.[0];
  if (item !== undefined) {
    return newNoteIndent(item);
  }
  const continues = BLANK_LINE_PATTERN.test(line) || measureIndent(line) >= (current ?? 0);
  return continues ? current : null;
};

const renderNoteLine = (
  line: string,
  context: QaNoteContext,
): { readonly lines: readonly string[]; readonly context: QaNoteContext } => {
  const { fence } = context;
  const isBlank = BLANK_LINE_PATTERN.test(line);
  if (fence === null) {
    const started = readFenceStart(line, context);
    if (started !== null) {
      return { lines: [line], context: { ...context, fence: started } };
    }
    const htmlBlock = readHtmlBlock(line, context.htmlBlock);
    return {
      lines: [neutralizeNoteLine(line, htmlBlock !== null)],
      context: {
        fence: null,
        htmlBlock,
        listItemIndent: readListItemIndent(line, context.listItemIndent),
        isAfterBlankLine: isBlank,
      },
    };
  }
  const closed = { ...context, fence: null, isAfterBlankLine: false };
  if (isFenceEnd(line, fence)) {
    return { lines: [renderFenceEnd(fence, line.trim())], context: closed };
  }
  if (isBlank || measureIndent(line) >= fence.indent) {
    return { lines: [line], context };
  }
  const next = renderNoteLine(line, closed);
  return { ...next, lines: [renderFenceEnd(fence), ...next.lines] };
};

const renderNoteText = (text: string): QaNoteText => {
  const { context, lines } = text.split(/\r\n?|\n/).reduce<{
    readonly context: QaNoteContext;
    readonly lines: readonly string[];
  }>(
    (state, line) => {
      const next = renderNoteLine(line, state.context);
      return { context: next.context, lines: [...state.lines, ...next.lines] };
    },
    { context: INITIAL_NOTE_CONTEXT, lines: [] },
  );
  return newNoteText([
    ...lines,
    ...(context.fence === null ? [] : [renderFenceEnd(context.fence)]),
  ]);
};

const longestBacktickRun = (text: string): number =>
  Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));

const renderCodeSpan = (text: string): string => {
  const longest = longestBacktickRun(text);
  const delimiter = '`'.repeat(longest + 1);
  const padding = longest === 0 ? '' : ' ';
  return `${delimiter}${padding}${joinLines(text)}${padding}${delimiter}`;
};

const escapeCell = (text: string, localPaths: QaLocalPaths): string =>
  renderPlainText(text, localPaths).replace(PIPE_PATTERN, escapeDelimiter);

const renderTable = (params: {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { header, rows, localPaths } = params;
  const renderRow = (cells: readonly string[]): string =>
    `| ${cells.map((cell) => escapeCell(cell, localPaths)).join(' | ')} |`;
  return [renderRow(header), `|${header.map(() => '---').join('|')}|`, ...rows.map(renderRow)];
};

const renderMarkerValue = (value: string): string => {
  const safe = value.replace(/[^A-Za-z0-9_-]/g, '');
  return safe.length === 0 ? 'invalid' : safe;
};

const renderMarker = (params: {
  readonly report: QaRunReport;
  readonly testedSha: string;
  readonly target: QaReportTarget | null;
}): string => {
  const { report, testedSha, target } = params;
  const values = {
    run: renderMarkerValue(report.runId),
    tested: renderMarkerValue(testedSha),
    qaSha: renderMarkerValue(report.guard.qaSha ?? 'none'),
    prHead: renderMarkerValue(target?.headSha ?? 'none'),
  };
  return `<!-- keel-qa run=${values.run} tested=${values.tested} qa-sha=${values.qaSha} pr-head=${values.prHead} -->`;
};

const renderDetails = (summary: string, body: readonly string[]): readonly string[] => [
  `<details><summary>${summary}</summary>`,
  '',
  ...body,
  '',
  '</details>',
];

const truncateText = (text: string, maxLength: number): string => {
  const characters = [...text];
  return characters.length <= maxLength ? text : `${characters.slice(0, maxLength).join('')}…`;
};

const formatDuration = (durationMs: number | null): string => {
  if (durationMs === null) {
    return '-';
  }
  return durationMs < 1_000 ? `${durationMs}ms` : `${(durationMs / 1_000).toFixed(1)}s`;
};

const describeGuard = (report: QaRunReport, localPaths: QaLocalPaths): string => {
  if (report.guard.ok) {
    return '✅ 違反なし';
  }
  const reason =
    report.error === null ? '' : `: ${renderPlainText(report.error.message, localPaths)}`;
  const diff = report.guard.protectedDiff.map(renderCodeSpan).join(', ');
  return `🚫 違反あり${reason}${diff.length === 0 ? '' : `（${diff}）`}`;
};

const describeCoverage = (coverage: QaRunCoverage): string => {
  if (coverage.status === 'unavailable') {
    return `判定できず（${coverage.reason}）`;
  }
  const { total, covered, mismatched, untested, unreadable } = coverage;
  return [
    `必須 ${total} 件`,
    `宣言どおり ${covered.length}`,
    `宣言と不一致 ${mismatched.length}`,
    `未実施 ${untested.length}`,
    ...(unreadable.length === 0 ? [] : [`観測を読めないテスト ${unreadable.length} 件`]),
  ].join(' / ');
};

const renderTargetRows = (target: QaReportTarget | null): readonly (readonly string[])[] =>
  target === null
    ? []
    : [
        ['対象 PR', `#${target.pr}（head ${renderCodeSpan(target.headSha)}）`],
        [
          'PR head との差',
          target.ahead.length === 0
            ? 'なし（PR head そのものを検証）'
            : `PR head より **${target.ahead.length} コミット先**を検証（下記）`,
        ],
      ];

const renderSummary = (params: {
  readonly report: QaRunReport;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { report, target, localPaths } = params;
  const { git, guard, tests } = report;
  const dirtyMark = git.dirty ? '（未コミット変更あり）' : '';
  return renderTable({
    header: ['項目', '値'],
    rows: [
      ...renderTargetRows(target),
      ['QA 実行コミット', `${renderCodeSpan(git.sha ?? 'unknown')}${dirtyMark}`],
      ['QA_SHA（凍結スイート）', guard.qaSha === null ? '未指定' : renderCodeSpan(guard.qaSha)],
      ['実行 ID', renderCodeSpan(report.runId)],
      ['終了コード', `\`${report.exitCode}\`（\`${report.category}\`）`],
      [
        'テスト',
        `listed ${tests.listed} / executed ${tests.executed} / passed ${tests.passed} / failed ${tests.failed} / skipped ${tests.skipped}`,
      ],
      ['改ざんガード', describeGuard(report, localPaths)],
      ['権限マトリクス', describeCoverage(report.coverage)],
      [
        '人間承認待ち（`@pending`）',
        tests.pending.length === 0 ? 'なし' : tests.pending.join(', '),
      ],
    ],
    localPaths,
  });
};

const shortenSha = (sha: string): string => renderCodeSpan(sha.slice(0, SHORT_SHA_LENGTH));

const renderAheadNotice = (params: {
  readonly testedSha: string;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { testedSha, target, localPaths } = params;
  if (target === null || target.ahead.length === 0) {
    return [];
  }
  const { pr, ahead } = target;
  const rest = ahead.length - MAX_AHEAD_COMMITS;
  return [
    `> ⚠️ この結果は PR #${pr} の head そのものではなく、その上に ${ahead.length} コミットを積んだ ${shortenSha(testedSha)} に対するものです。下のコミットが取り込まれるまで、この PR 単体には当てはまりません。`,
    '>',
    ...ahead
      .slice(0, MAX_AHEAD_COMMITS)
      .map(({ sha, subject }) => `> - ${shortenSha(sha)} ${escapeCell(subject, localPaths)}`),
    ...(rest > 0 ? [`> - …ほか ${rest} 件`] : []),
  ];
};

const renderRunError = (report: QaRunReport, localPaths: QaLocalPaths): readonly string[] => {
  if (report.ok || report.category === 'check_failed') {
    return [];
  }
  const { code, phase, message, logPath } = report.error;
  const log = logPath === undefined ? '' : `（ログ: ${renderCodeSpan(logPath)}）`;
  return [
    `> **実行エラー** ${renderCodeSpan(code)}（フェーズ ${renderCodeSpan(phase)}）: ${renderPlainText(message.trim(), localPaths)}${log}`,
  ];
};

const describeFeature = (testCase: QaTestCase): string =>
  testCase.featureId ?? UNPARSED_FEATURE_LABEL;

const renderFeatureCounts = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): readonly string[] => {
  const labels = [...new Set(cases.map(describeFeature))].toSorted();
  return [
    '### 実施内容（カテゴリ別件数）',
    '',
    ...renderTable({
      header: [
        'featureId',
        ...QaTestCategorySchema.options.map(
          (category) => `${category} ${CATEGORY_LABELS[category]}`,
        ),
        '計',
        '失敗',
      ],
      rows: labels.map((label) => {
        const group = cases.filter((testCase) => describeFeature(testCase) === label);
        return [
          label,
          ...QaTestCategorySchema.options.map((category) =>
            String(group.filter((testCase) => testCase.category === category).length),
          ),
          String(group.length),
          String(group.filter((testCase) => testCase.status === 'failed').length),
        ];
      }),
      localPaths,
    }),
  ];
};

const describeExpect = ({ expect }: QaObligation): string =>
  expect.status === '2xx' ? expect.status : `${expect.status} ${renderCodeSpan(expect.code)}`;

const listObligationCells = (obligation: QaObligation): readonly string[] => {
  const kind = OBLIGATION_KIND_LABELS[obligation.kind];
  return [
    kind,
    renderCodeSpan(`${obligation.method} ${obligation.route}`),
    obligation.role ?? kind,
    describeExpect(obligation),
  ];
};

const joinBlocks = (blocks: readonly (readonly string[])[]): readonly string[] =>
  blocks
    .filter((block) => block.length > 0)
    .flatMap((block, index) => (index === 0 ? block : ['', ...block]));

const renderWaivers = (waivers: readonly QaCoverageWaiver[]): readonly string[] =>
  waivers.length === 0
    ? []
    : renderDetails(
        `未実施の申告（${waivers.length} 件）`,
        joinBlocks(
          waivers.flatMap((waiver) => [
            [`**${renderCodeSpan(waiver.obligationId)}** — ${waiver.verdict}`],
            waiver.body.length === 0 ? [] : [waiver.body],
          ]),
        ),
      );

const renderUntested = (params: {
  readonly untested: readonly QaObligation[];
  readonly waivers: readonly QaCoverageWaiver[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { untested, showLists, localPaths } = params;
  if (untested.length === 0) {
    return [];
  }
  const waivers = new Map<string, QaCoverageWaiver>(
    params.waivers.map((waiver) => [waiver.obligationId, waiver]),
  );
  return joinBlocks([
    [`**未実施（${untested.length} 件）** — スイートが試していない組み合わせ`],
    showLists
      ? renderTable({
          header: ['種別', 'API', '操作者', '宣言上の期待', '判定案'],
          rows: untested.map((obligation) => [
            ...listObligationCells(obligation),
            waivers.get(obligation.id)?.verdict ?? '（未記入）',
          ]),
          localPaths,
        })
      : [],
    showLists
      ? renderWaivers(
          untested.flatMap((obligation) => {
            const waiver = waivers.get(obligation.id);
            return waiver === undefined ? [] : [waiver];
          }),
        )
      : [],
  ]);
};

const renderMismatched = (params: {
  readonly mismatched: readonly QaMismatchedObligation[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { mismatched, showLists, localPaths } = params;
  return mismatched.length === 0
    ? []
    : joinBlocks([
        [
          `**宣言と不一致（${mismatched.length} 件）** — 試したが、宣言どおりの応答が 1 回も観測されなかった組み合わせ`,
        ],
        showLists
          ? renderTable({
              header: ['種別', 'API', '操作者', '宣言上の期待', '観測'],
              rows: mismatched.map(({ obligation, observed }) => [
                ...listObligationCells(obligation),
                observed
                  .map(({ status, testId }) =>
                    testId === null ? String(status) : `${status}（${testId}）`,
                  )
                  .join(', '),
              ]),
              localPaths,
            })
          : [],
      ]);
};

const renderUnreadable = (params: {
  readonly unreadable: readonly QaUnreadableObservation[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { unreadable, showLists, localPaths } = params;
  return unreadable.length === 0
    ? []
    : joinBlocks([
        [
          `**観測を読めなかったテスト（${unreadable.length} 件）** — このテストの API 呼び出しは網羅の判定に入っていない`,
        ],
        showLists
          ? renderTable({
              header: ['テスト', '理由'],
              rows: unreadable.map(({ caseKey, testId, reason }) => [
                testId ?? caseKey,
                renderCodeSpan(reason),
              ]),
              localPaths,
            })
          : [],
      ]);
};

const renderUnavailableCoverage = (
  coverage: { readonly reason: QaCoverageUnavailableReason; readonly message: string },
  localPaths: QaLocalPaths,
): readonly string[] => [
  COVERAGE_HEADING,
  '',
  `網羅を判定できなかった（${coverage.reason}）: ${renderPlainText(coverage.message.trim(), localPaths)}`,
];

const renderCoverage = (params: {
  readonly coverage: QaRunCoverage;
  readonly waivers: readonly QaCoverageWaiver[];
  readonly showLists: boolean;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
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
          'Feature Map の宣言（API ごとの許可ロール）から導出した必須ケースを、実行中の API 観測と突き合わせた結果。',
        ],
        renderUntested({ untested, waivers, showLists, localPaths }),
        renderMismatched({ mismatched, showLists, localPaths }),
        renderUnreadable({ unreadable, showLists, localPaths }),
      ]);
};

const findExpectations = (
  failure: QaTestFailure,
  cases: readonly QaTestCase[],
): readonly string[] => {
  const located = cases.filter(
    (testCase) =>
      testCase.file === failure.file &&
      testCase.line === failure.line &&
      testCase.status === 'failed',
  );
  const identified = located.filter((testCase) => testCase.testId === failure.testId);
  const matched = identified.length > 0 ? identified : located;
  return [
    ...new Set(
      matched.flatMap((testCase) => (testCase.expectation === null ? [] : [testCase.expectation])),
    ),
  ];
};

const renderFailure = (params: {
  readonly failure: QaTestFailure;
  readonly cases: readonly QaTestCase[];
  readonly entry: QaTriageEntry | undefined;
  readonly maxMessageLength: number;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { failure, entry, localPaths } = params;
  const expectations = findExpectations(failure, params.cases);
  const { trace, screenshots } = failure.artifacts;
  const evidence = [
    ...(trace === null ? [] : [`trace ${renderCodeSpan(trace)}`]),
    ...screenshots.map((screenshot) => `screenshot ${renderCodeSpan(screenshot)}`),
  ];
  const message = truncateText(failure.message, params.maxMessageLength);
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(message) + 1));
  return [
    `#### ${renderPlainText(failure.testId, localPaths)} — ${renderCodeSpan(failure.kind)}`,
    '',
    `- 判定案: ${entry === undefined ? '（未記入）' : `**${entry.verdict}**`}`,
    ...(failure.oracle === null ? [] : [`- oracle: ${renderCodeSpan(failure.oracle)}`]),
    ...(expectations.length === 0
      ? []
      : [
          `- 期待挙動: ${expectations.map((text) => renderPlainText(text, localPaths)).join(' / ')}`,
        ]),
    ...(entry === undefined || entry.body.length === 0 ? [] : [entry.body]),
    `- 再現コマンド: ${renderCodeSpan(failure.reproduce)}`,
    ...(evidence.length === 0 ? [] : [`- 証跡: ${evidence.join(' / ')}`]),
    `- fingerprint: ${renderCodeSpan(failure.fingerprint)}`,
    '',
    ...renderDetails('エラーメッセージ', [`${fence}text`, message, fence]),
  ];
};

const readAssumptionNumber = (id: QaAssumptionId): number => Number(id.slice(1));

const renderPending = (
  cases: readonly QaTestCase[],
  localPaths: QaLocalPaths,
): readonly string[] => {
  const ids = [...new Set(cases.flatMap((testCase) => testCase.pending))].toSorted(
    (left, right) => readAssumptionNumber(left) - readAssumptionNumber(right),
  );
  return ids.length === 0
    ? []
    : [
        '### 人間承認待ち（`@pending`）',
        '',
        ...ids.map((id) => {
          const testIds = cases
            .filter((testCase) => testCase.pending.includes(id))
            .map((testCase) => testCase.testId);
          return `- ${id}: ${[...new Set(testIds)].map((testId) => renderPlainText(testId, localPaths)).join(', ')}`;
        }),
      ];
};

const renderTitleWarnings = (
  warnings: readonly QaTitleWarning[],
  localPaths: QaLocalPaths,
): readonly string[] =>
  warnings.length === 0
    ? []
    : [
        `### タイトル規約違反（${warnings.length} 件）`,
        '',
        ...renderTable({
          header: ['ファイル', '行', '理由', 'タイトル'],
          rows: warnings.map((warning) => [
            warning.file,
            String(warning.line),
            renderCodeSpan(warning.reason),
            warning.title,
          ]),
          localPaths,
        }),
      ];

const renderCases = (params: {
  readonly cases: readonly QaTestCase[];
  readonly maxCases: number | null;
  readonly localPaths: QaLocalPaths;
}): readonly string[] => {
  const { cases, maxCases, localPaths } = params;
  return cases.length === 0
    ? []
    : renderDetails(
        `全テストケース（${cases.length} 件）`,
        renderTable({
          header: ['ID', '結果', 'oracle', '期待挙動', '所要'],
          rows: cases
            .slice(0, maxCases ?? cases.length)
            .map((testCase) => [
              testCase.testId,
              STATUS_MARKS[testCase.status],
              testCase.oracle === null ? '-' : renderCodeSpan(testCase.oracle),
              testCase.expectation ?? '-',
              formatDuration(testCase.durationMs),
            ]),
          localPaths,
        }),
      );
};

const renderPhases = (
  phases: readonly QaPhaseResult[],
  localPaths: QaLocalPaths,
): readonly string[] =>
  phases.length === 0
    ? []
    : renderDetails(
        'フェーズ',
        renderTable({
          header: ['フェーズ', '結果', '所要'],
          rows: phases.map((phase) => [
            phase.name,
            phase.ok ? '✅' : '❌',
            formatDuration(phase.durationMs),
          ]),
          localPaths,
        }),
      );

const describeOmissions = (report: QaRunReport, limits: QaReportLimits): readonly string[] => {
  const { cases, failures } = report.tests;
  const { coverage } = report;
  const { maxCases, maxFailures, maxMessageLength } = limits;
  const shownFailures = failures.slice(0, maxFailures ?? failures.length);
  const messagesCut =
    maxMessageLength < FULL_LIMITS.maxMessageLength &&
    shownFailures.some((failure) => [...failure.message].length > maxMessageLength);
  return [
    ...(limits.showPhases || report.phases.length === 0 ? [] : ['フェーズ']),
    ...(maxCases === null || cases.length <= maxCases
      ? []
      : [`全テストケース（先頭 ${maxCases} 件のみ）`]),
    ...(limits.showCoverageLists ||
    coverage.status === 'unavailable' ||
    coverage.untested.length + coverage.mismatched.length + coverage.unreadable.length === 0
      ? []
      : ['権限マトリクスの一覧（件数のみ）']),
    ...(maxFailures === null || failures.length <= maxFailures
      ? []
      : [`失敗の詳細（先頭 ${maxFailures} 件のみ）`]),
    ...(messagesCut ? [`エラーメッセージ（${maxMessageLength} 文字まで）`] : []),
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

const renderNotes = (notes: QaTriageNotes, localPaths: QaLocalPaths): QaTriageNotes => {
  const renderText = (text: QaNoteText): QaNoteText =>
    renderNoteText(redactLocalPaths(text, localPaths));
  return {
    preface: renderText(notes.preface),
    entries: notes.entries.map((entry) => ({ ...entry, body: renderText(entry.body) })),
    waivers: notes.waivers.map((waiver) => ({ ...waiver, body: renderText(waiver.body) })),
  };
};

const renderWithLimits = (params: {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
  readonly target: QaReportTarget | null;
  readonly limits: QaReportLimits;
  readonly extraOmissions: readonly string[];
  readonly localPaths: QaLocalPaths;
}): string => {
  const { report, notes, target, limits, localPaths } = params;
  const { cases, failures, titleWarnings } = report.tests;
  const testedSha = report.git.sha ?? 'unknown';
  const { qaSha } = report.guard;
  const omissions = [...describeOmissions(report, limits), ...params.extraOmissions];
  const entries = new Map<string, QaTriageEntry>(
    notes?.entries.map((entry) => [entry.testId, entry]),
  );
  const blocks: readonly (readonly string[])[] = [
    [renderMarker({ report, testedSha, target }), `## keel QA — ${describeVerdict(report)}`],
    renderSummary({ report, target, localPaths }),
    renderAheadNotice({ testedSha, target, localPaths }),
    renderRunError(report, localPaths),
    omissions.length === 0
      ? []
      : [`> 60,000 文字の上限に収めるため省略しました: ${omissions.join(' / ')}`],
    renderFeatureCounts(cases, localPaths),
    renderCoverage({
      coverage: report.coverage,
      waivers: notes?.waivers ?? [],
      showLists: limits.showCoverageLists,
      localPaths,
    }),
    failures.length === 0 ? [] : [`### 失敗（${failures.length} 件）`],
    ...failures.slice(0, limits.maxFailures ?? failures.length).map((failure) =>
      renderFailure({
        failure,
        cases,
        entry: entries.get(failure.testId),
        maxMessageLength: limits.maxMessageLength,
        localPaths,
      }),
    ),
    renderPending(cases, localPaths),
    renderTitleWarnings(titleWarnings, localPaths),
    renderCases({ cases, maxCases: limits.maxCases, localPaths }),
    limits.showPhases ? renderPhases(report.phases, localPaths) : [],
    notes === null || notes.preface.length === 0 ? [] : ['### QA Agent 所見', '', notes.preface],
    qaSha === null
      ? []
      : [
          '### 再現',
          '',
          `\`pnpm exec keel qa run --json --qa-sha ${qaSha}\`（コミット ${renderCodeSpan(testedSha)} 上で実行）`,
        ],
  ];
  return `${blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join('\n'))
    .join('\n\n')}\n`;
};

const cutAtLineBoundary = (markdown: string): string => {
  const head = markdown.slice(0, MAX_REPORT_LENGTH);
  return head.slice(0, head.lastIndexOf('\n') + 1);
};

export const renderQaReportMarkdown = (params: {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
  readonly target: QaReportTarget | null;
  readonly localPaths: QaLocalPaths;
}): string => {
  const { target, localPaths } = params;
  const notes = params.notes === null ? null : renderNotes(params.notes, localPaths);
  const report = redactFailureMessages(params.report, localPaths);
  const renderRedacted = (limits: QaReportLimits, extraOmissions: readonly string[] = []): string =>
    redactLocalPaths(
      renderWithLimits({ report, notes, target, limits, extraOmissions, localPaths }),
      localPaths,
    );
  const fitting = REDUCTION_STEPS.map((limits) => renderRedacted(limits)).find(
    (markdown) => markdown.length <= MAX_REPORT_LENGTH,
  );
  return fitting ?? cutAtLineBoundary(renderRedacted(TIGHTEST_LIMITS, ['本文の末尾']));
};
