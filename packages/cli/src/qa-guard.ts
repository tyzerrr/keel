import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateZodSchema } from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import {
  fetchCommitsIsolated,
  newIsolatedExec,
  removeIsolatedRepository,
  UNSUPPORTED_GIT_REASON,
} from './git-fetch-isolated.ts';
import type {
  GitCommitId,
  GitSnapshot,
  GitSnapshotFailure,
  GitSnapshotListingArgs,
  GitSnapshotPair,
  GitTreeEntry,
  GitTreePair,
  GitTreeSnapshot,
  IsolatedFetchError,
} from './git-fetch-isolated.type.ts';
import {
  ErrnoLikeSchema,
  type PackageJsonProtectedSource,
  PackageJsonProtectedSourceSchema,
  type PlaywrightAttachment,
  PlaywrightJsonReportSchema,
  type PlaywrightSpec,
  PlaywrightSuiteSchema,
  type PlaywrightTest,
  type PlaywrightTestResult,
  type ProcessId,
  QA_ASSUMPTION_ID_PATTERN,
  QA_ASSUMPTION_ID_SOURCE,
  type QaAssumptionId,
  QaB2bOracleIdSchema,
  type QaCaseStatus,
  type QaCategory,
  QaDisqualificationAttachmentSchema,
  type QaExitCode,
  type QaFailure,
  type QaFailureCategory,
  type QaFailureCause,
  type QaFailureExitCode,
  type QaFailureKind,
  type QaFilePath,
  QaFilePathSchema,
  type QaGitDiffRange,
  type QaGitFileSelection,
  type QaGitListingArgs,
  type QaGuardDeps,
  type QaGuardErrorCode,
  type QaLaneLock,
  type QaLockDeps,
  type QaLockFile,
  QaLockFileSchema,
  type QaOracleKind,
  type QaOtherErrorCode,
  type QaParsedTitle,
  type QaPhaseName,
  type QaPlaywrightReport,
  type QaPostRunGuardResult,
  type QaPostRunViolation,
  type QaRunArgs,
  QaRunArgsSchema,
  type QaRunId,
  type QaRunOptionsInput,
  QaRunOptionsSchema,
  type QaScatteredConfigs,
  type QaSha,
  type QaShaGuardReport,
  type QaTestCase,
  QaTestCaseSchema,
  QaTestCategorySchema,
  type QaTestFailure,
  type QaTestsReport,
  type QaTitleWarning,
  type QaTitleWarningReason,
} from './qa.type.ts';
import { collectTsconfigPaths, MAX_LINKED_TSCONFIGS } from './qa-guard-tsconfig.ts';
import { redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import { QA_E2E_ROOT } from './qa-suite-path.ts';
import {
  type CheckResult,
  type DirectoryPath,
  DirectoryPathSchema,
  type DurationMs,
  DurationMsSchema,
  ExecParamsSchema,
  type ProcessOutput,
  ProcessOutputSchema,
} from './runner.type.ts';

const QA_FAILURE_EXIT_CODES: Readonly<Record<QaFailureCategory, QaFailureExitCode>> = {
  check_failed: 1,
  usage_error: 2,
  infra_error: 3,
  app_setup_error: 4,
  lock_unavailable: 5,
  guard_violation: 6,
  interrupted: 130,
};

const QA_CATEGORY_BY_EXIT_CODE: Readonly<Record<QaExitCode, QaCategory>> = {
  0: 'ok',
  1: 'check_failed',
  2: 'usage_error',
  3: 'infra_error',
  4: 'app_setup_error',
  5: 'lock_unavailable',
  6: 'guard_violation',
  130: 'interrupted',
};

const QA_EXIT_CODE_PRIORITY: readonly QaExitCode[] = [130, 2, 5, 6, 3, 4, 1, 0];

const QA_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const QA_TITLE_PATTERN =
  /^\[QA-([A-Za-z0-9][A-Za-z0-9._-]*)-([HVBRTSCG])(\d{2})\]\[([^\]]+)\]\s+(\S.*)$/u;

const PENDING_IN_TITLE_CANDIDATE_PATTERN = /@(pending)(?::([^\s\]]*))?/gi;

const PENDING_CHUNK_BODY_PATTERN = new RegExp(`^(${QA_ASSUMPTION_ID_SOURCE})[)）]?$`);

const ZERO_WIDTH_PATTERN = /\p{Cf}/gu;

const PENDING_LOOKALIKE_PATTERN = /(?:@\s*pending|(?<![A-Za-z0-9_])pending\s*:)/gi;

const PENDING_PREFIX_PATTERN = /@pending:/i;

const PENDING_CHUNK_OR_BARE_ID_PATTERN = new RegExp(
  `@pending:[^\\s\\]]*|(?<![A-Za-z0-9])(${QA_ASSUMPTION_ID_SOURCE})(?![A-Za-z0-9])`,
  'gi',
);

const PENDING_MARKER_IN_QUOTE_PATTERN = new RegExp(
  `@pending:${QA_ASSUMPTION_ID_SOURCE}(?![A-Za-z0-9_-])`,
);

const PLAYWRIGHT_TITLE_TAG_PATTERN = /@\S+/g;

const SPEC_ORACLE_PATTERN = /^SPEC:".+"$/u;

const B2B_ORACLE_PATTERN = /^B2B:(.+)$/;

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

const MAX_FAILURE_MESSAGE_BYTES = 2048;

const FORBIDDEN_ANNOTATIONS: ReadonlySet<string> = new Set(['skip', 'fixme', 'fail']);

const PROTECTED_DEPENDENCY_FIELDS: readonly (
  | 'dependencies'
  | 'devDependencies'
  | 'peerDependencies'
  | 'optionalDependencies'
)[] = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

const PROTECTED_DEPENDENCY_NAMES: ReadonlySet<string> = new Set([
  '@playwright/test',
  'playwright',
  'eslint-plugin-playwright',
]);

const ROOT_TSCONFIG_PATHS: readonly string[] = [
  'tsconfig.json',
  'tsconfig.base.json',
  'jsconfig.json',
];

const PROTECTED_CONFIG_PATHS: readonly string[] = [
  'pnpm-workspace.yaml',
  '.npmrc',
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'patches',
  'keel.config.json',
  '.keel-sha',
  ...ROOT_TSCONFIG_PATHS,
];

const PROTECTED_NAME_ANYWHERE = '.npmrc';

const SPELLINGS_OF_NAME_ANYWHERE = `:(icase,glob)**/*${[...PROTECTED_NAME_ANYWHERE].join('*')}*`;

const SECRET_FREE_CONFIG_PATHS: ReadonlySet<string> = new Set([
  'keel.config.json',
  '.keel-sha',
  ...ROOT_TSCONFIG_PATHS,
]);

const SUITE_TSCONFIG_PATTERN = new RegExp(`^${QA_E2E_ROOT}/(?:.*/)?[jt]sconfig\\.json$`, 'is');

const FORBIDDEN_QA_ARTIFACT_PATHS: readonly string[] = ['.keel/qa-seed.json'];

const HFS_IGNORED_PATTERN = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu;

const foldPath = (path: string): string =>
  path.replaceAll(HFS_IGNORED_PATTERN, '').toLowerCase().toUpperCase().toLowerCase();

const foldTopSegment = (path: string): string => foldPath(path).split('/', 1).join('');

const takeSameDepth = (path: string, protectedPath: string): string =>
  path.split('/', protectedPath.split('/').length).join('/');

const isProtectedOrAlias = (path: string, protectedPath: string): boolean =>
  foldPath(takeSameDepth(path, protectedPath)) === foldPath(protectedPath);

const isInProtectedPath = (path: string, protectedPath: string): boolean =>
  takeSameDepth(path, protectedPath) === protectedPath;

const isAlias = (path: string, protectedPath: string): boolean =>
  isProtectedOrAlias(path, protectedPath) && takeSameDepth(path, protectedPath) !== protectedPath;

const isNamedAnywhere = (path: string): boolean =>
  foldPath(basename(path)) === PROTECTED_NAME_ANYWHERE && !path.split('/').includes('node_modules');

const isNameAlias = (path: string): boolean => basename(path) !== PROTECTED_NAME_ANYWHERE;

const holdsPath = (path: string, heldPath: string): boolean =>
  `${foldPath(heldPath)}/`.startsWith(`${foldPath(path)}/`);

const PROTECTED_TOP_SEGMENTS: ReadonlySet<string> = new Set(
  [QA_E2E_ROOT, 'package.json', ...PROTECTED_CONFIG_PATHS, ...FORBIDDEN_QA_ARTIFACT_PATHS].map(
    foldTopSegment,
  ),
);

const isGuardedFromLinks = (path: string): boolean =>
  (PROTECTED_TOP_SEGMENTS.has(foldTopSegment(path)) || isNamedAnywhere(path)) &&
  !FORBIDDEN_QA_ARTIFACT_PATHS.includes(path);

const PLAYWRIGHT_OUTPUT_PATTERN = new RegExp(`^${QA_E2E_ROOT}/(?:test-results|playwright-report)/`);

const TEST_FILE_PATTERN = /\.(?:spec|test)\.[cm]?[jt]sx?$/i;

const REGULAR_MODE = '100644';

const EXECUTABLE_MODE = '100755';

const OWNER_EXECUTE_BIT = 0o100;

const SHA256_ID_LENGTH = 64;

export const CRLF_NEUTRAL_SUFFIXES: readonly string[] = [
  '.ts',
  '.mts',
  '.cts',
  '.json',
  '.yaml',
  '.yml',
  '/.npmrc',
];

export const CRLF_NEUTRAL_ROOT_PATHS: readonly string[] = ['.pnpmfile.cjs', '.pnpmfile.mjs'];

const SYMLINK_MODE = '120000';

const SUBMODULE_MODE = '160000';

const CACHED_INDEX_TAG = 'H';

const STATUS_TAG_LENGTH = 2;

const LINE_PREFIX_PATTERN = /^\//;

const UNSPECIFIED_ATTRIBUTE = 'unspecified';

const MISSING_DIRECTORY_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

const GIT_TIMEOUT_MS = 60_000;

export const exitCodeForQaCategory = (category: QaCategory): QaExitCode =>
  category === 'ok' ? 0 : QA_FAILURE_EXIT_CODES[category];

export const categoryForQaExitCode = (exitCode: QaExitCode): QaCategory =>
  QA_CATEGORY_BY_EXIT_CODE[exitCode];

export const compareQaExitCodePriority = (left: QaExitCode, right: QaExitCode): number =>
  QA_EXIT_CODE_PRIORITY.indexOf(left) - QA_EXIT_CODE_PRIORITY.indexOf(right);

export const pickHigherPriorityQaFailure = (
  current: QaFailure | null,
  next: QaFailure | null,
): QaFailure | null => {
  if (current === null) {
    return next;
  }
  if (next === null) {
    return current;
  }
  return compareQaExitCodePriority(next.exitCode, current.exitCode) < 0 ? next : current;
};

export const newQaFailure = (
  params: QaFailureCause & {
    readonly phase: QaPhaseName;
    readonly message: string;
    readonly protectedDiff?: readonly string[];
    readonly logPath?: string;
  },
): QaFailure => ({
  exitCode: QA_FAILURE_EXIT_CODES[params.category],
  category: params.category,
  code: params.code,
  phase: params.phase,
  message: params.message.length > 0 ? params.message : params.code,
  protectedDiff: params.protectedDiff ?? [],
  ...(params.logPath === undefined ? {} : { logPath: params.logPath }),
});

const usageFailure = (code: QaOtherErrorCode, message: string): QaFailure =>
  newQaFailure({ category: 'usage_error', code, phase: 'PREFLIGHT', message });

const blankToNull = (value: string | undefined): string | null =>
  value === undefined || value.trim().length === 0 ? null : value.trim();

