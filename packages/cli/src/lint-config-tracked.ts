import { type InternalError, newInternalError } from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import type { PathListing } from './lint-config.type.ts';
import { parseExecParams } from './runner.ts';
import type { DirectoryPath, ExecRunner } from './runner.type.ts';

const STAGE_ARGS: readonly string[] = ['ls-files', '-z', '--stage'];
const IGNORED_ARGS: readonly string[] = [
  '-c',
  'core.ignoreCase=false',
  'ls-files',
  '-z',
  '--stage',
  '--cached',
  '--ignored',
  '--exclude-per-directory=.gitignore',
];
const INDEX_ENTRY = /^(\d+) [\da-f]+ \d\t(.+)$/su;
const SYMBOLIC_LINK_MODE = '120000';
const LINK_GUIDANCE =
  'Git にシンボリックリンクとして入っています。実体のファイル（ディレクトリ）に置き換えて、git add で入れ直してください（ディスクの状態ではなく、Git に入っている種類で決めます）';
const IGNORED_GUIDANCE =
  '.gitignore に当たるファイルが Git に入っています。Git から外す（git rm --cached <パス>）か、.gitignore の行を直してください';

const newProblems = (paths: readonly string[], guidance: string): readonly string[] =>
  [...new Set(paths)].toSorted().map((path) => `${path}: ${guidance}`);

const parseIndexEntry = (
  entry: string,
): Result<{ readonly mode: string; readonly path: string }, string> => {
  const [, mode, path] = INDEX_ENTRY.exec(entry) ?? [];
  return mode === undefined || path === undefined ? err(JSON.stringify(entry)) : ok({ mode, path });
};

const listIndex = (params: {
  readonly cwd: DirectoryPath;
  readonly exec: ExecRunner;
  readonly args: readonly string[];
  readonly subject: string;
}): ResultAsync<
  Result<readonly { readonly mode: string; readonly path: string }[], string>,
  InternalError
> =>
  parseExecParams({ name: 'config', command: 'git', args: params.args, cwd: params.cwd })
    .mapErr(newInternalError)
    .asyncAndThen(params.exec)
    .map(({ ok: succeeded, exitCode, stdout, stderr }) =>
      succeeded
        ? Result.combine(
            stdout
              .split('\0')
              .filter((entry) => entry !== '')
              .map(parseIndexEntry),
          ).mapErr(
            (entry) =>
              `git ${params.args.join(' ')} の出力を読めないため、${params.subject}を確かめられません: ${entry}`,
          )
        : err(
            `git ${params.args.join(' ')} が失敗したため、${params.subject}を確かめられません（終了コード ${exitCode}）: ${stderr}`,
          ),
    );

const findLinks = (params: {
  readonly cwd: DirectoryPath;
  readonly exec: ExecRunner;
}): ResultAsync<Result<readonly string[], string>, InternalError> =>
  listIndex({ ...params, args: STAGE_ARGS, subject: 'シンボリックリンク' }).map((listed) =>
    listed.map((entries) =>
      newProblems(
        entries.filter(({ mode }) => mode === SYMBOLIC_LINK_MODE).map(({ path }) => path),
        LINK_GUIDANCE,
      ),
    ),
  );

const findIgnoredFiles = (params: {
  readonly cwd: DirectoryPath;
  readonly exec: ExecRunner;
}): ResultAsync<Result<readonly string[], string>, InternalError> =>
  listIndex({
    ...params,
    args: IGNORED_ARGS,
    subject: '.gitignore に当たるファイル',
  }).map((listed) =>
    listed.map((entries) =>
      newProblems(
        entries.map(({ path }) => path),
        IGNORED_GUIDANCE,
      ),
    ),
  );

export const findTrackedFileProblems = (params: {
  readonly cwd: DirectoryPath;
  readonly source: PathListing['source'];
  readonly exec: ExecRunner;
}): ResultAsync<readonly Result<readonly string[], string>[], InternalError> =>
  params.source === 'git'
    ? findLinks(params).andThen((links) =>
        findIgnoredFiles(params).map((ignored) => [links, ignored]),
      )
    : okAsync([]);
