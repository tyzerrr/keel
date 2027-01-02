import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { Result } from 'neverthrow';
import type { ProjectPath } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const WORKSPACE_FILE = 'pnpm-workspace.yaml';
const FORBIDDEN_FILES = [
  {
    pattern: /^(?:.+\/)?package\.(?:json5|ya?ml)$/isu,
    guidance:
      'パッケージの設定は package.json だけに書いてください。必要な内容を package.json へ移して、このファイルを削除してください',
  },
  {
    pattern: /^(?:.+\/)?\.?pnpmfile(?:\.[^/]+)?$/isu,
    guidance: 'pnpm のフックは使えません。このファイルを削除してください',
  },
  {
    pattern: /^(?:.+\/)?pnpm-workspace\.ya?ml$/isu,
    guidance: `pnpm のワークスペースの設定は、ルートの ${WORKSPACE_FILE} の 1 つだけにしてください。このファイルを削除してください`,
  },
];

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readStats = Result.fromThrowable(
  (path: string) => lstatSync(path, { throwIfNoEntry: false }),
  describeCause,
);

export const findForbiddenSourceFiles = (files: readonly ProjectPath[]): readonly string[] => {
  const paths = [...new Set<string>(files)].filter((path) => path !== WORKSPACE_FILE).toSorted();
  return FORBIDDEN_FILES.flatMap(({ pattern, guidance }) =>
    paths.filter((path) => pattern.test(path)).map((path) => `${path}: ${guidance}`),
  );
};

export const findWorkspaceFileProblems = (cwd: DirectoryPath): readonly string[] =>
  readStats(join(cwd, WORKSPACE_FILE)).match(
    (stats) =>
      stats === undefined || stats.isFile()
        ? []
        : [
            `${WORKSPACE_FILE}: 通常のファイルではありません。削除して、通常のファイルで作ってください`,
          ],
    (message) => [`${WORKSPACE_FILE}: 読み込めません: ${message}`],
  );