export const validateQaRunArgs = (raw: QaRunOptionsInput): Result<QaRunArgs, QaFailure> =>
  validateZodSchema(QaRunOptionsSchema, raw)
    .mapErr((error) => usageFailure('invalid_options', error.message))
    .andThen((options) => {
      const qaSha = blankToNull(options.qaSha)?.toLowerCase() ?? null;
      const spec = blankToNull(options.spec);
      const grep = blankToNull(options.grep);
      if (qaSha !== null && (spec !== null || grep !== null)) {
        return err(
          usageFailure(
            'qa_sha_subset_forbidden',
            '--qa-sha と --spec / --grep は併用できません（部分実行で全体合格を装えないようにするため）',
          ),
        );
      }
      if (qaSha !== null && !QA_SHA_PATTERN.test(qaSha)) {
        return err(
          usageFailure(
            'qa_sha_invalid',
            `--qa-sha には完全な 40 桁（SHA-256 リポジトリでは 64 桁）の16進数コミット SHA を指定してください。短縮 SHA・タグ・ブランチ名は同名の ref にすり替えられるため使えません: ${qaSha}`,
          ),
        );
      }
      const optionLike = [spec, grep].find((value) => value?.startsWith('-') === true);
      if (optionLike !== undefined) {
        return err(
          usageFailure(
            'invalid_options',
            `--spec / --grep に - で始まる値は指定できません: ${optionLike}`,
          ),
        );
      }
      return validateZodSchema(QaRunArgsSchema, { cwd: options.cwd, qaSha, spec, grep }).mapErr(
        (error) => usageFailure('invalid_options', error.message),
      );
    });

export const redactDatabaseUrl = (databaseUrl: string): string => {
  const parsed = URL.parse(databaseUrl);
  if (parsed === null) {
    return '***';
  }
  const hasCredentials = parsed.username.length > 0 || parsed.password.length > 0;
  return `${parsed.protocol}//${hasCredentials ? '***@' : ''}${parsed.host}${parsed.pathname}${parsed.search}`;
};

const readErrnoCode = (cause: unknown): string | null => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : null;
};

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const lockFailure = (cause: unknown): QaFailure =>
  newQaFailure({
    category: 'infra_error',
    code: 'lock_io_failed',
    phase: 'PREFLIGHT',
    message: `.keel/qa.lock の操作に失敗しました: ${describeCause(cause)}`,
  });

const ensureDirectory = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(path, { recursive: true });
  },
  (cause) => cause,
);

const writeExclusive = Result.fromThrowable(
  (path: string, content: string): void => {
    writeFileSync(path, content, { encoding: 'utf8', flag: 'wx' });
  },
  (cause) => cause,
);

const linkExclusive = Result.fromThrowable(
  (source: string, target: string): void => {
    linkSync(source, target);
  },
  (cause) => cause,
);

const replaceFile = Result.fromThrowable(
  (source: string, target: string): void => {
    renameSync(source, target);
  },
  (cause) => cause,
);

const removeFile = Result.fromThrowable(
  (path: string): void => {
    unlinkSync(path);
  },
  (cause) => cause,
);

const readText = Result.fromThrowable(
  (path: string): string => readFileSync(path, 'utf8'),
  (cause) => cause,
);

const parseJsonValue = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => cause,
);

const readLockFile = (path: string): Result<QaLockFile, 'missing' | 'corrupt'> =>
  readText(path)
    .mapErr((cause): 'missing' | 'corrupt' =>
      readErrnoCode(cause) === 'ENOENT' ? 'missing' : 'corrupt',
    )
    .andThen((text) =>
      parseJsonValue(text)
        .mapErr((): 'corrupt' => 'corrupt')
        .andThen((raw) =>
          validateZodSchema(QaLockFileSchema, raw).mapErr((): 'corrupt' => 'corrupt'),
        ),
    );

const serializeLock = (lock: QaLockFile): string => `${JSON.stringify(lock, null, 2)}\n`;

const publishLockAtomically = (lockPath: string, lock: QaLockFile): Result<void, unknown> => {
  const stagingPath = `${lockPath}.${lock.runId}.tmp`;
  return writeExclusive(stagingPath, serializeLock(lock)).andThen(() => {
    const linked = linkExclusive(stagingPath, lockPath);
    removeFile(stagingPath);
    return linked;
  });
};

const laneBusyFailure = (owner: QaLockFile): QaFailure =>
  newQaFailure({
    category: 'lock_unavailable',
    code: 'lane_busy',
    phase: 'PREFLIGHT',
    message: `QA レーンは実行中です (pid=${owner.pid}, runId=${owner.runId})。完了を待って再実行してください`,
  });

const recoverStaleLock = (
  lockPath: string,
  stale: QaLockFile | null,
  deps: QaLockDeps,
): Result<void, QaFailure> => {
  (stale?.pgids ?? []).forEach((pgid) => {
    if (deps.isProcessAlive(pgid)) {
      deps.killProcessGroup({ pgid, signal: 'SIGKILL' });
    }
  });
  const current = readLockFile(lockPath);
  const unchanged = current.match(
    (lock) => stale !== null && isDeepStrictEqual(lock, stale),
    (reason) => reason === 'corrupt' && stale === null,
  );
  if (!unchanged) {
    return current.match(
      (lock) => (deps.isProcessAlive(lock.pid) ? err(laneBusyFailure(lock)) : ok(undefined)),
      () => ok(undefined),
    );
  }
  return removeFile(lockPath).orElse((cause) =>
    readErrnoCode(cause) === 'ENOENT' ? ok(undefined) : err(lockFailure(cause)),
  );
};

const newLaneLockHandle = (lockPath: QaFilePath, initial: QaLockFile): QaLaneLock => ({
  path: lockPath,
  runId: initial.runId,
  updatePgids: (pgids: readonly ProcessId[]) =>
    readLockFile(lockPath)
      .mapErr(lockFailure)
      .andThen((current) => {
        if (current.runId !== initial.runId) {
          return err(lockFailure('別の実行に .keel/qa.lock が奪われました'));
        }
        const stagingPath = `${lockPath}.${initial.runId}.update.tmp`;
        const next: QaLockFile = { ...current, pgids: [...new Set(pgids)] };
        return writeExclusive(stagingPath, serializeLock(next))
          .andThen(() => replaceFile(stagingPath, lockPath))
          .mapErr(lockFailure);
      }),
  release: () => {
    const current = readLockFile(lockPath);
    if (current.isOk() && current.value.runId === initial.runId) {
      removeFile(lockPath);
    }
  },
});

export const acquireQaLaneLock = (
  params: { readonly cwd: DirectoryPath; readonly runId: QaRunId },
  deps: QaLockDeps,
): Result<QaLaneLock, QaFailure> => {
  const keelDir = join(params.cwd, '.keel');
  const lockPath = QaFilePathSchema.safeParse(join(keelDir, 'qa.lock'));
  if (!lockPath.success) {
    return err(lockFailure(lockPath.error.message));
  }
  const lock: QaLockFile = {
    pid: deps.currentPid(),
    pgids: [],
    runId: params.runId,
    acquiredAt: new Date(deps.now()).toISOString(),
  };
  const attempt = (): Result<QaLaneLock, unknown> =>
    publishLockAtomically(lockPath.data, lock).map(() => newLaneLockHandle(lockPath.data, lock));

  return ensureDirectory(keelDir)
    .mapErr(lockFailure)
    .andThen(() =>
      attempt().orElse((cause) => {
        if (readErrnoCode(cause) !== 'EEXIST') {
          return err(lockFailure(cause));
        }
        const existing = readLockFile(lockPath.data);
        const owner = existing.match(
          (current) => current,
          () => null,
        );
        if (owner !== null && deps.isProcessAlive(owner.pid)) {
          return err(laneBusyFailure(owner));
        }
        return recoverStaleLock(lockPath.data, owner, deps).andThen(() =>
          attempt().mapErr((retryCause) =>
            readErrnoCode(retryCause) === 'EEXIST'
              ? readLockFile(lockPath.data).match(laneBusyFailure, () => lockFailure(retryCause))
              : lockFailure(retryCause),
          ),
        );
      }),
    );
};

export const GIT_ISOLATION_ARGS: readonly string[] = [
  '--no-pager',
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
];

const NO_LAZY_FETCH = '--no-lazy-fetch';

const GUARD_GIT_ARGS: readonly string[] = [
  '--no-pager',
  NO_LAZY_FETCH,
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
];

const GIT_USAGE_EXIT_CODE = 129;

const runGit = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  args: readonly string[],
): ResultAsync<CheckResult, QaFailure> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'git',
    command: 'git',
    args: [...GUARD_GIT_ARGS, ...args],
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
  })
    .mapErr((error) =>
      newQaFailure({
        category: 'infra_error',
        code: 'git_failed',
        phase: 'PREFLIGHT',
        message: error.message,
      }),
    )
    .asyncAndThen((params) =>
      deps.exec(params).mapErr((error) =>
        newQaFailure({
          category: 'infra_error',
          code: 'git_failed',
          phase: 'PREFLIGHT',
          message: `git を実行できません: ${describeCause(error.cause)}`,
        }),
      ),
    );

const gitFailure = (args: readonly string[], result: CheckResult): QaFailure =>
  newQaFailure({
    category: 'infra_error',
    code: 'git_failed',
    phase: 'PREFLIGHT',
    message:
      result.exitCode === GIT_USAGE_EXIT_CODE && result.stderr.includes(NO_LAZY_FETCH)
        ? `${UNSUPPORTED_GIT_REASON}。--qa-sha を外して実行しないでください（今の Git は ${NO_LAZY_FETCH} を受け付けません）`
        : `git ${args.join(' ')} が失敗しました (exit ${result.exitCode}): ${result.stderr}`,
  });

const runGitListing = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  args: QaGitListingArgs | GitSnapshotListingArgs<QaSha | 'HEAD'>,
): ResultAsync<
  { readonly fields: readonly string[]; readonly warning: ProcessOutput },
  QaFailure
> =>
  runGit(deps, cwd, args).andThen((result) =>
    result.ok
      ? okAsync({ fields: result.stdout.split('\0').slice(0, -1), warning: result.stderr })
      : errAsync(gitFailure(args, result)),
  );

const runGitFields = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  args: QaGitListingArgs | GitSnapshotListingArgs<QaSha | 'HEAD'>,
): ResultAsync<readonly string[], QaFailure> =>
  runGitListing(deps, cwd, args).map(({ fields }) => fields);

const parseEntry = (field: string, idColumn: 1 | 2): GitTreeEntry => {
  const tabIndex = field.indexOf('\t');
  const columns = field.slice(0, tabIndex).split(' ');
  return { mode: columns[0] ?? '', id: columns[idColumn] ?? '', path: field.slice(tabIndex + 1) };
};

const readTreeEntries = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  commit: QaSha | GitCommitId | 'HEAD',
): ResultAsync<readonly GitTreeEntry[], QaFailure> =>
  runGitFields(deps, cwd, ['ls-tree', '-r', '-z', commit]).map((fields) =>
    fields.map((field) => parseEntry(field, 2)),
  );

const readIndexEntries = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
): ResultAsync<readonly GitTreeEntry[], QaFailure> =>
  runGitFields(deps, cwd, ['ls-files', '-s', '-z']).map((fields) =>
    fields.map((field) => parseEntry(field, 1)),
  );

const listFilePathsWithWarning = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  args: QaGitFileSelection,
): ResultAsync<{ readonly paths: readonly string[]; readonly warning: ProcessOutput }, QaFailure> =>
  runGitListing(deps, cwd, ['ls-files', '-z', '-t', ...args]).map(({ fields, warning }) => ({
    paths: fields.map((entry) => entry.slice(STATUS_TAG_LENGTH)),
    warning,
  }));

const listFilePaths = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  args: QaGitFileSelection,
): ResultAsync<readonly string[], QaFailure> =>
  listFilePathsWithWarning(deps, cwd, args).map(({ paths }) => paths);

const removeLinePrefixes = (entries: readonly string[]): readonly string[] =>
  entries.map((entry) => entry.replace(LINE_PREFIX_PATTERN, ''));

const listDiffPaths = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  args: QaGitDiffRange,
): ResultAsync<readonly string[], QaFailure> =>
  runGitFields(deps, cwd, [
    'diff',
    '-z',
    '--name-only',
    '--no-renames',
    '--line-prefix=/',
    ...args,
  ]).map(removeLinePrefixes);

