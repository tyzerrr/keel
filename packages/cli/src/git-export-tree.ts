import { createHash } from 'node:crypto';
import {
  type BigIntStats,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import {
  type DirectoryMark,
  EnvironmentExitCodeSchema,
  type ExpectedLinks,
  type ExportedTree,
  ExportedTreeSchema,
  TreeEntriesSchema,
  type TreeEntry,
  type TreeExportDeps,
  type TreeExportError,
  type TreeExportParams,
  type TreeRemovalError,
  type TreeWorkspaceError,
  type UserId,
} from './exported-tree.type.ts';
import { newIsolatedExec } from './git-fetch-isolated.ts';
import type { GitCommitId } from './git-fetch-isolated.type.ts';
import {
  type CheckResult,
  type DirectoryPath,
  ExecParamsSchema,
  type ProcessOutput,
} from './runner.type.ts';
import { formatUntrustedNames, formatUntrustedText } from './untrusted-text.ts';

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

const ADMINISTRATOR_ID = 0;

const RUN_IN_CLAIMED_DIRECTORY =
  '[ "$(echo $(ls -di .))" = "$1 ." ] || exit 127; shift; exec /usr/bin/env "$@"';

const SHA256_ID_LENGTH = 64;

const LINK_MODE = '120000';

const RETAINED_NOTICE = '（書き出し先を片づけられませんでした。残っていることがあります）';

const EMPTY_TREE_SHA1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

const newExportError = <TKind extends (TreeExportError | TreeRemovalError)['kind']>(
  kind: TKind,
  message: string,
): { readonly kind: TKind; readonly message: string } => ({ kind, message });

const describeErrorCode = (cause: unknown): string =>
  cause instanceof Error && 'code' in cause ? String(cause.code) : '原因は不明';

const attempt = <T>(action: () => T): Result<T, TreeWorkspaceError> =>
  Result.fromThrowable(action, (cause) =>
    newExportError(
      'WorkspaceFailed',
      `コミットを書き出す場所を操作できません（${describeErrorCode(cause)}）`,
    ),
  )();

const rejectDestination = (reason: string): Result<never, TreeExportError> =>
  err(newExportError('DestinationRejected', `コミットの書き出し先に使えません: ${reason}`));

const rejectRemoval = (): Result<never, TreeRemovalError> =>
  err(
    newExportError(
      'RemovalRejected',
      '消そうとした場所が、コミットを書き出したときの場所と違うので、消しません',
    ),
  );

const describeCleanup = (
  error: TreeExportError,
  cleanup: Result<void, TreeRemovalError>,
): TreeExportError =>
  cleanup.match(
    () => error,
    () => newExportError(error.kind, `${error.message}${RETAINED_NOTICE}`),
  );

const readEntry = (path: string): Result<BigIntStats | undefined, TreeWorkspaceError> =>
  attempt(() => lstatSync(path, { bigint: true, throwIfNoEntry: false }));

const formatMark = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;

const listAncestors = (path: string): readonly string[] => {
  const parent = dirname(path);
  return parent === path ? [path] : [path, ...listAncestors(parent)];
};

const verifyAncestor = (
  path: string,
  level: number,
  currentUserId: UserId,
): Result<void, TreeExportError> =>
  attempt(() => ({
    stats: statSync(path, { bigint: true }),
    found: INHERITED_NAMES.find(
      (name) => lstatSync(join(path, name), { throwIfNoEntry: false }) !== undefined,
    ),
  })).andThen(({ stats, found }) => {
    if (![ADMINISTRATOR_ID, currentUserId].includes(Number(stats.uid))) {
      return rejectDestination(`${level} つ上の階層がほかの利用者の持ちものです`);
    }
    if ((stats.mode & WRITABLE_BY_OTHERS) !== 0n && (stats.mode & STICKY) === 0n) {
      return rejectDestination(`${level} つ上の階層に、ほかの利用者が書けます`);
    }
    return found === undefined
      ? ok(undefined)
      : rejectDestination(
          `${level} つ上の階層に ${found} があり、書き出した中身の動きが変わることがあります`,
        );
  });

const claimEntry = (
  path: string,
  stats: BigIntStats,
  currentUserId: UserId,
): Result<ExportedTree, TreeExportError> => {
  if (!stats.isDirectory()) {
    return rejectDestination('ディレクトリではありません（リンクも使えません）');
  }
  if (Number(stats.uid) !== currentUserId || (stats.mode & WRITABLE_BY_OTHERS) !== 0n) {
    return rejectDestination('ほかの利用者の持ちものか、ほかの利用者が書ける場所です');
  }
  return attempt(() => readdirSync(path))
    .andThen((names) =>
      names.length === 0 ? ok(undefined) : rejectDestination('空ではありません'),
    )
    .andThen(() => attempt(() => chmodSync(path, PRIVATE_MODE)))
    .andThen(() =>
      validateZodSchema(ExportedTreeSchema, { directory: path, mark: formatMark(stats) }).mapErr(
        (error) => newExportError('WorkspaceFailed', error.message),
      ),
    );
};

const createDirectory = (path: string): Result<BigIntStats, TreeWorkspaceError> =>
  attempt(() => {
    mkdirSync(path, { mode: PRIVATE_MODE });
    return lstatSync(path, { bigint: true });
  });

const removeCreatedDirectory = (
  path: string,
  created: BigIntStats,
): Result<void, TreeRemovalError> =>
  readEntry(path).andThen((current) =>
    current?.isDirectory() === true && formatMark(current) === formatMark(created)
      ? attempt(() => rmdirSync(path))
      : rejectRemoval(),
  );

const claimDirectory = (
  path: string,
  currentUserId: UserId,
): Result<ExportedTree, TreeExportError> =>
  readEntry(path).andThen((existing) =>
    existing === undefined
      ? createDirectory(path).andThen((created) =>
          claimEntry(path, created, currentUserId).mapErr((error) =>
            describeCleanup(error, removeCreatedDirectory(path, created)),
          ),
        )
      : claimEntry(path, existing, currentUserId),
  );

const openDestination = (
  directory: DirectoryPath,
  currentUserId: UserId,
): Result<ExportedTree, TreeExportError> => {
  if (!isAbsolute(directory)) {
    return rejectDestination('絶対パスで指定してください');
  }
  const requested = resolve(directory);
  return attempt(() => realpathSync(dirname(requested))).andThen((parent) =>
    Result.combine(
      listAncestors(parent).map((ancestor, index) =>
        verifyAncestor(ancestor, index + 1, currentUserId),
      ),
    ).andThen(() => claimDirectory(join(parent, basename(requested)), currentUserId)),
  );
};

const isStillSame = ({ directory, mark }: ExportedTree): Result<boolean, TreeWorkspaceError> =>
  readEntry(directory).map((stats) => stats !== undefined && formatMark(stats) === mark);

export const removeExportedTree = (tree: ExportedTree): Result<void, TreeRemovalError> =>
  isStillSame(tree).andThen((same) =>
    same
      ? attempt(() => {
          rmSync(tree.directory, { recursive: true });
        })
      : rejectRemoval(),
  );

const verifyUnswapped = (tree: ExportedTree): Result<void, TreeExportError> =>
  isStillSame(tree).andThen((same) =>
    same
      ? ok(undefined)
      : err(
          newExportError(
            'WorkspaceFailed',
            '書き出している間に、書き出し先が別のものに替わりました',
          ),
        ),
  );

const verifyGitResult = (
  params: TreeExportParams,
  tree: ExportedTree,
  step: string,
  result: CheckResult,
): Result<ProcessOutput, TreeExportError> =>
  result.ok
    ? ok(result.stdout)
    : err(
        newExportError(
          EnvironmentExitCodeSchema.safeParse(result.exitCode).success
            ? 'GitUnavailable'
            : 'TreeRejected',
          `git ${step} が失敗しました (exit ${result.exitCode}): ${formatUntrustedText(
            result.stderr
              .replaceAll(tree.directory, '<書き出し先>')
              .replaceAll(params.repository.root, '<一時の場所>'),
          )}`,
        ),
      );

const readInode = (mark: DirectoryMark): string => mark.split(':')[1] ?? '';

const runGitStep = (
  params: TreeExportParams,
  deps: TreeExportDeps,
  tree: ExportedTree,
  step: {
    readonly name: string;
    readonly indexFile: string;
    readonly options: readonly string[];
    readonly args: readonly string[];
  },
): ResultAsync<ProcessOutput, TreeExportError> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'git',
    command: '/bin/sh',
    args: [
      '-c',
      RUN_IN_CLAIMED_DIRECTORY,
      'sh',
      readInode(tree.mark),
      `GIT_INDEX_FILE=${step.indexFile}`,
      'git',
      `--git-dir=${params.repository.gitDir}`,
      ...step.options,
      step.name,
      ...step.args,
    ],
    cwd: tree.directory,
  })
    .mapErr(newInternalError)
    .asyncAndThen(newIsolatedExec(deps.exec, params.repository))
    .mapErr(({ cause }) =>
      newExportError(
        'GitUnavailable',
        `git を実行できません: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    )
    .andThen((result) =>
      verifyUnswapped(tree).andThen(() => verifyGitResult(params, tree, step.name, result)),
    );

const foldName = (path: string): string =>
  path.normalize('NFD').toLowerCase().toUpperCase().toLowerCase();

const parseTreeListing = (listing: string): Result<readonly TreeEntry[], TreeExportError> =>
  validateZodSchema(
    TreeEntriesSchema,
    listing
      .split('\0')
      .filter((entry) => entry !== '')
      .map((entry) => {
        const headerLength = entry.indexOf('\t');
        const [mode, , objectId] = entry.slice(0, headerLength).split(' ');
        return { mode, objectId, path: entry.slice(headerLength + 1) };
      }),
  ).mapErr(() => newExportError('TreeRejected', 'git ls-tree の出力を読み取れません'));

const collectLinks = ({ directory }: ExportedTree, entries: readonly TreeEntry[]): ExpectedLinks =>
  new Map(
    entries
      .filter(({ mode }) => mode === LINK_MODE)
      .map(({ path, objectId }) => [join(directory, path), objectId]),
  );

const verifyDistinctNames = (treeEntries: readonly TreeEntry[]): Result<void, TreeExportError> => {
  const entries = treeEntries
    .map(({ path }) => ({ path, folded: foldName(path) }))
    .toSorted((left, right) => (left.folded < right.folded ? -1 : 1));
  const collided = entries.filter(
    ({ folded }, index) =>
      folded === entries[index - 1]?.folded || folded === entries[index + 1]?.folded,
  );
  return collided.length === 0
    ? ok(undefined)
    : err(
        newExportError(
          'TreeRejected',
          `コミットの中に、大文字と小文字などの綴りだけが違う名前があり、機械によっては 1 つに混ざります: ${formatUntrustedNames(collided.map(({ path }) => path))}`,
        ),
      );
};

const isSha256 = (commit: GitCommitId): boolean => commit.length === SHA256_ID_LENGTH;

const newIgnoreTreeAttributesOption = (commit: GitCommitId): string =>
  `--attr-source=${isSha256(commit) ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1}`;

const writeTree = (
  params: TreeExportParams,
  deps: TreeExportDeps,
  tree: ExportedTree,
): ResultAsync<ExpectedLinks, TreeExportError> =>
  attempt(() => join(mkdtempSync(join(params.repository.root, 'index-')), 'index')).asyncAndThen(
    (indexFile) =>
      runGitStep(params, deps, tree, {
        name: 'read-tree',
        indexFile,
        options: [],
        args: [`${params.commit}^{commit}`],
      })
        .andThen(() =>
          runGitStep(params, deps, tree, {
            name: 'ls-tree',
            indexFile,
            options: [],
            args: ['-r', '-t', '-z', params.commit],
          }),
        )
        .andThen(parseTreeListing)
        .andThrough(verifyDistinctNames)
        .andThrough(() =>
          runGitStep(params, deps, tree, {
            name: 'checkout-index',
            indexFile,
            options: [newIgnoreTreeAttributesOption(params.commit), '--work-tree=.'],
            args: ['--all'],
          }),
        )
        .map((entries) => collectLinks(tree, entries)),
  );

const isInside = (directory: string, link: string): boolean =>
  attempt(() => realpathSync(link)).match(
    (target) => target === directory || target.startsWith(`${directory}${sep}`),
    () => false,
  );

const hasSameContent = (
  link: string,
  commit: GitCommitId,
  objectId: TreeEntry['objectId'] | undefined,
): boolean =>
  attempt(() => readlinkSync(link, { encoding: 'buffer' })).match(
    (target) =>
      createHash(isSha256(commit) ? 'sha256' : 'sha1')
        .update(`blob ${target.byteLength}\0`)
        .update(target)
        .digest('hex') === objectId,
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

const verifyLinks = (
  { directory }: ExportedTree,
  commit: GitCommitId,
  expectedLinks: ExpectedLinks,
): Result<void, TreeExportError> =>
  attempt(() => listLinks(directory)).andThen((links) => {
    const rejected = links
      .filter(
        (link) =>
          !(hasSameContent(link, commit, expectedLinks.get(link)) && isInside(directory, link)),
      )
      .map((link) => relative(directory, link));
    return rejected.length === 0
      ? ok(undefined)
      : err(
          newExportError(
            'LinkRejected',
            `コミットの中に、内容をそのまま書き出せないか、行き先が書き出し先の外になるか、行き先が無いリンクがあります: ${formatUntrustedNames(rejected)}`,
          ),
        );
  });

export const exportCommitTree = (
  params: TreeExportParams,
  deps: TreeExportDeps,
): ResultAsync<ExportedTree, TreeExportError> =>
  openDestination(params.directory, deps.currentUserId).asyncAndThen((tree) =>
    writeTree(params, deps, tree)
      .andThen((expectedLinks) => verifyLinks(tree, params.commit, expectedLinks))
      .map(() => tree)
      .mapErr((error) => describeCleanup(error, removeExportedTree(tree))),
  );
