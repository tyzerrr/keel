import { err, ok, Result } from 'neverthrow';
import {
  type GitHubPullRequestEvent,
  GitHubPullRequestEventPayloadSchema,
  GitHubPullRequestEventSchema,
  type PrChangedFile,
  PrChangedFileSchema,
  type PrPolicyError,
  type PrPolicyInput,
  PrPolicyInputSchema,
  type PrPolicyReport,
  PrPolicyReportSchema,
  type PrPolicyViolationCode,
} from './pr-policy.type.ts';

const MAX_CHANGED_FILES = 5;

const CONVENTIONAL_TITLE_PATTERN =
  /^(?:feat|fix|refactor|test|docs|ci|chore|build|perf|style|revert)(?:\([a-z0-9]+(?:-[a-z0-9]+)*\))?!?: \S[^\r\n]*$/;

const JAPANESE_REQUIRED_HEADINGS: readonly string[] = [
  '## 何を変更する PR か？',
  '## 変更前の挙動',
  '## 変更後の挙動',
  '## Follow up するべきこと',
  '## テストで確かめたこと',
  '## メモ',
];

const ENGLISH_REQUIRED_HEADINGS: readonly string[] = [
  '## What does this PR change?',
  '## Behavior before this change',
  '## Behavior after this change',
  '## Follow-ups',
  '## Verification / Tests',
  '## Notes',
];

const ENGLISH_DETAILS_OPEN_PATTERN = /<details>\s*<summary>\s*English\s*<\/summary>/i;

const DETAILS_CLOSE_PATTERN = /<\/details>/gi;

const AUTO_GENERATED_TRAILER_PATTERN =
  /\n*<!-- This is an auto-generated comment:[\s\S]*?<!-- end of auto-generated comment:[\s\S]*?-->\s*$/;

const CODERABBIT_SUMMARY_TRAILER_PATTERN = /(?:^|\n)## Summary by CodeRabbit[ \t]*(?:\n[\s\S]*)?$/;

const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;