const newProtectedPaths = (paths: readonly string[]): readonly QaFilePath[] =>
  [...new Set(paths)].toSorted().flatMap((path) => {
    const parsed = QaFilePathSchema.safeParse(path);
    return parsed.success ? [parsed.data] : [];
  });

const WORK_TREE_ARGS: readonly string[] = ['rev-parse', '--is-inside-work-tree', '--show-prefix'];

const describeMisplacedProject = (isInsideWorkTree: boolean, prefix: string): string =>
  isInsideWorkTree
    ? `実行した場所が Git のリポジトリのルートではないため、その外にある設定が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。案件のルートで実行していないなら、案件のルートで実行し直してください。案件のルートで実行しているなら、案件を Git のリポジトリのルートに置いてコミットし、そのコミット以降で QA を凍結し直してください: ${prefix}`
    : '実行した場所が Git の作業ツリーの外にあるため（core.worktree などの設定で、作業ツリーが別の場所を向いています）、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、その設定を外してください';

const verifyProjectAtGitRoot = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
): ResultAsync<void, QaFailure> =>
  runGit(deps, cwd, WORK_TREE_ARGS).andThen((result) => {
    if (!result.ok) {
      return errAsync(gitFailure(WORK_TREE_ARGS, result));
    }
    const [inside, ...prefixLines] = result.stdout.split('\n');
    const isInsideWorkTree = inside === 'true';
    const prefix = prefixLines.join('\n');
    return isInsideWorkTree && prefix.length === 0
      ? okAsync(undefined)
      : errAsync(
          newQaFailure({
            category: 'guard_violation',
            code: 'project_not_at_git_root',
            phase: 'PREFLIGHT',
            message: describeMisplacedProject(isInsideWorkTree, prefix),
          }),
        );
  });

const verifyAncestor = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  qaSha: QaSha,
): ResultAsync<void, QaFailure> =>
  runGit(deps, cwd, ['merge-base', '--is-ancestor', qaSha, 'HEAD']).andThen((result) =>
    result.ok
      ? okAsync(undefined)
      : errAsync(
          newQaFailure({
            category: 'guard_violation',
            code: 'qa_sha_not_ancestor',
            phase: 'PREFLIGHT',
            message: `--qa-sha ${qaSha} は HEAD の祖先ではありません（履歴改変の疑い）${result.stderr.length > 0 ? `: ${result.stderr}` : ''}`,
          }),
        ),
  );

const readNames = Result.fromThrowable(
  (directory: string): readonly string[] => readdirSync(directory),
  (cause) => cause,
);

const newUnreadableDirectoryFailure = (cause: unknown): QaFailure =>
  newQaFailure({
    category: 'infra_error',
    code: 'git_failed',
    phase: 'PREFLIGHT',
    message: `Git の作業ツリーのディレクトリを読めません: ${describeCause(cause)}`,
  });

const readRootNames = (cwd: DirectoryPath): Result<readonly string[], QaFailure> =>
  readNames(cwd).mapErr(newUnreadableDirectoryFailure);

const listSpellingsIn = (
  cwd: DirectoryPath,
  directory: string,
  foldedName: string,
): Result<readonly string[], QaFailure> =>
  readNames(join(cwd, directory))
    .map((names) =>
      names
        .filter((name) => foldPath(name) === foldedName)
        .map((name) => (directory === '' ? name : `${directory}/${name}`)),
    )
    .orElse((cause) =>
      MISSING_DIRECTORY_CODES.has(readErrnoCode(cause) ?? '')
        ? ok([])
        : err(newUnreadableDirectoryFailure(cause)),
    );

const listSpellingsOnDisk = (
  cwd: DirectoryPath,
  path: string,
): Result<readonly string[], QaFailure> =>
  foldPath(path)
    .split('/')
    .reduce<Result<readonly string[], QaFailure>>(
      (directories, foldedName) =>
        directories.andThen((parents) =>
          Result.combine(
            parents.map((directory) => listSpellingsIn(cwd, directory, foldedName)),
          ).map((paths) => paths.flat()),
        ),
      ok(['']),
    );

const pickOtherSpellings = (
  paths: readonly string[],
  protectedPaths: readonly string[],
): readonly string[] => {
  const spelled: ReadonlySet<string> = new Set(protectedPaths);
  const folded: ReadonlySet<string> = new Set(protectedPaths.map(foldPath));
  return paths.filter((path) => !spelled.has(path) && folded.has(foldPath(path)));
};

const newTooManyLinkedTsconfigsFailure = (linkedPaths: readonly string[]): QaFailure => {
  const protectedDiff = newProtectedPaths(linkedPaths);
  return newQaFailure({
    category: 'guard_violation',
    code: 'protected_config_modified',
    phase: 'PREFLIGHT',
    message: `tsconfig の extends・references をたどって、リンク越しに読むファイルの数が上限（${MAX_LINKED_TSCONFIGS} 個）を超えたため、Playwright が読む設定を最後までたどれず、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、止めて人に確かめてください: ${protectedDiff.join(', ')}`,
    protectedDiff,
  });
};

const collectTsconfigsOnDisk = (
  cwd: DirectoryPath,
  suiteTsconfigs: readonly string[],
): Result<
  { readonly tsconfigPaths: readonly string[]; readonly spellings: readonly string[] },
  QaFailure
> =>
  collectTsconfigPaths(cwd, suiteTsconfigs)
    .mapErr(newTooManyLinkedTsconfigsFailure)
    .andThen((tsconfigPaths) =>
      Result.combine(tsconfigPaths.map((path) => listSpellingsOnDisk(cwd, path))).map(
        (spellings) => ({ tsconfigPaths, spellings: spellings.flat() }),
      ),
    );

const CONFIG_DISCOVERY_ARGS: QaGitFileSelection = [
  '--others',
  '--exclude=node_modules',
  '--',
  SPELLINGS_OF_NAME_ANYWHERE,
];

const newDiscoveryWarning = (
  discoveryWarning: ProcessOutput,
  indexWarning: ProcessOutput,
): ProcessOutput =>
  ProcessOutputSchema.parse(
    indexWarning
      .split('\n')
      .reduce<readonly string[]>((lines, line) => {
        const index = lines.indexOf(line);
        return index === -1 ? lines : lines.toSpliced(index, 1);
      }, discoveryWarning.split('\n'))
      .join('\n'),
  );

const verifyDiscoveryCompleted = ({
  listingWarning,
}: QaScatteredConfigs): Result<void, QaFailure> =>
  listingWarning.length === 0
    ? ok(undefined)
    : err(
        newQaFailure({
          category: 'infra_error',
          code: 'git_failed',
          phase: 'PREFLIGHT',
          message: `下の階層の .npmrc を探す途中で Git が警告を出したため、すべてを調べ切れず、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、次の警告の原因を直してから、やり直してください（読めないディレクトリなら、読めるように権限を直すか、案件の外へ移します）: ${listingWarning}`,
        }),
      );

const collectScatteredConfigs = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  frozen: GitTreeSnapshot,
): ResultAsync<QaScatteredConfigs, QaFailure> =>
  ResultAsync.combine([
    listFilePathsWithWarning(deps, cwd, []),
    listFilePathsWithWarning(deps, cwd, CONFIG_DISCOVERY_ARGS),
  ]).andThen(([index, discovered]) => {
    const frozenPaths = frozen.entries.map(({ path }) => path);
    const named = [...frozenPaths, ...index.paths, ...discovered.paths].filter(isNamedAnywhere);
    const suiteTsconfigs = frozenPaths.filter(
      (path) => SUITE_TSCONFIG_PATTERN.test(path) && !path.split('/').includes('node_modules'),
    );
    return collectTsconfigsOnDisk(cwd, suiteTsconfigs).map(({ tsconfigPaths, spellings }) => {
      const paths = [...named.filter((path) => !isNameAlias(path)), ...tsconfigPaths].filter(
        (path) => !PROTECTED_CONFIG_PATHS.includes(path),
      );
      const aliases = [
        ...named.filter(isNameAlias),
        ...pickOtherSpellings([...frozenPaths, ...index.paths, ...spellings], tsconfigPaths),
      ];
      return {
        paths: newProtectedPaths(paths),
        notFrozen: newProtectedPaths(paths.filter((path) => !frozenPaths.includes(path))),
        frozenAliases: newProtectedPaths(aliases.filter((path) => frozenPaths.includes(path))),
        addedAliases: newProtectedPaths(aliases.filter((path) => !frozenPaths.includes(path))),
        listingWarning: newDiscoveryWarning(discovered.warning, index.warning),
      };
    });
  });

const collectPathsByMode = (
  entries: readonly GitTreeEntry[],
  scatteredPaths: readonly string[],
): { readonly links: readonly string[]; readonly submodules: readonly string[] } => {
  const listPaths = (expected: string): readonly string[] =>
    entries.flatMap(({ mode, path }) =>
      mode === expected &&
      (isGuardedFromLinks(path) ||
        scatteredPaths.some((scatteredPath) => holdsPath(path, scatteredPath))) &&
      !FORBIDDEN_QA_ARTIFACT_PATHS.includes(path)
        ? [path]
        : [],
    );
  return { links: listPaths(SYMLINK_MODE), submodules: listPaths(SUBMODULE_MODE) };
};

const describeUntrackableEntries = ({
  qaSha,
  frozenLinks,
  frozenSubmodules,
  addedLinks,
  addedSubmodules,
}: {
  readonly qaSha: QaSha;
  readonly frozenLinks: readonly QaFilePath[];
  readonly frozenSubmodules: readonly QaFilePath[];
  readonly addedLinks: readonly QaFilePath[];
  readonly addedSubmodules: readonly QaFilePath[];
}): readonly { readonly paths: readonly QaFilePath[]; readonly reason: string }[] => [
  {
    paths: frozenLinks,
    reason: `凍結したコミット（--qa-sha ${qaSha}）にシンボリックリンクが入っているため、リンク先の中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。認証情報などの秘密が無いことを確かめてから、通常のファイルかディレクトリに置き換えてコミットへ入れ、そのコミット以降で QA を凍結し直してください`,
  },
  {
    paths: frozenSubmodules,
    reason: `凍結したコミット（--qa-sha ${qaSha}）にサブモジュールが入っているため、サブモジュールの中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。認証情報などの秘密が無いことを確かめてから、サブモジュールをやめて中身を通常のファイルとしてコミットへ入れ、そのコミット以降で QA を凍結し直してください`,
  },
  {
    paths: addedLinks,
    reason: `--qa-sha ${qaSha} 以降にシンボリックリンクが Git に入っているため、リンク先の中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、凍結の時の状態に戻してください（新しく要るものでも、通常のファイルとして足さずに、止めて人に確かめてください）`,
  },
  {
    paths: addedSubmodules,
    reason: `--qa-sha ${qaSha} 以降にサブモジュールが Git に入っているため、サブモジュールの中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、凍結の時の状態に戻してください（新しく要るものでも、通常のファイルとして足さずに、止めて人に確かめてください）`,
  },
];

const verifyNoLinksOrSubmodules = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  qaSha: QaSha,
  frozenEntries: readonly GitTreeEntry[],
  scatteredPaths: readonly string[],
): ResultAsync<void, QaFailure> =>
  readIndexEntries(deps, cwd).andThen((indexEntries) => {
    const frozen = collectPathsByMode(frozenEntries, scatteredPaths);
    const tracked = collectPathsByMode(indexEntries, scatteredPaths);
    const frozenPaths = [...frozen.links, ...frozen.submodules];
    const isAdded = (path: string): boolean => !frozenPaths.includes(path);
    const protectedDiff = newProtectedPaths([
      ...frozenPaths,
      ...tracked.links,
      ...tracked.submodules,
    ]);
    return protectedDiff.length === 0
      ? okAsync(undefined)
      : errAsync(
          newQaFailure({
            category: 'guard_violation',
            code: 'tracked_link_or_submodule',
            phase: 'PREFLIGHT',
            message: joinReasons(
              describeUntrackableEntries({
                qaSha,
                frozenLinks: newProtectedPaths(frozen.links),
                frozenSubmodules: newProtectedPaths(frozen.submodules),
                addedLinks: newProtectedPaths(tracked.links.filter(isAdded)),
                addedSubmodules: newProtectedPaths(tracked.submodules.filter(isAdded)),
              }),
            ),
            protectedDiff,
          }),
        );
  });

