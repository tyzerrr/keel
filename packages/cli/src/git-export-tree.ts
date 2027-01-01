import {
  type BigIntStats,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import {
  type CommandDeps,
  EnvironmentExitCodeSchema,
  type ExportedTree,
  ExportedTreeSchema,
  type TreeExportError,
  type TreeExportParams,
} from './exported-tree.type.ts';
import { newIsolatedExec } from './git-fetch-isolated.ts';
import type { GitCommitId } from './git-fetch-isolated.type.ts';
import { type CheckResult, type DirectoryPath, ExecParamsSchema } from './runner.type.ts';

const PRIVATE_MODE = 0o700;

const WRITABLE_BY_OTHERS = 0o022n;

const STICKY = 0o1000n;

const INHERITED_NAMES: readonly string[] = [
  '.git',
  '.npmrc',
  'jsconfig.json',
  'node_modules',
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
];

const SHA256_ID_LENGTH = 64;

const EMPTY_TREE_SHA1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

const newExportError = (kind: TreeExportError['kind'], message: string): TreeExportError => ({
  kind,
  message,
});

const describeErrorCode = (cause: unknown): string =>
  cause instanceof Error && 'code' in cause ? String(cause.code) : '原因は不明';

const attempt = <T>(action: () => T): Result<T, TreeExportError> =>
  Result.fromThrowable(action, (cause) =>
    newExportError(
      'WorkspaceFailed',
      `コミットを書き出す場所を操作できません（${describeErrorCode(cause)}）`,
    ),
  )();

const rejectDestination = (reason: string): Result<never, TreeExportError> =>
  err(newExportError('DestinationRejected', `コミットの書き出し先に使えません: ${reason}`));

const readEntry = (path: string): Result<BigIntStats | undefined, TreeExportError> =>
  attempt(() => lstatSync(path, { bigint: true, throwIfNoEntry: false }));

const formatMark = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;

const listAncestors = (path: string): readonly string[] => {
  const parent = dirname(path);
  return parent === path ? [path] : [path, ...listAncestors(parent)];
};

const verifyAncestor = (path: string, level: number): Result<void, TreeExportError> =>
  attempt(() => ({
    mode: statSync(path, { bigint: true }).mode,
    found: INHERITED_NAMES.find(
      (name) => lstatSync(join(path, name), { throwIfNoEntry: false }) !== undefined,
    ),
  })).andThen(({ mode, found }) => {
    if ((mode & WRITABLE_BY_OTHERS) !== 0n && (mode & STICKY) === 0n) {
      return rejectDestination(`${level} つ上の階層に、ほかの利用者が書けます`);
    }
    return found === undefined
      ? ok(undefined)
      : rejectDestination(
          `${level} つ上の階層に ${found} があり、書き出した中身の動きが変わることがあります`,
        );
  });

const claimDirectory = (path: string): Result<ExportedTree, TreeExportError> =>
  readEntry(path)
    .andThen((existing) =>
      existing === undefined
        ? attempt(() => mkdirSync(path, { mode: PRIVATE_MODE })).andThen(() => readEntry(path))
        : ok(existing),
    )
    .andThen((stats) => {
      if (stats?.isDirectory() !== true) {
        return rejectDestination('ディレクトリではありません（リンクも使えません）');
      }
      if (Number(stats.uid) !== process.getuid?.() || (stats.mode & WRITABLE_BY_OTHERS) !== 0n) {
        return rejectDestination('ほかの利用者の持ちものか、ほかの利用者が書ける場所です');
      }
      return attempt(() => readdirSync(path))
        .andThen((names) =>
          names.length === 0 ? ok(stats) : rejectDestination('空ではありません'),
        )
        .andThrough(() => attempt(() => chmodSync(path, PRIVATE_MODE)));
    })
    .andThen((stats) =>
      validateZodSchema(ExportedTreeSchema, { directory: path, mark: formatMark(stats) }).mapErr(
        (error) => newExportError('WorkspaceFailed', error.message),
      ),
    );

const openDestination = (directory: DirectoryPath): Result<ExportedTree, TreeExportError> => {
  if (!isAbsolute(directory)) {
    return rejectDestination('絶対パスで指定してください');
  }
  const requested = resolve(directory);
  return attempt(() => realpathSync(dirname(requested))).andThen((parent) =>
    Result.combine(
      listAncestors(parent).map((ancestor, index) => verifyAncestor(ancestor, index + 1)),
    ).andThen(() => claimDirectory(join(parent, basename(requested)))),
  );
};

export const removeExportedTree = (tree: ExportedTree): Result<void, TreeExportError> =>
  readEntry(tree.directory).andThen((stats) =>
    stats !== undefined && formatMark(stats) === tree.mark
      ? attempt(() => {
          rmSync(tree.directory, { recursive: true });
        })
      : err(
          newExportError(
            'RemovalRejected',
            '消そうとした場所が、コミットを書き出したときの場所と違うので、消しません',
          ),
        ),
  );

const verifyGitResult = (
  params: TreeExportParams,
  tree: ExportedTree,
  step: string,
  result: CheckResult,
): Result<void, TreeExportError> =>
  result.ok
    ? ok(undefined)
    : err(
        newExportError(
          EnvironmentExitCodeSchema.safeParse(result.exitCode).success
            ? 'GitUnavailable'
            : 'TreeRejected',
          `git ${step} が失敗しました (exit ${result.exitCode}): ${result.stderr
            .replaceAll(tree.directory, '<書き出し先>')
            .replaceAll(params.repository.root, '<一時の場所>')}`,
        ),
      );

const runGitStep = (
  params: TreeExportParams,
  deps: CommandDeps,
  tree: ExportedTree,
  step: {
    readonly name: string;
    readonly indexFile: string;
    readonly options: readonly string[];
    readonly args: readonly string[];
  },
): ResultAsync<void, TreeExportError> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'git',
    command: '/usr/bin/env',
    args: [`GIT_INDEX_FILE=${step.indexFile}`, 'git', ...step.options, step.name, ...step.args],
    cwd: params.repository.gitDir,
  })
    .mapErr(newInternalError)
    .asyncAndThen(newIsolatedExec(deps.exec, params.repository))
    .mapErr(({ cause }) =>
      newExportError(
        'GitUnavailable',
        `git を実行できません: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    )
    .andThen((result) => verifyGitResult(params, tree, step.name, result));

const newIgnoreTreeAttributesOption = (commit: GitCommitId): string =>
  `--attr-source=${commit.length === SHA256_ID_LENGTH ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1}`;

const writeTree = (
  params: TreeExportParams,
  deps: CommandDeps,
  tree: ExportedTree,
): ResultAsync<void, TreeExportError> =>
  attempt(() => join(mkdtempSync(join(params.repository.root, 'index-')), 'index')).asyncAndThen(
    (indexFile) =>
      runGitStep(params, deps, tree, {
        name: 'read-tree',
        indexFile,
        options: [],
        args: [`${params.commit}^{commit}`],
      }).andThen(() =>
        runGitStep(params, deps, tree, {
          name: 'checkout-index',
          indexFile,
          options: [newIgnoreTreeAttributesOption(params.commit), `--work-tree=${tree.directory}`],
          args: ['--all'],
        }),
      ),
  );

const isInside = (directory: string, link: string): boolean =>
  attempt(() => realpathSync(link)).match(
    (target) => target === directory || target.startsWith(`${directory}${sep}`),
    () => false,
  );

const listLinks = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      return [path];
    }
    return entry.isDirectory() ? listLinks(path) : [];
  });

const verifyLinks = ({ directory }: ExportedTree): Result<void, TreeExportError> =>
  attempt(() => listLinks(directory)).andThen((links) => {
    const rejected = links
      .filter((link) => !isInside(directory, link))
      .map((link) => relative(directory, link));
    return rejected.length === 0
      ? ok(undefined)
      : err(
          newExportError(
            'LinkRejected',
            `コミットの中に、行き先が書き出し先の外になるか、行き先が無いリンクがあります: ${rejected.join(', ')}`,
          ),
        );
  });

export const exportCommitTree = (
  params: TreeExportParams,
  deps: CommandDeps,
): ResultAsync<ExportedTree, TreeExportError> =>
  openDestination(params.directory).asyncAndThen((tree) =>
    writeTree(params, deps, tree)
      .andThen(() => verifyLinks(tree))
      .map(() => tree)
      .orTee(() => removeExportedTree(tree)),
  );
