import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type InternalError, newInternalError } from '@keel/runtime';
import { Result } from 'neverthrow';
import { type QaLocalPath, QaLocalPathSchema, type QaLocalPaths } from './qa-redact.type.ts';

const NOT_INSIDE_ANOTHER_PATH = String.raw`(?<!/[\w.~@+%-]*)`;

const PROJECT_END = '/';

const HOME_END = String.raw`(?![\w@+%~-]|\.\w)`;

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  newInternalError,
);

const readHomeDirectory = Result.fromThrowable((): string => homedir(), newInternalError);

const listResolvablePaths = (path: string): readonly QaLocalPath[] => {
  const paths = readRealPath(path).match(
    (realPath) => [path, realPath],
    () => [path],
  );
  return [...new Set(paths)].flatMap((candidate) => {
    const parsed = QaLocalPathSchema.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
};

export const readQaLocalPaths = (cwd: string): Result<QaLocalPaths, InternalError> =>
  readHomeDirectory().map((home) => ({
    projects: listResolvablePaths(resolve(cwd)),
    homes: listResolvablePaths(home),
  }));

const listPathForms = (paths: readonly QaLocalPath[]): readonly string[] =>
  paths
    .map((path) => path.replace(/\/+$/, ''))
    .flatMap((path) => [path, pathToFileURL(path).pathname])
    .toSorted((left, right) => right.length - left.length);

const replacePaths = (params: {
  readonly text: string;
  readonly paths: readonly QaLocalPath[];
  readonly end: string;
  readonly replacement: string;
}): string => {
  const forms = listPathForms(params.paths);
  if (forms.length === 0) {
    return params.text;
  }
  const names = forms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)).join('|');
  const target = `(?:file://)?(?:${names})${params.end}`;
  return params.text.replace(
    new RegExp(`(?=${target})${NOT_INSIDE_ANOTHER_PATH}${target}`, 'g'),
    params.replacement,
  );
};

export const redactLocalPaths = (text: string, localPaths: QaLocalPaths): string =>
  replacePaths({
    text: replacePaths({
      text,
      paths: localPaths.projects,
      end: PROJECT_END,
      replacement: '',
    }),
    paths: localPaths.homes,
    end: HOME_END,
    replacement: '~',
  });