const isPlaywrightOutputArtifact = (path: string): boolean =>
  PLAYWRIGHT_OUTPUT_PATTERN.test(path) && !TEST_FILE_PATTERN.test(path);

const collectIgnoredPaths = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  paths: readonly string[],
): ResultAsync<readonly string[], QaFailure> =>
  listFilePaths(deps, cwd, ['--others', '--ignored', '--exclude-standard', '--', ...paths]).map(
    (ignored) => ignored.filter((path) => !isPlaywrightOutputArtifact(path)),
  );

const pickFilteredPaths = (
  paths: readonly string[],
  fields: readonly string[],
): readonly string[] => paths.filter((_, index) => fields[index * 3 + 2] !== UNSPECIFIED_ATTRIBUTE);

const collectIndexTampering = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  paths: readonly string[],
): ResultAsync<
  { readonly tracked: readonly string[]; readonly hidden: readonly string[] },
  QaFailure
> =>
  runGitFields(deps, cwd, ['ls-files', '-z', '-v', '--', ...paths]).andThen((entries) => {
    const tracked = entries.map((entry) => ({
      tag: entry.slice(0, 1),
      path: entry.slice(STATUS_TAG_LENGTH),
    }));
    const flagged = tracked.flatMap((entry) =>
      entry.tag === CACHED_INDEX_TAG ? [] : [entry.path],
    );
    const trackedPaths = [...new Set(tracked.map((entry) => entry.path))];
    return trackedPaths.length === 0
      ? okAsync({ tracked: trackedPaths, hidden: flagged })
      : runGitFields(deps, cwd, ['check-attr', '-z', 'filter', '--', ...trackedPaths]).map(
          (fields) => ({
            tracked: trackedPaths,
            hidden: [...flagged, ...pickFilteredPaths(trackedPaths, fields)],
          }),
        );
  });

const newBlobId = (content: Buffer, frozenId: string): string =>
  createHash(frozenId.length === SHA256_ID_LENGTH ? 'sha256' : 'sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');

const normalizeCrlf = (content: Buffer): Buffer =>
  content.includes(0)
    ? content
    : Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');

const isCrlfNeutral = (path: string, mode: string): boolean =>
  mode === REGULAR_MODE &&
  (CRLF_NEUTRAL_ROOT_PATHS.includes(path) ||
    CRLF_NEUTRAL_SUFFIXES.some((suffix) => `/${path}`.endsWith(suffix)));

const compareWithFrozen = Result.fromThrowable(
  (
    cwd: string,
    path: string,
    frozen: { readonly mode: string; readonly id: string },
  ): 'same' | 'line_endings' | 'changed' => {
    const stats = lstatSync(join(cwd, path));
    const mode = (stats.mode & OWNER_EXECUTE_BIT) === 0 ? REGULAR_MODE : EXECUTABLE_MODE;
    if (!stats.isFile() || mode !== frozen.mode) {
      return 'changed';
    }
    const content = readFileSync(join(cwd, path));
    if (newBlobId(content, frozen.id) === frozen.id) {
      return 'same';
    }
    const normalized = normalizeCrlf(content);
    if (newBlobId(normalized, frozen.id) !== frozen.id || normalized.includes('\r\n')) {
      return 'changed';
    }
    return isCrlfNeutral(path, mode) ? 'same' : 'line_endings';
  },
  (cause) => cause,
);

const collectContentChanges = (
  cwd: DirectoryPath,
  entries: readonly GitTreeEntry[],
): { readonly edited: readonly string[]; readonly lineEndings: readonly string[] } => {
  const compared = entries.map(({ mode, id, path }) =>
    compareWithFrozen(cwd, path, { mode, id }).match(
      (difference) => ({ path, difference }),
      () => ({ path, difference: 'changed' as const }),
    ),
  );
  const listPaths = (expected: 'line_endings' | 'changed'): readonly string[] =>
    compared.flatMap(({ path, difference }) => (difference === expected ? [path] : []));
  return { edited: listPaths('changed'), lineEndings: listPaths('line_endings') };
};

const isMissingOnDisk = Result.fromThrowable(
  (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) === undefined,
  (cause) => cause,
);

const isOnDisk = (cwd: DirectoryPath, path: string): boolean =>
  isMissingOnDisk(join(cwd, path)).match(
    (isMissing) => !isMissing,
    () => true,
  );

const LINE_ENDINGS_REASON =
  '保護対象の中身が、凍結の時と改行だけ違います（手元は CRLF です）。Git の設定か属性（core.autocrlf・eol=crlf など）による改行の変換が原因なら、凍結の時の中身に戻しても、凍結し直しても直りません。--qa-sha を外して実行しないでください。属性も設定も変えずに、止めて人に確かめてください（ルートの .gitattributes の末尾に * text=auto eol=lf を足してコミットし、止まったファイルを一度消してから取り出し直すと直ります。直らなければ、下の階層の .gitattributes か .git/info/attributes の指定が勝っています）';

const readDirectoryEntries = Result.fromThrowable(
  (path: string) => readdirSync(path, { withFileTypes: true }),
  readErrnoCode,
);

const collectHiddenEntries = (cwd: DirectoryPath, directory: string): readonly string[] =>
  readDirectoryEntries(join(cwd, directory)).match(
    (entries) =>
      entries.flatMap((entry) => {
        const path = `${directory}/${entry.name}`;
        if (foldPath(entry.name) === '.git') {
          return [path];
        }
        return entry.isDirectory() ? collectHiddenEntries(cwd, path) : [];
      }),
    (code) => (code === 'ENOENT' || code === 'ENOTDIR' ? [] : [directory]),
  );

const HIDDEN_ENTRIES_REASON =
  '保護対象の中に、.git という名前のものか、読めないディレクトリがあります。Git はその中身を答えないため、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。消さずに、止めて人に確かめてください';

const pickAliases = (
  paths: readonly string[],
  protectedPaths: readonly string[],
): readonly string[] =>
  paths.filter((path) => protectedPaths.some((protectedPath) => isAlias(path, protectedPath)));

const collectAliases = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  snapshot: GitTreeSnapshot,
  protectedPaths: readonly string[],
): ResultAsync<
  { readonly frozen: readonly string[]; readonly added: readonly string[] },
  QaFailure
> =>
  ResultAsync.combine([
    listFilePaths(deps, cwd, []),
    readRootNames(cwd).asyncAndThen((names) => okAsync(names)),
  ]).map(([indexPaths, rootNames]) => {
    const frozen = pickAliases(
      snapshot.entries.map(({ path }) => path),
      protectedPaths,
    );
    const inGit = [...new Set([...frozen, ...pickAliases(indexPaths, protectedPaths)])];
    const onlyOnDisk = pickAliases(rootNames, protectedPaths).filter(
      (name) => !inGit.some((path) => path === name || path.startsWith(`${name}/`)),
    );
    return {
      frozen,
      added: [...inGit.filter((path) => !frozen.includes(path)), ...onlyOnDisk],
    };
  });

const describeAliases = ({
  qaSha,
  frozenAliases,
  addedAliases,
}: {
  readonly qaSha: QaSha;
  readonly frozenAliases: readonly QaFilePath[];
  readonly addedAliases: readonly QaFilePath[];
}): readonly { readonly paths: readonly QaFilePath[]; readonly reason: string }[] => [
  {
    paths: frozenAliases,
    reason: `凍結したコミット（--qa-sha ${qaSha}）に、保護対象と綴りだけが違う名前（大文字と小文字の違いなど）が入っているため、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。認証情報などの秘密が無いことを確かめてから、正しい綴りに直してコミットへ入れ、そのコミット以降で QA を凍結し直してください`,
  },
  {
    paths: addedAliases,
    reason: `--qa-sha ${qaSha} 以降に、保護対象と綴りだけが違う名前（大文字と小文字の違いなど）が足されているため、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、凍結の時の状態に戻してください（Git に入っていないファイルは、消さずに、止めて人に確かめてください）`,
  },
];

const joinReasons = (
  reasons: readonly { readonly paths: readonly QaFilePath[]; readonly reason: string }[],
): string =>
  reasons
    .filter(({ paths }) => paths.length > 0)
    .map(({ paths, reason }) => `${reason}: ${paths.join(', ')}`)
    .join(' / ');

const collectProtectedPathGroups = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  qaSha: QaSha,
  snapshot: GitTreeSnapshot,
  protectedPaths: readonly string[],
): ResultAsync<
  {
    readonly changed: readonly string[];
    readonly lineEndings: readonly string[];
    readonly removedFromGit: readonly string[];
    readonly outsideGit: readonly string[];
    readonly hiddenFromGit: readonly string[];
  },
  QaFailure
> => {
  const paths = protectedPaths.map((path) => `:(literal)${path}`);
  const frozenEntries = snapshot.entries.filter(({ path }) =>
    protectedPaths.some((protectedPath) => isInProtectedPath(path, protectedPath)),
  );
  const frozenPaths = frozenEntries.map(({ path }) => path);
  return ResultAsync.combine([
    listDiffPaths(deps, cwd, [qaSha, '--', ...paths]),
    listFilePaths(deps, cwd, ['--others', '--exclude-standard', '--', ...paths]),
    collectIgnoredPaths(deps, cwd, paths),
    collectIndexTampering(deps, cwd, paths),
  ]).map(([diffPaths, untracked, ignored, { tracked, hidden }]) => {
    const contentChanges = collectContentChanges(cwd, frozenEntries);
    const notInIndex = [...untracked, ...ignored];
    const reported = [...notInIndex, ...hidden];
    const added = tracked.filter((path) => !frozenPaths.includes(path) && isOnDisk(cwd, path));
    return {
      changed: [
        ...diffPaths.filter((path) => !notInIndex.includes(path)),
        ...[...contentChanges.edited, ...added].filter((path) => !reported.includes(path)),
      ],
      lineEndings: contentChanges.lineEndings.filter(
        (path) => !reported.includes(path) && !diffPaths.includes(path),
      ),
      removedFromGit: notInIndex.filter((path) => frozenPaths.includes(path)),
      outsideGit: notInIndex.filter((path) => !frozenPaths.includes(path)),
      hiddenFromGit: hidden,
    };
  });
};

const verifyProtectedE2e = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  qaSha: QaSha,
  snapshot: GitTreeSnapshot,
): ResultAsync<void, QaFailure> =>
  ResultAsync.combine([
    collectProtectedPathGroups(deps, cwd, qaSha, snapshot, [QA_E2E_ROOT]),
    collectAliases(deps, cwd, snapshot, [QA_E2E_ROOT]),
  ]).andThen(([groups, aliases]) => {
    const changed = newProtectedPaths([
      ...groups.changed,
      ...groups.removedFromGit,
      ...groups.outsideGit,
      ...groups.hiddenFromGit,
    ]);
    const lineEndings = newProtectedPaths(groups.lineEndings);
    const hiddenEntries = newProtectedPaths(collectHiddenEntries(cwd, QA_E2E_ROOT));
    const protectedDiff = newProtectedPaths([
      ...changed,
      ...lineEndings,
      ...aliases.frozen,
      ...aliases.added,
      ...hiddenEntries,
    ]);
    return protectedDiff.length === 0
      ? okAsync(undefined)
      : errAsync(
          newQaFailure({
            category: 'guard_violation',
            code: 'protected_e2e_modified',
            phase: 'PREFLIGHT',
            message: joinReasons([
              {
                paths: changed,
                reason: `--qa-sha ${qaSha} 以降に ${QA_E2E_ROOT}/ が変更されています`,
              },
              { paths: lineEndings, reason: LINE_ENDINGS_REASON },
              ...describeAliases({
                qaSha,
                frozenAliases: newProtectedPaths(aliases.frozen),
                addedAliases: newProtectedPaths(aliases.added),
              }),
              { paths: hiddenEntries, reason: HIDDEN_ENTRIES_REASON },
            ]),
            protectedDiff,
          }),
        );
  });

const isProtectedDependency = (name: string): boolean =>
  name.startsWith('@keel/') || PROTECTED_DEPENDENCY_NAMES.has(name);