const NON_RENDERED_PATTERN =
  /<!--[\s\S]*?-->|^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?<libt>`{3,})[^`\n]*\n(?:[\s\S]*?\n)??[ \t]+\k<libt>`*[ \t]*$|^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?<litl>~{3,})[^\n]*\n(?:[\s\S]*?\n)??[ \t]+\k<litl>~*[ \t]*$|^ {0,3}(?<bt>`{3,})[^`\n]*\n(?:(?:[\s\S]*?\n)?? {0,3}\k<bt>`*[ \t]*$|[\s\S]*)|^ {0,3}(?<tl>~{3,})[^\n]*\n(?:(?:[\s\S]*?\n)?? {0,3}\k<tl>~*[ \t]*$|[\s\S]*)|(?<!`)(?<ticks>`+)(?!`)[^\n]*?(?<!`)\k<ticks>(?!`)/gm;

const LOCKFILE_PATTERN = /(?:^|\/)pnpm-lock\.yaml$/;

const PACKAGE_SRC_CODE_PATTERN = /^packages\/[^/]+\/src\/.+\.(?:ts|tsx|mts|cts)$/;

const EXCLUDED_TEST_TARGET_PATTERNS: readonly RegExp[] = [
  /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/,
  /\.(?:type|d)\.(?:ts|tsx|mts|cts)$/,
  /\/index\.(?:ts|tsx|mts|cts)$/,
  /\/(?:bin|main|[a-z0-9-]+-main)\.(?:ts|tsx|mts|cts)$/,
  /^packages\/[^/]+\/src\/testing\//,
];

const COMPANION_TEST_EXTENSIONS: readonly string[] = [
  '.test.ts',
  '.test.tsx',
  '.test.mts',
  '.test.cts',
];

const newInvalidArgumentError = (message: string): PrPolicyError => ({
  kind: 'InvalidArgument',
  message: message.trim() === '' ? '入力内容を確認してください' : message,
});

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const stripBotTrailerOnce = (text: string): string => {
  const withoutAutoComment = text.replace(AUTO_GENERATED_TRAILER_PATTERN, '').trimEnd();
  const detailsCloseTag = '</details>';
  const detailsCloseIndex = withoutAutoComment.toLowerCase().lastIndexOf(detailsCloseTag);
  const searchStart = detailsCloseIndex === -1 ? 0 : detailsCloseIndex + detailsCloseTag.length;
  const tail = withoutAutoComment.slice(searchStart);
  const strippedTail = tail.replace(CODERABBIT_SUMMARY_TRAILER_PATTERN, '');
  return `${withoutAutoComment.slice(0, searchStart)}${strippedTail}`.trimEnd();
};

const stripBotTrailers = (body: string): string => {
  const normalized = body.replaceAll('\r\n', '\n');
  const next = stripBotTrailerOnce(normalized);
  return next === normalized ? next : stripBotTrailers(next);
};

const maskNonRendered = (text: string): string =>
  text.replace(NON_RENDERED_PATTERN, (match) => match.replace(/[^\n]/g, ' '));

const checkRequiredSections = (
  text: string,
  headings: readonly string[],
  sectionLabel: string,
): readonly { readonly code: PrPolicyViolationCode; readonly message: string }[] => {
  const searchable = maskNonRendered(text);
  const matches = headings.map((heading) => {
    const pattern = new RegExp(`^${escapeRegExp(heading)}[ \\t]*$`, 'm');
    const found = pattern.exec(searchable);
    return found === null
      ? null
      : { heading, start: found.index, end: found.index + found[0].length };
  });

  const missingHeadings = headings.filter((_heading, index) => matches[index] === null);
  if (missingHeadings.length > 0) {
    return [
      {
        code: 'INVALID_BODY',
        message: `PR 本文の${sectionLabel}に必須見出しが不足しています: ${missingHeadings.join(', ')}`,
      },
    ];
  }

  const resolvedMatches = matches.flatMap((entry) => (entry === null ? [] : [entry]));
  const hasOrderViolation = resolvedMatches.some(
    (entry, index) => index > 0 && entry.start < (resolvedMatches[index - 1]?.start ?? 0),
  );
  if (hasOrderViolation) {
    return [
      {
        code: 'INVALID_BODY',
        message: `PR 本文の${sectionLabel}の必須見出しの順序がテンプレートと一致していません`,
      },
    ];
  }

  const emptyHeadings = resolvedMatches
    .filter((entry, index) => {
      const nextStart = resolvedMatches[index + 1]?.start ?? text.length;
      const content = text.slice(entry.end, nextStart).replace(HTML_COMMENT_PATTERN, '').trim();
      return content === '';
    })
    .map((entry) => entry.heading);

  if (emptyHeadings.length > 0) {
    return [
      {
        code: 'INVALID_BODY',
        message: `PR 本文の${sectionLabel}で中身が空の必須見出しがあります: ${emptyHeadings.join(', ')}`,
      },
    ];
  }

  return [];
};

const checkTitle = (
  title: string,
): readonly { readonly code: PrPolicyViolationCode; readonly message: string }[] =>
  CONVENTIONAL_TITLE_PATTERN.test(title)
    ? []
    : [
        {
          code: 'INVALID_TITLE',
          message:
            'PR タイトルは Conventional Commits 形式 (例: feat(cli): 変更内容 / ci: 変更内容) で記述してください',
        },
      ];

const checkBody = (
  body: string,
): readonly { readonly code: PrPolicyViolationCode; readonly message: string }[] => {
  const cleaned = stripBotTrailers(body);
  const searchable = maskNonRendered(cleaned);
  const opened = ENGLISH_DETAILS_OPEN_PATTERN.exec(searchable);
  const englishStart = opened === null ? -1 : opened.index + opened[0].length;
  const englishEnd = [...searchable.matchAll(DETAILS_CLOSE_PATTERN)].at(-1)?.index ?? -1;
  if (opened === null || englishEnd < englishStart) {
    return [
      {
        code: 'INVALID_BODY',
        message:
          'PR 本文に英語版を折りたたんだ <details><summary>English</summary>...</details> ブロックがありません',
      },
    ];
  }
  const japanesePart = cleaned.slice(0, opened.index);
  const englishPart = cleaned.slice(englishStart, englishEnd);
  return [
    ...checkRequiredSections(japanesePart, JAPANESE_REQUIRED_HEADINGS, '日本語セクション'),
    ...checkRequiredSections(englishPart, ENGLISH_REQUIRED_HEADINGS, '英語セクション'),
  ];
};

const checkFileCount = (
  files: PrPolicyInput['files'],
): readonly { readonly code: PrPolicyViolationCode; readonly message: string }[] =>
  files.length > MAX_CHANGED_FILES
    ? [
        {
          code: 'TOO_MANY_FILES',
          message: `変更ファイル数が ${files.length} 件あり、上限の ${MAX_CHANGED_FILES} 件を超えています。責務ごとに Stacked PR へ分割してください`,
        },
      ]
    : [];

const checkLockfileIsolation = (
  files: PrPolicyInput['files'],
): readonly { readonly code: PrPolicyViolationCode; readonly message: string }[] => {
  const hasLockfile = files.some((file) => LOCKFILE_PATTERN.test(file.path));
  return hasLockfile && files.length > 1
    ? [
        {
          code: 'LOCKFILE_NOT_ISOLATED',
          message:
            'pnpm-lock.yaml は他のファイルと同じ PR に含めず、独立した 1 ファイル PR に分離してください',
        },
      ]
    : [];
};

const requiresCompanionTest = (filePath: string): boolean =>
  PACKAGE_SRC_CODE_PATTERN.test(filePath) &&
  !EXCLUDED_TEST_TARGET_PATTERNS.some((pattern) => pattern.test(filePath));

const checkAddedImplementationTests = (
  files: PrPolicyInput['files'],
): readonly { readonly code: PrPolicyViolationCode; readonly message: string }[] => {
  const presentPaths = new Set(
    files.filter((file) => file.status !== 'D').map((file) => String(file.path)),
  );
  const addedTargets = files
    .filter((file) => file.status === 'A' && requiresCompanionTest(file.path))
    .map((file) => String(file.path))
    .toSorted((left, right) => left.localeCompare(right));

  return addedTargets.flatMap((filePath) => {
    const stem = filePath.replace(/\.(?:ts|tsx|mts|cts)$/, '');
    const hasCompanion = COMPANION_TEST_EXTENSIONS.some((ext) => presentPaths.has(`${stem}${ext}`));
    return hasCompanion
      ? []
      : [
          {
            code: 'MISSING_TEST_FILE',
            message: `${filePath} に対応するテストファイル (${stem}.test.ts または ${stem}.test.tsx) がこの PR に含まれていません`,
          },
        ];
  });
};

export const checkPrPolicy = (rawInput: unknown): Result<PrPolicyReport, PrPolicyError> => {
  const parsedInput = PrPolicyInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    return err(
      newInvalidArgumentError(
        parsedInput.error.issues
          .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
          .join('; '),
      ),
    );
  }

  const input = parsedInput.data;
  const rawViolations = [
    ...checkTitle(input.title),
    ...checkBody(input.body),
    ...checkFileCount(input.files),
    ...checkLockfileIsolation(input.files),
    ...checkAddedImplementationTests(input.files),
  ];

  const parsedReport = PrPolicyReportSchema.safeParse(
    rawViolations.length === 0
      ? { ok: true, violations: [] }
      : { ok: false, violations: rawViolations },
  );
  return parsedReport.success
    ? ok(parsedReport.data)
    : err(newInvalidArgumentError(parsedReport.error.message));
};

const parseJsonSafely = Result.fromThrowable(
  (rawJson: string): unknown => JSON.parse(rawJson),
  (error) =>
    newInvalidArgumentError(
      `GitHub イベント JSON の解析に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    ),
);

