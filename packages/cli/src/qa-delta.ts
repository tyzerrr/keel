import { validateZodSchema } from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  type QaChangedFile,
  QaChangedFileSchema,
  type QaCommitComparison,
  type QaDelta,
  type QaDeltaDeps,
  type QaDeltaIssue,
  type QaDeltaRequest,
} from './qa-delta.type.ts';
import { GIT_ISOLATION_ARGS } from './qa-guard.ts';
import { isQaSuitePath } from './qa-suite-path.ts';
import { type CheckResult, ExecParamsSchema } from './runner.type.ts';

const COMMAND_TIMEOUT_MS = 60_000;
const NOT_ANCESTOR_EXIT_CODE = 1;
const COMMAND_NOT_FOUND_EXIT_CODE = 127;
const GRAFTS_DISABLED = 'GIT_GRAFT_FILE=/dev/null';
const COMMIT_GRAPH_DISABLED: readonly string[] = ['-c', 'core.commitGraph=false'];
const COMMIT_SUFFIX = '^{commit}';
const RAW_DIFF_HEADER_PATTERN =
  /^:([0-7]{6}) ([0-7]{6}) (?:[0-9a-f]{40}|[0-9a-f]{64}) (?:[0-9a-f]{40}|[0-9a-f]{64}) [ADMT]$/;
const SUITE_FILE_MODES: ReadonlySet<string> = new Set(['000000', '100644', '100755']);

const newIssue = (code: QaDeltaIssue['code']): QaDeltaIssue => ({ code });

const isSuiteChange = ({ path, oldMode, newMode }: QaChangedFile): boolean =>
  isQaSuitePath(path) && SUITE_FILE_MODES.has(oldMode) && SUITE_FILE_MODES.has(newMode);

export const classifyQaDelta = (comparison: QaCommitComparison): QaDelta => {
  if (comparison.relation === 'same') {
    return { kind: 'none' };
  }
  if (comparison.relation === 'not_descendant') {
    return { kind: 'other', reason: 'not_descendant' };
  }
  const [first, ...rest] = comparison.changes
    .filter((change) => !isSuiteChange(change))
    .map(({ path }) => path);
  return first === undefined
    ? { kind: 'suite' }
    : { kind: 'other', reason: 'not_suite_file', paths: [first, ...rest] };
};

const runGit = (
  { cwd }: QaDeltaRequest,
  { exec }: QaDeltaDeps,
  args: readonly string[],
): ResultAsync<CheckResult, QaDeltaIssue> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'git',
    command: 'env',
    args: [GRAFTS_DISABLED, 'git', ...GIT_ISOLATION_ARGS, ...COMMIT_GRAPH_DISABLED, ...args],
    cwd,
    timeoutMs: COMMAND_TIMEOUT_MS,
  })
    .mapErr(() => newIssue('git_unavailable'))
    .asyncAndThen((params) => exec(params).mapErr(() => newIssue('git_unavailable')))
    .andThen((result) =>
      result.exitCode === COMMAND_NOT_FOUND_EXIT_CODE
        ? err(newIssue('git_unavailable'))
        : ok(result),
    );

const requireCommitIds = (
  request: QaDeltaRequest,
  deps: QaDeltaDeps,
): ResultAsync<void, QaDeltaIssue> =>
  runGit(request, deps, [
    'rev-parse',
    `${request.prHeadSha}${COMMIT_SUFFIX}`,
    `${request.testedSha}${COMMIT_SUFFIX}`,
  ]).andThen((result) =>
    result.ok && result.stdout === `${request.prHeadSha}\n${request.testedSha}`
      ? ok(undefined)
      : err<void, QaDeltaIssue>(newIssue('commits_not_comparable')),
  );

const isDescendant = (
  request: QaDeltaRequest,
  deps: QaDeltaDeps,
): ResultAsync<boolean, QaDeltaIssue> =>
  runGit(request, deps, [
    'merge-base',
    '--is-ancestor',
    request.prHeadSha,
    request.testedSha,
  ]).andThen(({ ok: isAncestor, exitCode }) =>
    isAncestor || exitCode === NOT_ANCESTOR_EXIT_CODE
      ? ok(isAncestor)
      : err(newIssue('commits_not_comparable')),
  );

const parseRawDiff = (output: string): Result<readonly QaChangedFile[], QaDeltaIssue> => {
  const fields = output.split('\0');
  const pairs = Array.from({ length: Math.ceil((fields.length - 1) / 2) }, (_, index) =>
    fields.slice(index * 2, index * 2 + 2),
  );
  return fields.length % 2 === 0 || fields.at(-1) !== ''
    ? err(newIssue('diff_malformed'))
    : Result.combine(
        pairs.map(([header = '', path]) => {
          const [, oldMode, newMode] = RAW_DIFF_HEADER_PATTERN.exec(header) ?? [];
          return validateZodSchema(QaChangedFileSchema, { path, oldMode, newMode }).mapErr(() =>
            newIssue('diff_malformed'),
          );
        }),
      );
};

const listChanges = (
  request: QaDeltaRequest,
  deps: QaDeltaDeps,
): ResultAsync<readonly QaChangedFile[], QaDeltaIssue> =>
  runGit(request, deps, [
    'diff-tree',
    '-r',
    '-z',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '--no-relative',
    '--ignore-submodules=none',
    request.prHeadSha,
    request.testedSha,
    '--',
  ]).andThen((result) =>
    result.ok ? parseRawDiff(result.stdout) : err(newIssue('diff_unavailable')),
  );

const compareCommits = (
  request: QaDeltaRequest,
  deps: QaDeltaDeps,
): ResultAsync<QaCommitComparison, QaDeltaIssue> => {
  if (request.prHeadSha === request.testedSha) {
    return okAsync({ relation: 'same' });
  }
  return requireCommitIds(request, deps)
    .andThen(() => isDescendant(request, deps))
    .andThen((descendant) =>
      descendant
        ? listChanges(request, deps).map(
            (changes): QaCommitComparison => ({ relation: 'ahead', changes }),
          )
        : okAsync<QaCommitComparison>({ relation: 'not_descendant' }),
    );
};

export const readQaDelta = (
  request: QaDeltaRequest,
  deps: QaDeltaDeps,
): ResultAsync<QaDelta, QaDeltaIssue> => compareCommits(request, deps).map(classifyQaDelta);