const newProtectedPackageView = (
  source: PackageJsonProtectedSource,
): ReadonlyMap<string, unknown> =>
  new Map<string, unknown>([
    ['scripts', source.scripts],
    ['pnpm', source.pnpm],
    ['resolutions', source.resolutions],
    ...PROTECTED_DEPENDENCY_FIELDS.flatMap((field) =>
      Object.entries(source[field] ?? {})
        .filter(([name]) => isProtectedDependency(name))
        .map(([name, version]): readonly [string, unknown] => [`${field}.${name}`, version]),
    ),
  ]);

const parseProtectedPackageJson = (text: string | null): ReadonlyMap<string, unknown> | null => {
  if (text === null) {
    return null;
  }
  return parseJsonValue(text)
    .andThen((raw) => validateZodSchema(PackageJsonProtectedSourceSchema, raw))
    .match(newProtectedPackageView, () => null);
};

export const diffProtectedPackageJson = ({
  baseline,
  current,
}: {
  readonly baseline: string | null;
  readonly current: string | null;
}): readonly string[] => {
  if (baseline === null && current === null) {
    return [];
  }
  const baselineView = parseProtectedPackageJson(baseline);
  const currentView = parseProtectedPackageJson(current);
  if (baselineView === null || currentView === null) {
    return ['package.json'];
  }
  const keys = new Set([...baselineView.keys(), ...currentView.keys()]);
  return [...keys]
    .filter((key) => !isDeepStrictEqual(baselineView.get(key), currentView.get(key)))
    .toSorted()
    .map((key) => `package.json#${key}`);
};

const describeProtectedConfigViolation = ({
  qaSha,
  changed,
  lineEndings,
  removedFromGit,
  outsideGit,
  hiddenFromGit,
  frozenAliases,
  addedAliases,
  hiddenEntries,
}: {
  readonly qaSha: QaSha;
  readonly changed: readonly QaFilePath[];
  readonly lineEndings: readonly QaFilePath[];
  readonly removedFromGit: readonly QaFilePath[];
  readonly outsideGit: readonly QaFilePath[];
  readonly hiddenFromGit: readonly QaFilePath[];
  readonly frozenAliases: readonly QaFilePath[];
  readonly addedAliases: readonly QaFilePath[];
  readonly hiddenEntries: readonly QaFilePath[];
}): string =>
  joinReasons([
    {
      paths: changed,
      reason: `--qa-sha ${qaSha} 以降に保護された設定が変更されています。--qa-sha を外して実行しないでください。意図していない変更なら、凍結の時の中身に戻してください（凍結の時に Git に無かったファイルは、消さずに人に確かめてください）。意図した変更なら、認証情報などの秘密が無いことを確かめてからコミットへ入れ、そのコミット以降で QA を凍結し直してください`,
    },
    { paths: lineEndings, reason: LINE_ENDINGS_REASON },
    {
      paths: removedFromGit,
      reason: `--qa-sha ${qaSha} 以降に保護された設定が変更されています（凍結の時は Git に入っていましたが、その後 Git から外されています）。凍結し直さず、凍結の時の中身で Git に戻してください`,
    },
    {
      paths: outsideGit.filter((path) => !SECRET_FREE_CONFIG_PATHS.has(path)),
      reason:
        '保護された設定が Git に入っていない（未追跡か、無視されている）ため、凍結時から変わっていないことを確かめられません。消さずに、まず中身に認証情報などの秘密が無いことを確かめてください。秘密があるなら、Git に入れずに止めて、人に確かめてください。無ければ、Git に入れて、そのコミット以降で QA を凍結し直してください',
    },
    {
      paths: outsideGit.filter((path) => SECRET_FREE_CONFIG_PATHS.has(path)),
      reason:
        '保護された設定が Git に入っていない（未追跡か、無視されている）ため、凍結時から変わっていないことを確かめられません。消さずにコミットへ入れ、そのコミット以降で QA を凍結し直してください',
    },
    {
      paths: hiddenFromGit,
      reason:
        '保護された設定に Git の filter 属性・assume-unchanged・skip-worktree のどれかが付いているため、凍結時から変わっていないことを確かめられません。その指定を外してください',
    },
    ...describeAliases({ qaSha, frozenAliases, addedAliases }),
    { paths: hiddenEntries, reason: HIDDEN_ENTRIES_REASON },
  ]);

const verifyProtectedConfig = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  qaSha: QaSha,
  snapshot: GitSnapshot,
  scattered: QaScatteredConfigs,
): ResultAsync<void, QaFailure> =>
  ResultAsync.combine([
    collectProtectedPathGroups(deps, cwd, qaSha, snapshot, [
      ...PROTECTED_CONFIG_PATHS,
      ...scattered.paths,
    ]),
    collectAliases(deps, cwd, snapshot, ['package.json', ...PROTECTED_CONFIG_PATHS]),
  ]).andThen(([groups, aliases]) => {
    const current = readText(join(cwd, 'package.json')).match(
      (text) => text,
      () => null,
    );
    const changed = newProtectedPaths([
      ...groups.changed,
      ...diffProtectedPackageJson({ baseline: snapshot.packageJson, current }),
    ]);
    const lineEndings = newProtectedPaths(groups.lineEndings);
    const removedFromGit = newProtectedPaths(groups.removedFromGit);
    const outsideGit = newProtectedPaths([
      ...groups.outsideGit,
      ...scattered.notFrozen.filter(
        (path) => !groups.changed.includes(path) && existsSync(join(cwd, path)),
      ),
    ]);
    const hiddenFromGit = newProtectedPaths(groups.hiddenFromGit);
    const frozenAliases = newProtectedPaths([...aliases.frozen, ...scattered.frozenAliases]);
    const addedAliases = newProtectedPaths([...aliases.added, ...scattered.addedAliases]);
    const hiddenEntries = newProtectedPaths(
      PROTECTED_CONFIG_PATHS.flatMap((path) => collectHiddenEntries(cwd, path)),
    );
    const protectedDiff = newProtectedPaths([
      ...changed,
      ...lineEndings,
      ...removedFromGit,
      ...outsideGit,
      ...hiddenFromGit,
      ...frozenAliases,
      ...addedAliases,
      ...hiddenEntries,
    ]);
    return protectedDiff.length === 0
      ? okAsync(undefined)
      : errAsync(
          newQaFailure({
            category: 'guard_violation',
            code: 'protected_config_modified',
            phase: 'PREFLIGHT',
            message: describeProtectedConfigViolation({
              qaSha,
              changed,
              lineEndings,
              removedFromGit,
              outsideGit,
              hiddenFromGit,
              frozenAliases,
              addedAliases,
              hiddenEntries,
            }),
            protectedDiff,
          }),
        );
  });

const isForbiddenArtifact = (path: string): boolean =>
  FORBIDDEN_QA_ARTIFACT_PATHS.some((artifact) => isProtectedOrAlias(path, artifact));

const collectForbiddenPaths = (entries: readonly GitTreeEntry[]): readonly string[] =>
  entries.map(({ path }) => path).filter(isForbiddenArtifact);

const verifyForbiddenQaArtifacts = (
  deps: QaGuardDeps,
  cwd: DirectoryPath,
  qaSha: QaSha,
  { frozen, head }: GitTreePair,
): ResultAsync<void, QaFailure> =>
  readIndexEntries(deps, cwd).andThen((indexEntries) => {
    const frozenPaths = collectForbiddenPaths(frozen.entries);
    const indexPaths = collectForbiddenPaths(indexEntries);
    const headPaths = collectForbiddenPaths(head.entries);
    const trackedPaths = [...indexPaths, ...headPaths];
    const protectedDiff = newProtectedPaths([...frozenPaths, ...trackedPaths]);
    if (protectedDiff.length === 0) {
      return okAsync(undefined);
    }
    const message =
      trackedPaths.length === 0
        ? `--qa-sha ${qaSha} に QA ワークツリーの成果物が含まれています（成果物を含まないコミットで --qa-sha を取り直してください）: ${protectedDiff.join(', ')}`
        : `QA ワークツリーの成果物が Git に追跡またはコミットされています（コミットから除外してください）: ${protectedDiff.join(', ')}`;
    return errAsync(
      newQaFailure({
        category: 'guard_violation',
        code: 'forbidden_qa_artifact_tracked',
        phase: 'PREFLIGHT',
        message,
        protectedDiff,
      }),
    );
  });

const readHeadCommit = (deps: QaGuardDeps, cwd: DirectoryPath): ResultAsync<string, QaFailure> => {
  const args = ['rev-parse', '--verify', 'HEAD^{commit}'];
  return runGit(deps, cwd, args).andThen((result) =>
    result.ok ? okAsync(result.stdout) : errAsync(gitFailure(args, result)),
  );
};

const FETCH_PARENT_NAME = '.keel';

const newFetchFailure = (qaSha: QaSha, error: IsolatedFetchError): QaFailure =>
  newQaFailure({
    category: 'infra_error',
    code: 'git_failed',
    phase: 'PREFLIGHT',
    message:
      error.kind === 'FetchRejected'
        ? `--qa-sha ${qaSha} と HEAD を、手元の Git から別の場所へ取り寄せられないため、確かめられません（手元の Git の中身が壊れているか、差し替えられているか、足りません。--filter を付けて一部だけを取った clone も、足りないので止まります）。--qa-sha を外して実行しないでください。やり直さず、凍結し直さず、手元の Git も直さずに、止めて人に確かめてください: ${error.message}`
        : `--qa-sha ${qaSha} と HEAD を、手元の Git から別の場所へ取り寄せて確かめる準備ができません。--qa-sha を外して実行しないでください: ${error.message}`,
  });

const verifyFetchedAncestor = (
  deps: QaGuardDeps,
  gitDir: DirectoryPath,
  commits: { readonly frozen: GitCommitId; readonly head: GitCommitId },
): ResultAsync<void, QaFailure> => {
  const args = ['merge-base', '--is-ancestor', commits.frozen, commits.head];
  return runGit(deps, gitDir, args).andThen((result) => {
    if (result.ok) {
      return okAsync(undefined);
    }
    return errAsync(
      result.exitCode === 1
        ? newQaFailure({
            category: 'guard_violation',
            code: 'qa_sha_not_ancestor',
            phase: 'PREFLIGHT',
            message: `手元の Git から別の場所へ取り寄せた履歴では、--qa-sha ${commits.frozen} は HEAD（${commits.head}）の祖先ではありません（info/grafts や commit-graph で、手元の履歴だけがつなぎ替えられている疑い）。--qa-sha を外して実行しないでください。凍結し直さず、止めて人に確かめてください`,
          })
        : gitFailure(args, result),
    );
  });
};

const readCommittedPackageJson = (
  deps: QaGuardDeps,
  gitDir: DirectoryPath,
  commit: QaSha | GitCommitId,
  entries: readonly GitTreeEntry[],
): ResultAsync<string | null, QaFailure> => {
  const isReadable = entries.some(
    ({ mode, path }) => isInProtectedPath(path, 'package.json') && mode !== SUBMODULE_MODE,
  );
  if (!isReadable) {
    return okAsync(null);
  }
  const args = ['cat-file', '-p', `${commit}:package.json`];
  return runGit(deps, gitDir, args).andThen((result) =>
    result.ok ? okAsync(result.stdout) : errAsync(gitFailure(args, result)),
  );
};

const readSnapshot = (
  deps: QaGuardDeps,
  gitDir: DirectoryPath,
  commit: GitCommitId,
): ResultAsync<GitSnapshot, QaFailure> =>
  readTreeEntries(deps, gitDir, commit).andThen((entries) =>
    readCommittedPackageJson(deps, gitDir, commit, entries).map((packageJson) => ({
      entries,
      packageJson,
    })),
  );

const readSnapshotPair = (
  deps: QaGuardDeps,
  gitDir: DirectoryPath,
  commits: { readonly frozen: GitCommitId; readonly head: GitCommitId },
): ResultAsync<GitSnapshotPair, QaFailure> =>
  ResultAsync.combine([
    readSnapshot(deps, gitDir, commits.frozen),
    readSnapshot(deps, gitDir, commits.head),
    runGitFields(deps, gitDir, [
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--name-only',
      '--line-prefix=/',
      commits.frozen,
      commits.head,
    ]).map(removeLinePrefixes),
  ]).map(([frozen, head, changed]) => ({ frozen, head, changed }));