export const parseGitHubPullRequestEvent = (
  rawJson: string,
): Result<GitHubPullRequestEvent, PrPolicyError> =>
  parseJsonSafely(rawJson).andThen((parsedJson) => {
    const parsedPayload = GitHubPullRequestEventPayloadSchema.safeParse(parsedJson);
    if (!parsedPayload.success) {
      return err(
        newInvalidArgumentError(
          `GitHub pull_request イベントの形式が不正です: ${parsedPayload.error.issues
            .map((issue) => `${issue.path.join('.') || 'event'}: ${issue.message}`)
            .join('; ')}`,
        ),
      );
    }
    const { title, body, base } = parsedPayload.data.pull_request;
    const parsedEvent = GitHubPullRequestEventSchema.safeParse({
      title,
      body: body ?? '',
      baseSha: base.sha,
    });
    return parsedEvent.success
      ? ok(parsedEvent.data)
      : err(newInvalidArgumentError(parsedEvent.error.message));
  });

const parseDiffLine = (line: string): Result<PrChangedFile, PrPolicyError> => {
  const columns = line.split('\t');
  const rawStatus = columns[0];
  if (rawStatus === undefined) {
    return err(newInvalidArgumentError(`git diff --name-status の行が不正です: ${line}`));
  }
  const normalizedStatus = /^R\d*$/.test(rawStatus)
    ? 'R'
    : /^C\d*$/.test(rawStatus)
      ? 'C'
      : rawStatus;

  const isRenameOrCopy = normalizedStatus === 'R' || normalizedStatus === 'C';
  const expectedColumns = isRenameOrCopy ? 3 : 2;
  if (columns.length !== expectedColumns) {
    return err(newInvalidArgumentError(`git diff --name-status の列数が不正です: ${line}`));
  }
  const targetPath = isRenameOrCopy ? columns[2] : columns[1];
  const parsedFile = PrChangedFileSchema.safeParse({
    path: targetPath,
    status: normalizedStatus,
  });
  return parsedFile.success
    ? ok(parsedFile.data)
    : err(newInvalidArgumentError(`git diff --name-status の形式が不正です: ${line}`));
};

export const parseGitDiffNameStatus = (
  stdout: string,
): Result<readonly PrChangedFile[], PrPolicyError> => {
  const lines = stdout
    .replaceAll('\r\n', '\n')
    .split('\n')
    .filter((line) => line.trim() !== '');

  return lines.reduce<Result<readonly PrChangedFile[], PrPolicyError>>(
    (acc, line) => acc.andThen((files) => parseDiffLine(line).map((file) => [...files, file])),
    ok([]),
  );
};