const isProtectedConfigChange = (path: string): boolean =>
  PROTECTED_CONFIG_PATHS.some((protectedPath) => isInProtectedPath(path, protectedPath)) ||
  (isNamedAnywhere(path) && !isNameAlias(path));

const isConfigAlias = (path: string): boolean =>
  ['package.json', ...PROTECTED_CONFIG_PATHS].some((protectedPath) =>
    isAlias(path, protectedPath),
  ) ||
  (isNamedAnywhere(path) && isNameAlias(path));

const splitByOrigin = (
  commits: GitSnapshotPair,
  isTarget: (entry: GitTreeEntry) => boolean,
): { readonly frozen: readonly QaFilePath[]; readonly added: readonly QaFilePath[] } => {
  const listPaths = ({ entries }: GitSnapshot): readonly QaFilePath[] =>
    newProtectedPaths(entries.filter(isTarget).map(({ path }) => path));
  const frozen = listPaths(commits.frozen);
  return { frozen, added: listPaths(commits.head).filter((path) => !frozen.includes(path)) };
};

export const compareFetchedCommits = (
  qaSha: QaSha,
  commits: GitSnapshotPair,
): Result<void, QaFailure> => {
  const links = splitByOrigin(
    commits,
    ({ mode, path }) => mode === SYMLINK_MODE && isGuardedFromLinks(path),
  );
  const submodules = splitByOrigin(
    commits,
    ({ mode, path }) => mode === SUBMODULE_MODE && isGuardedFromLinks(path),
  );
  const e2eAliases = splitByOrigin(commits, ({ path }) => isAlias(path, QA_E2E_ROOT));
  const configAliases = splitByOrigin(commits, ({ path }) => isConfigAlias(path));
  const artifacts = splitByOrigin(commits, ({ path }) => isForbiddenArtifact(path));
  const isArtifactInHead = commits.head.entries.some(({ path }) => isForbiddenArtifact(path));
  const checks: readonly {
    readonly code: QaGuardErrorCode;
    readonly reasons: readonly { readonly paths: readonly QaFilePath[]; readonly reason: string }[];
  }[] = [
    {
      code: 'tracked_link_or_submodule',
      reasons: describeUntrackableEntries({
        qaSha,
        frozenLinks: links.frozen,
        frozenSubmodules: submodules.frozen,
        addedLinks: links.added,
        addedSubmodules: submodules.added,
      }),
    },
    {
      code: 'protected_e2e_modified',
      reasons: [
        {
          paths: newProtectedPaths(
            commits.changed.filter((path) => isInProtectedPath(path, QA_E2E_ROOT)),
          ),
          reason: `HEAD のコミットに入っている ${QA_E2E_ROOT}/ が、凍結したコミット（--qa-sha ${qaSha}）と違います。--qa-sha を外して実行しないでください。手元のファイルだけでなく、コミットの中身も凍結の時に戻してください`,
        },
        ...describeAliases({
          qaSha,
          frozenAliases: e2eAliases.frozen,
          addedAliases: e2eAliases.added,
        }),
      ],
    },
    {
      code: 'protected_config_modified',
      reasons: [
        {
          paths: newProtectedPaths([
            ...commits.changed.filter(isProtectedConfigChange),
            ...diffProtectedPackageJson({
              baseline: commits.frozen.packageJson,
              current: commits.head.packageJson,
            }),
          ]),
          reason: `HEAD のコミットに入っている保護された設定が、凍結したコミット（--qa-sha ${qaSha}）と違います。--qa-sha を外して実行しないでください。意図していない変更なら、手元のファイルだけでなく、コミットの中身も凍結の時に戻してください。意図した変更なら、認証情報などの秘密が無いことを確かめてからコミットへ入れ、そのコミット以降で QA を凍結し直してください`,
        },
        ...describeAliases({
          qaSha,
          frozenAliases: configAliases.frozen,
          addedAliases: configAliases.added,
        }),
      ],
    },
    {
      code: 'forbidden_qa_artifact_tracked',
      reasons: [
        {
          paths: [...artifacts.frozen, ...artifacts.added],
          reason: isArtifactInHead
            ? 'QA ワークツリーの成果物が Git にコミットされています（コミットから除外してください）'
            : `--qa-sha ${qaSha} に QA ワークツリーの成果物が含まれています（成果物を含まないコミットで --qa-sha を取り直してください）`,
        },
      ],
    },
  ];
  const violation = checks.find(({ reasons }) => reasons.some(({ paths }) => paths.length > 0));
  return violation === undefined
    ? ok(undefined)
    : err(
        newQaFailure({
          category: 'guard_violation',
          code: violation.code,
          phase: 'PREFLIGHT',
          message: joinReasons(violation.reasons),
          protectedDiff: newProtectedPaths(violation.reasons.flatMap(({ paths }) => paths)),
        }),
      );
};

const isLink = Result.fromThrowable(
  (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true,
  (cause) => cause,
);

const newFetchParentDir = (cwd: DirectoryPath, qaSha: QaSha): Result<DirectoryPath, QaFailure> => {
  const path = join(cwd, FETCH_PARENT_NAME);
  return isLink(path)
    .mapErr(describeCause)
    .andThen((linked) =>
      linked
        ? err(
            'シンボリックリンクなので、一時のリポジトリがリンク先に作られます。リンクを消さずに、止めて人に確かめてください',
          )
        : ensureDirectory(path).mapErr(describeCause),
    )
    .andThen(() => validateZodSchema(DirectoryPathSchema, path).mapErr(describeCause))
    .mapErr((reason) =>
      newFetchFailure(qaSha, {
        kind: 'WorkspaceFailed',
        message: `${FETCH_PARENT_NAME}/ を作れません: ${reason}`,
      }),
    );
};

const pickCommitPair = ([frozen, head]: readonly GitCommitId[]): Result<
  { readonly frozen: GitCommitId; readonly head: GitCommitId },
  IsolatedFetchError
> =>
  frozen === undefined || head === undefined
    ? err({ kind: 'InvalidCommits', message: '比べるコミットが 2 つそろいません' })
    : ok({ frozen, head });

const newSnapshotFailure = (failure: QaFailure): GitSnapshotFailure<QaFailure> => ({
  failure,
  isHistorySuspect: failure.code === 'qa_sha_not_ancestor',
});

export const readFetchedCommits = (
  { cwd, qaSha }: { readonly cwd: DirectoryPath; readonly qaSha: QaSha },
  deps: QaGuardDeps,
): ResultAsync<GitSnapshotPair, GitSnapshotFailure<QaFailure>> =>
  newFetchParentDir(cwd, qaSha)
    .asyncAndThen((parentDir) =>
      readHeadCommit(deps, cwd).map((headSha) => ({ parentDir, headSha })),
    )
    .mapErr(newSnapshotFailure)
    .andThen(({ parentDir, headSha }) =>
      fetchCommitsIsolated({ source: cwd, commits: [qaSha, headSha], parentDir }, deps).mapErr(
        (error) => ({
          failure: newFetchFailure(qaSha, error),
          isHistorySuspect: error.kind === 'FetchRejected',
        }),
      ),
    )
    .andThen(({ repository, commits }) => {
      const isolated: QaGuardDeps = { exec: newIsolatedExec(deps.exec, repository) };
      return pickCommitPair(commits)
        .mapErr((error) => newFetchFailure(qaSha, error))
        .asyncAndThen((pair) =>
          verifyFetchedAncestor(isolated, repository.gitDir, pair).andThen(() =>
            readSnapshotPair(isolated, repository.gitDir, pair),
          ),
        )
        .orTee(() => removeIsolatedRepository(repository))
        .andThen((snapshots) =>
          removeIsolatedRepository(repository)
            .map(() => snapshots)
            .mapErr((error) => newFetchFailure(qaSha, error)),
        )
        .mapErr(newSnapshotFailure);
    });

const verifyWorkingCopy = (
  { cwd, qaSha }: { readonly cwd: DirectoryPath; readonly qaSha: QaSha },
  { frozen, head }: GitTreePair,
  deps: QaGuardDeps,
  readPackageJson: () => ResultAsync<GitSnapshot['packageJson'], QaFailure>,
): ResultAsync<QaScatteredConfigs, QaFailure> =>
  collectScatteredConfigs(deps, cwd, frozen).andThen((scattered) =>
    verifyNoLinksOrSubmodules(deps, cwd, qaSha, frozen.entries, scattered.paths)
      .andThen(() => verifyProtectedE2e(deps, cwd, qaSha, frozen))
      .andThen(readPackageJson)
      .andThen((packageJson) =>
        verifyProtectedConfig(deps, cwd, qaSha, { ...frozen, packageJson }, scattered),
      )
      .andThen(() => verifyForbiddenQaArtifacts(deps, cwd, qaSha, { frozen, head }))
      .map(() => scattered),
  );

const isOnlyHiddenEntries = ({ message, protectedDiff }: QaFailure): boolean =>
  message ===
  joinReasons([{ paths: newProtectedPaths(protectedDiff), reason: HIDDEN_ENTRIES_REASON }]);

const reportFetchFailure = (
  params: { readonly cwd: DirectoryPath; readonly qaSha: QaSha },
  deps: QaGuardDeps,
  { failure, isHistorySuspect }: GitSnapshotFailure<QaFailure>,
): ResultAsync<never, QaFailure> =>
  ResultAsync.combine([
    readTreeEntries(deps, params.cwd, params.qaSha),
    readTreeEntries(deps, params.cwd, 'HEAD'),
  ])
    .andThen(([frozen, head]) =>
      verifyWorkingCopy(
        params,
        { frozen: { entries: frozen }, head: { entries: head } },
        deps,
        () => readCommittedPackageJson(deps, params.cwd, params.qaSha, frozen),
      ),
    )
    .mapErr((violation) => {
      if (violation.category !== 'guard_violation') {
        return failure;
      }
      return isHistorySuspect && !isOnlyHiddenEntries(violation)
        ? {
            ...violation,
            message: `${failure.message} / 手元の Git が答えた範囲では、次の違反も見えます（この違反の案内に「凍結し直してください」とあっても、人が確かめるまで凍結し直さないでください）: ${violation.message}`,
          }
        : violation;
    })
    .andThen(() => errAsync(failure));

export const verifyQaShaGuards = (
  params: { readonly cwd: DirectoryPath; readonly qaSha: QaSha },
  deps: QaGuardDeps,
): ResultAsync<QaShaGuardReport, QaFailure> =>
  verifyProjectAtGitRoot(deps, params.cwd)
    .andThen(() => verifyAncestor(deps, params.cwd, params.qaSha))
    .andThen(() =>
      readFetchedCommits(params, deps).orElse((failure) =>
        reportFetchFailure(params, deps, failure),
      ),
    )
    .andThen((commits) =>
      verifyWorkingCopy(params, commits, deps, () => okAsync(commits.frozen.packageJson)).andThen(
        (scattered) =>
          compareFetchedCommits(params.qaSha, commits).andThen(() =>
            verifyDiscoveryCompleted(scattered),
          ),
      ),
    )
    .map(() => ({ qaSha: params.qaSha, protectedDiff: [] }));

const flattenSuites = (
  suites: readonly unknown[],
  ancestors: readonly string[] | null = null,
): Result<readonly PlaywrightSpec[], string> =>
  Result.combine(
    suites.map((raw) =>
      validateZodSchema(PlaywrightSuiteSchema, raw)
        .mapErr((error) => error.message)
        .andThen((suite) => {
          const describeTitles =
            ancestors === null
              ? []
              : suite.title.length > 0
                ? [...ancestors, suite.title]
                : ancestors;
          return flattenSuites(suite.suites, describeTitles).map((nested) => [
            ...suite.specs.map((spec) => ({
              ...spec,
              describeTitles:
                spec.describeTitles.length > 0
                  ? [...describeTitles, ...spec.describeTitles]
                  : describeTitles,
            })),
            ...nested,
          ]);
        }),
    ),
  ).map((groups) => groups.flat());

const parseReportJson = (text: string): Result<unknown, string> => {
  const start = text.indexOf('{');
  return start < 0
    ? err('JSON が出力されませんでした')
    : parseJsonValue(text.slice(start)).mapErr(() => 'JSON として解釈できない出力です');
};

export const parsePlaywrightJsonReport = (
  text: string,
  phase: QaPhaseName,
): Result<QaPlaywrightReport, QaFailure> =>
  parseReportJson(text)
    .andThen((raw) =>
      validateZodSchema(PlaywrightJsonReportSchema, raw).mapErr((error) => error.message),
    )
    .andThen((report) =>
      flattenSuites(report.suites).map(
        (specs): QaPlaywrightReport => ({
          rootDir: report.config?.rootDir ?? null,
          specs,
          errors: report.errors.flatMap((error) =>
            error.message === undefined ? [] : [error.message],
          ),
        }),
      ),
    )
    .mapErr((message) =>
      newQaFailure({
        category: 'infra_error',
        code: 'playwright_report_invalid',
        phase,
        message: `Playwright JSON レポートを解釈できません: ${message}`,
      }),
    );

const collectTests = (
  report: QaPlaywrightReport | null,
): readonly { readonly spec: PlaywrightSpec; readonly test: PlaywrightTest }[] =>
  (report?.specs ?? []).flatMap((spec) => spec.tests.map((test) => ({ spec, test })));

const isSkippedTest = (test: PlaywrightTest): boolean =>
  test.status === 'skipped' || test.results.some((result) => result.status === 'skipped');

const isExecutedTest = (test: PlaywrightTest): boolean =>
  test.results.length > 0 && !isSkippedTest(test);

const hasForbiddenAnnotation = (test: PlaywrightTest): boolean =>
  [...test.annotations, ...test.results.flatMap((result) => result.annotations)].some(
    (annotation) => FORBIDDEN_ANNOTATIONS.has(annotation.type.toLowerCase()),
  );

const compareStrings = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

const splitAssumptionId = (
  id: QaAssumptionId,
): { readonly prefix: string | null; readonly number: number } => {
  const dashIndex = id.indexOf('-');
  if (dashIndex === -1) {
    return { prefix: null, number: Number(id.slice(1)) };
  }
  return { prefix: id.slice(0, dashIndex), number: Number(id.slice(dashIndex + 2)) };
};

export const compareAssumptionIds = (left: QaAssumptionId, right: QaAssumptionId): number => {
  const leftParts = splitAssumptionId(left);
  const rightParts = splitAssumptionId(right);
  if (leftParts.prefix === null && rightParts.prefix !== null) {
    return -1;
  }
  if (leftParts.prefix !== null && rightParts.prefix === null) {
    return 1;
  }
  if (
    leftParts.prefix !== null &&
    rightParts.prefix !== null &&
    leftParts.prefix !== rightParts.prefix
  ) {
    return compareStrings(leftParts.prefix, rightParts.prefix);
  }
  return leftParts.number - rightParts.number || compareStrings(left, right);
};

const uniqueAssumptions = (ids: readonly QaAssumptionId[]): readonly QaAssumptionId[] =>
  [...new Set(ids)].toSorted(compareAssumptionIds);

const normalizePendingInspectionText = (text: string): string =>
  text.normalize('NFKC').replace(ZERO_WIDTH_PATTERN, '');

const normalizeAllowedTrailingParen = (chunk: string): string =>
  chunk.endsWith('）') ? `${chunk.slice(0, -1)})` : chunk;

const extractValidPendingChunkId = (match: RegExpExecArray): QaAssumptionId | null => {
  const [, keyword, body] = match;
  if (keyword !== 'pending' || body === undefined) {
    return null;
  }
  return PENDING_CHUNK_BODY_PATTERN.exec(body)?.[1] ?? null;
};

const findBareIdAfterPending = (text: string): string | null => {
  const start = text.search(PENDING_PREFIX_PATTERN);
  return start === -1
    ? null
    : ([...text.slice(start).matchAll(PENDING_CHUNK_OR_BARE_ID_PATTERN)].find(
        ([, bareId]) => bareId !== undefined,
      )?.[1] ?? null);
};

const inspectPendingText = (
  text: string,
): { readonly pending: readonly QaAssumptionId[]; readonly hasInvalid: boolean } => {
  const candidates = [...text.matchAll(PENDING_IN_TITLE_CANDIDATE_PATTERN)];
  const pending = candidates.flatMap((match) => {
    const id = extractValidPendingChunkId(match);
    return id === null ? [] : [id];
  });
  const normalized = normalizePendingInspectionText(text);
  const normalizedCandidates = [...normalized.matchAll(PENDING_IN_TITLE_CANDIDATE_PATTERN)];
  const normalizedValidCount = normalizedCandidates.filter(
    (match) => extractValidPendingChunkId(match) !== null,
  ).length;
  const lookalikeCount = [...normalized.matchAll(PENDING_LOOKALIKE_PATTERN)].length;
  const hasInvalid =
    pending.length !== candidates.length ||
    normalizedValidCount !== normalizedCandidates.length ||
    normalizedCandidates.length !== candidates.length ||
    normalizedCandidates.some(
      ([match], index) => match !== normalizeAllowedTrailingParen(candidates[index]?.[0] ?? ''),
    ) ||
    lookalikeCount !== pending.length ||
    findBareIdAfterPending(normalized) !== null;
  return { pending, hasInvalid };
};

const splitQaTitleParts = (
  title: string,
): {
  readonly oracle: string;
  readonly expectation: string;
} | null => {
  const match = QA_TITLE_PATTERN.exec(title.trim());
  const [featureId, category, serial, oracle, expectation] = [
    match?.[1],
    match?.[2],
    match?.[3],
    match?.[4],
    match?.[5],
  ];
  if (
    featureId === undefined ||
    category === undefined ||
    serial === undefined ||
    oracle === undefined ||
    expectation === undefined
  ) {
    return null;
  }
  return {
    oracle,
    expectation,
  };
};

const hasPendingMarkerOrLookalike = (text: string): boolean => {
  const inspected = inspectPendingText(text);
  return inspected.pending.length > 0 || inspected.hasInvalid;
};

const hasPendingMarkerInSpecQuote = (oracle: string): boolean =>
  [oracle, normalizePendingInspectionText(oracle)].some((text) =>
    PENDING_MARKER_IN_QUOTE_PATTERN.test(text),
  );

const inspectTitlePending = (
  title: string,
): { readonly pending: readonly QaAssumptionId[]; readonly hasInvalid: boolean } => {
  const parts = splitQaTitleParts(title);
  if (parts === null) {
    return inspectPendingText(title);
  }
  const expectationResult = inspectPendingText(parts.expectation);
  const oracleHasPending = SPEC_ORACLE_PATTERN.test(parts.oracle)
    ? hasPendingMarkerInSpecQuote(parts.oracle)
    : hasPendingMarkerOrLookalike(parts.oracle);
  return {
    pending: expectationResult.pending,
    hasInvalid: expectationResult.hasInvalid || oracleHasPending,
  };
};

const derivePlaywrightTitleTags = (
  title: string,
  describeTitles: readonly string[],
): readonly string[] =>
  [...describeTitles, title]
    .join(' ')
    .match(PLAYWRIGHT_TITLE_TAG_PATTERN)
    ?.map((tag) => tag.slice(1)) ?? [];

const subtractTitleDerivedTags = (
  tags: readonly string[],
  derivedTags: readonly string[],
): readonly string[] => {
  if (derivedTags.length === 0) {
    return tags;
  }
  const remainingCounts = new Map<string, number>();
  derivedTags.forEach((tag) => {
    remainingCounts.set(tag, (remainingCounts.get(tag) ?? 0) + 1);
  });
  return tags.filter((tag) => {
    const count = remainingCounts.get(tag) ?? 0;
    if (count > 0) {
      remainingCounts.set(tag, count - 1);
      return false;
    }
    return true;
  });
};

const inspectPendingAssumptions = (params: {
  readonly title: string;
  readonly tags: readonly string[];
  readonly describeTitles?: readonly string[];
}): { readonly pending: readonly QaAssumptionId[]; readonly hasInvalid: boolean } => {
  const describeTitles = params.describeTitles ?? [];
  const explicitTags = subtractTitleDerivedTags(
    params.tags,
    derivePlaywrightTitleTags(params.title, describeTitles),
  );
  const inspected = [
    inspectTitlePending(params.title),
    ...describeTitles.map(inspectPendingText),
    ...explicitTags.map((tag) => inspectPendingText(tag.startsWith('@') ? tag : `@${tag}`)),
  ];
  return {
    pending: uniqueAssumptions(inspected.flatMap((entry) => entry.pending)),
    hasInvalid: inspected.some((entry) => entry.hasInvalid),
  };
};

export const extractPendingAssumptions = (
  title: string,
  tags: readonly string[],
  options?: { readonly describeTitles?: readonly string[] },
): readonly QaAssumptionId[] =>
  inspectPendingAssumptions({
    title,
    tags,
    ...(options?.describeTitles === undefined ? {} : { describeTitles: options.describeTitles }),
  }).pending;

const classifyOracle = (
  oracle: string,
): { readonly kind: QaOracleKind; readonly warning: QaTitleWarningReason | null } => {
  if (SPEC_ORACLE_PATTERN.test(oracle)) {
    return { kind: 'spec', warning: null };
  }
  if (QA_ASSUMPTION_ID_PATTERN.test(oracle)) {
    return { kind: 'assumption', warning: null };
  }
  const b2bId = B2B_ORACLE_PATTERN.exec(oracle)?.[1];
  if (b2bId !== undefined) {
    return QaB2bOracleIdSchema.safeParse(b2bId).success
      ? { kind: 'b2b', warning: null }
      : { kind: 'unknown', warning: 'unknown_b2b_oracle' };
  }
  return { kind: 'unknown', warning: 'invalid_oracle' };
};

export const parseQaTestTitle = (
  title: string,
  tags: readonly string[] = [],
  options?: { readonly describeTitles?: readonly string[] },
): Result<QaParsedTitle, QaTitleWarningReason> => {
  const match = QA_TITLE_PATTERN.exec(title.trim());
  const category = QaTestCategorySchema.safeParse(match?.[2]);
  const [featureId, serial, oracle, expectation] = [match?.[1], match?.[3], match?.[4], match?.[5]];
  if (
    !category.success ||
    featureId === undefined ||
    serial === undefined ||
    oracle === undefined ||
    expectation === undefined
  ) {
    return err('malformed_title');
  }
  const classified = classifyOracle(oracle);
  const inspectedPending = inspectPendingAssumptions({
    title,
    tags,
    ...(options?.describeTitles === undefined ? {} : { describeTitles: options.describeTitles }),
  });
  const oracleWarnings: readonly QaTitleWarningReason[] =
    classified.warning === null ? [] : [classified.warning];
  const pendingWarnings: readonly QaTitleWarningReason[] = inspectedPending.hasInvalid
    ? ['invalid_pending']
    : [];
  return ok({
    testId: `QA-${featureId}-${category.data}${serial}`,
    featureId,
    category: category.data,
    oracle,
    oracleKind: classified.kind,
    expectation,
    pending: inspectedPending.pending,
    warnings: [...oracleWarnings, ...pendingWarnings],
  });
};

const normalizeReportPath = (path: string, cwd: DirectoryPath): string => {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  const relativePath = relative(cwd, absolute);
  return (relativePath.startsWith('..') ? absolute : relativePath).split(sep).join('/');
};

const resolveSpecFile = (
  report: QaPlaywrightReport,
  spec: PlaywrightSpec,
  cwd: DirectoryPath,
): string =>
  normalizeReportPath(
    report.rootDir === null ? spec.file : resolve(report.rootDir, spec.file),
    cwd,
  );

const specIdentityKey = (spec: PlaywrightSpec, file: string): string =>
  spec.id ?? JSON.stringify([file, spec.line, spec.title]);

export const truncateUtf8 = (text: string, maxBytes: number): string => {
  const characters = [...text];
  const kept = characters.reduce<{
    readonly text: string;
    readonly bytes: number;
    readonly full: boolean;
  }>(
    (state, character) => {
      if (state.full) {
        return state;
      }
      const bytes = Buffer.byteLength(character, 'utf8');
      return state.bytes + bytes > maxBytes
        ? { ...state, full: true }
        : { text: state.text + character, bytes: state.bytes + bytes, full: false };
    },
    { text: '', bytes: 0, full: false },
  );
  return kept.text;
};

const readFailureMessage = (params: {
  readonly result: PlaywrightTestResult | undefined;
  readonly localPaths: QaLocalPaths;
}): string => {
  const { result, localPaths } = params;
  const raw =
    result?.errors.find((error) => error.message !== undefined)?.message ??
    result?.error?.message ??
    'テストが失敗しました';
  return truncateUtf8(
    redactLocalPaths(raw.replace(ANSI_PATTERN, '').trim(), localPaths),
    MAX_FAILURE_MESSAGE_BYTES,
  );
};

const readDisqualificationKind = (
  attachments: readonly PlaywrightAttachment[],
): QaFailureKind | null => {
  const attachment = attachments.find((candidate) => candidate.name === 'keel-disqualified');
  if (attachment === undefined) {
    return null;
  }
  const decoded =
    attachment.body === undefined ? null : Buffer.from(attachment.body, 'base64').toString('utf8');
  return (decoded === null ? err('missing') : parseJsonValue(decoded))
    .andThen((raw) => validateZodSchema(QaDisqualificationAttachmentSchema, raw))
    .match(
      (entries): QaFailureKind => {
        const kind = entries[0]?.kind;
        return kind === undefined ? 'disqualified' : `disqualified_${kind}`;
      },
      (): QaFailureKind => 'disqualified',
    );
};

const classifyFailure = (result: PlaywrightTestResult | undefined): QaFailureKind => {
  const disqualified = readDisqualificationKind(result?.attachments ?? []);
  if (disqualified !== null) {
    return disqualified;
  }
  if (result?.status === 'timedOut') {
    return 'timed_out';
  }
  return result?.status === 'interrupted' ? 'interrupted' : 'assertion_failed';
};

const newFingerprint = (testId: string, kind: QaFailureKind, message: string): string => {
  const firstLine = (message.split('\n')[0] ?? '').replace(/\d+/g, 'N');
  const digest = createHash('sha1').update(`${testId}\n${kind}\n${firstLine}`).digest('hex');
  return `sha1:${digest.slice(0, 12)}`;
};

const isFailedTest = (test: PlaywrightTest): boolean =>
  test.status === 'unexpected' ||
  test.status === 'flaky' ||
  (test.status === undefined &&
    test.results.some((result) => result.status === 'failed' || result.status === 'timedOut'));

const isPassedTest = (test: PlaywrightTest): boolean => isExecutedTest(test) && !isFailedTest(test);

const newTestFailure = (params: {
  readonly report: QaPlaywrightReport;
  readonly spec: PlaywrightSpec;
  readonly test: PlaywrightTest;
  readonly cwd: DirectoryPath;
  readonly localPaths: QaLocalPaths;
}): QaTestFailure => {
  const { report, spec, test, cwd, localPaths } = params;
  const parsed = parseQaTestTitle(spec.title, spec.tags, { describeTitles: spec.describeTitles });
  const testId = parsed.match(
    (title) => title.testId,
    () => spec.title,
  );
  const result = test.results.at(-1);
  const kind = classifyFailure(result);
  const message = readFailureMessage({ result, localPaths });
  const attachments = result?.attachments ?? [];
  const file = resolveSpecFile(report, spec, cwd);
  const trace = attachments.find((attachment) => attachment.name === 'trace')?.path;
  return {
    testId: testId.length > 0 ? testId : `${file}:${spec.line}`,
    oracle: parsed.match(
      (title) => title.oracle,
      () => null,
    ),
    file,
    line: spec.line,
    kind,
    fingerprint: newFingerprint(testId, kind, message),
    message,
    artifacts: {
      trace: trace === undefined ? null : normalizeReportPath(trace, cwd),
      screenshots: attachments.flatMap((attachment) =>
        attachment.path !== undefined && attachment.contentType?.startsWith('image/') === true
          ? [normalizeReportPath(attachment.path, cwd)]
          : [],
      ),
    },
    reproduce: `keel qa run --spec ${file}:${spec.line}`,
  };
};

const describeTitleContract = (
  spec: PlaywrightSpec,
): { readonly testId: string | null; readonly reasons: readonly QaTitleWarningReason[] } =>
  parseQaTestTitle(spec.title, spec.tags, { describeTitles: spec.describeTitles }).match(
    (title) => ({ testId: title.testId, reasons: title.warnings }),
    (reason) => ({ testId: null, reasons: [reason] }),
  );

const newTitleWarnings = (
  report: QaPlaywrightReport | null,
  cwd: DirectoryPath,
): readonly QaTitleWarning[] => {
  if (report === null) {
    return [];
  }
  const distinctSpecs = [
    ...new Map(
      report.specs.map((spec) => {
        const file = resolveSpecFile(report, spec, cwd);
        return [specIdentityKey(spec, file), { spec, file, ...describeTitleContract(spec) }];
      }),
    ).values(),
  ];
  const testIds = distinctSpecs.flatMap(({ testId }) => (testId === null ? [] : [testId]));
  const duplicated = new Set(testIds.filter((testId, index) => testIds.indexOf(testId) !== index));
  return distinctSpecs.flatMap(({ spec, file, testId, reasons }): readonly QaTitleWarning[] => {
    const duplicate: readonly QaTitleWarningReason[] =
      testId !== null && duplicated.has(testId) ? ['duplicate_test_id'] : [];
    return [...reasons, ...duplicate].map((reason) => ({
      file,
      line: spec.line,
      title: spec.title,
      reason,
    }));
  });
};

export const verifyPostRunGuard = (params: {
  readonly list: QaPlaywrightReport;
  readonly test: QaPlaywrightReport;
  readonly qaSha: QaSha | null;
  readonly cwd: DirectoryPath;
}): QaPostRunGuardResult => {
  const listed = collectTests(params.list);
  const ran = collectTests(params.test);
  const executed = ran.filter(({ test }) => isExecutedTest(test)).length;
  const skipped = ran.filter(({ test }) => isSkippedTest(test)).length;
  const allTests = [...listed, ...ran];
  const allExpectedPassed = allTests.every(({ test }) => test.expectedStatus === 'passed');
  const forbiddenAnnotations = allTests.some(({ test }) => hasForbiddenAnnotation(test));
  const executedEqualsListed = executed === listed.length;
  const titleWarnings = newTitleWarnings(params.list, params.cwd);
  const checks: readonly (readonly [QaPostRunViolation, boolean])[] = [
    ['executed_not_equal_listed', !executedEqualsListed],
    ['skipped_tests', skipped > 0],
    ['expected_status_not_passed', !allExpectedPassed],
    ['forbidden_annotations', forbiddenAnnotations],
    ['no_tests_listed', params.qaSha !== null && listed.length === 0],
    ['title_contract_violated', titleWarnings.length > 0],
  ];
  const violations = checks.flatMap(([violation, failed]) => (failed ? [violation] : []));
  const titleWarningDetail =
    titleWarnings.length > 0 ? `, titleWarnings=${titleWarnings.length}` : '';
  return {
    summary: {
      listed: listed.length,
      executed,
      skipped,
      executedEqualsListed,
      allExpectedPassed,
      violations,
    },
    failure:
      violations.length === 0
        ? null
        : newQaFailure({
            category: 'guard_violation',
            code: 'post_run_guard_failed',
            phase: 'GUARD',
            message: `実行後ガード (d) に違反しました: ${violations.join(', ')} (listed=${listed.length}, executed=${executed}, skipped=${skipped}${titleWarningDetail})`,
          }),
  };
};

const classifyCaseStatus = (tests: readonly PlaywrightTest[]): QaCaseStatus => {
  if (tests.some(isFailedTest)) {
    return 'failed';
  }
  if (tests.some(isSkippedTest)) {
    return 'skipped';
  }
  return tests.length > 0 && tests.every(isPassedTest) ? 'passed' : 'not_run';
};

const readCaseDuration = (tests: readonly PlaywrightTest[]): DurationMs | null => {
  const duration = tests.flatMap((test) => test.results).at(-1)?.duration;
  const parsed = DurationMsSchema.safeParse(
    duration === undefined ? undefined : Math.round(duration),
  );
  return parsed.success ? parsed.data : null;
};

const newTestCase = (params: {
  readonly spec: PlaywrightSpec;
  readonly file: string;
  readonly ranTests: readonly PlaywrightTest[];
}): QaTestCase => {
  const { spec, file, ranTests } = params;
  const parsed = parseQaTestTitle(spec.title, spec.tags, {
    describeTitles: spec.describeTitles,
  }).match(
    ({ testId, featureId, category, oracle, oracleKind, expectation }) => ({
      testId,
      featureId,
      category,
      oracle,
      oracleKind,
      expectation,
    }),
    () => ({
      testId: `${file}:${spec.line}`,
      featureId: null,
      category: null,
      oracle: null,
      oracleKind: null,
      expectation: null,
    }),
  );
  return QaTestCaseSchema.parse({
    ...parsed,
    title: spec.title,
    pending: extractPendingAssumptions(spec.title, spec.tags, {
      describeTitles: spec.describeTitles,
    }),
    file,
    line: spec.line,
    status: classifyCaseStatus(ranTests),
    durationMs: readCaseDuration(ranTests),
  });
};

const compareKeyedTestCases = (
  left: { readonly key: string; readonly testCase: QaTestCase },
  right: { readonly key: string; readonly testCase: QaTestCase },
): number =>
  compareStrings(left.testCase.file, right.testCase.file) ||
  left.testCase.line - right.testCase.line ||
  compareStrings(left.testCase.testId, right.testCase.testId) ||
  compareStrings(left.testCase.title, right.testCase.title) ||
  compareStrings(left.key, right.key);

const newTestCases = (params: {
  readonly list: QaPlaywrightReport | null;
  readonly test: QaPlaywrightReport | null;
  readonly cwd: DirectoryPath;
}): readonly QaTestCase[] => {
  const keySpecs = (report: QaPlaywrightReport | null) =>
    report === null
      ? []
      : report.specs.map((spec) => {
          const file = resolveSpecFile(report, spec, params.cwd);
          return { key: specIdentityKey(spec, file), spec, file };
        });
  const ran = keySpecs(params.test);
  const ranTestsByKey = new Map(ran.map(({ key, spec }) => [key, spec.tests]));
  const entries = new Map([...keySpecs(params.list), ...ran].map((entry) => [entry.key, entry]));
  return [...entries.values()]
    .map(({ key, spec, file }) => ({
      key,
      testCase: newTestCase({ spec, file, ranTests: ranTestsByKey.get(key) ?? [] }),
    }))
    .toSorted(compareKeyedTestCases)
    .map(({ testCase }) => testCase);
};

export const extractQaSuiteMetadata = (params: {
  readonly list: QaPlaywrightReport | null;
  readonly test: QaPlaywrightReport | null;
  readonly cwd: DirectoryPath;
  readonly localPaths: QaLocalPaths;
}): QaTestsReport => {
  const { cwd, localPaths } = params;
  const listed = collectTests(params.list);
  const testReport = params.test;
  const ran = collectTests(testReport);
  const failures =
    testReport === null
      ? []
      : ran
          .filter(({ test }) => isFailedTest(test))
          .map(({ spec, test }) =>
            newTestFailure({ report: testReport, spec, test, cwd, localPaths }),
          );
  const pending = uniqueAssumptions(
    [...listed, ...ran].flatMap(({ spec }) =>
      extractPendingAssumptions(spec.title, spec.tags, { describeTitles: spec.describeTitles }),
    ),
  );
  return {
    listed: listed.length,
    executed: ran.filter(({ test }) => isExecutedTest(test)).length,
    passed: ran.filter(({ test }) => isPassedTest(test)).length,
    failed: failures.length,
    skipped: ran.filter(({ test }) => isSkippedTest(test)).length,
    failedIds: [...new Set(failures.map((failure) => failure.testId))].toSorted(),
    pending,
    titleWarnings: newTitleWarnings(params.list ?? params.test, cwd),
    failures,
    cases: newTestCases(params),
  };
};
