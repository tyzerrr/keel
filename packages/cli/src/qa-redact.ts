import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type InternalError, newInternalError } from '@keel/runtime';
import { Result } from 'neverthrow';
import { type QaLocalPath, QaLocalPathSchema, type QaLocalPaths } from './qa-redact.type.ts';

const SEGMENT_CHARACTERS = String.raw`/\w.~@+%-`;

const EMBEDDED_PATH_PREFIXES = [
  String.raw`file:(?://[\w.-]*)?`,
  String.raw`(?:https?://[^\s/]+)?/@fs`,
  String.raw`(?<![${SEGMENT_CHARACTERS}])(?:\./)?\.\.(?:/\.\.)*`,
];

const PATH_BOUNDARIES = [
  `(?<![${SEGMENT_CHARACTERS}])`,
  String.raw`(?<=(?<![${SEGMENT_CHARACTERS}])(?:[_@+%-]+|~{2,}|\.{3,}|--?[A-Za-z]+))`,
  String.raw`(?<=\[[\d;]*m|\\[nrt])`,
  String.raw`(?<=[^:/]/|://)`,
];

const NOT_URL_AUTHORITY = String.raw`(?<!:(?=//)|://\[[\da-fA-F:.]*\])`;

const PATH_START = `(?:${EMBEDDED_PATH_PREFIXES.join('|')}|(?=/)${NOT_URL_AUTHORITY}(?:${PATH_BOUNDARIES.join('|')}))`;

const SEPARATOR = String.raw`/(?:\.?/|(?!\.\.?/)[^/\s]+/\.\./)*`;

const PATH_END = String.raw`(?![\w@+%~-]|\.\w)`;

const AFTER_PATH_CHARACTERS = String.raw`\s\x00-\x1f'"\x60)\]},;:<>|?&\\、。，．！？：；）］｝」』】〉》…`;

const PROJECT_CHILD_END = `/(?!/*(?:[${AFTER_PATH_CHARACTERS}]|$))`;

const PROJECT_SELF_END = `/*${PATH_END}`;

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  newInternalError,
);

const isDirectory = Result.fromThrowable(
  (path: string): boolean => statSync(path).isDirectory(),
  newInternalError,
);

const readHomeDirectory = Result.fromThrowable((): string => homedir(), newInternalError);

const listResolvablePaths = (path: string): readonly QaLocalPath[] => {
  const normalized = normalize(path).replace(/\/+$/, '');
  const paths = readRealPath(path).match(
    (realPath) => [normalized, realPath],
    () => [normalized],
  );
  return [...new Set(paths)].flatMap((candidate) => {
    const parsed = QaLocalPathSchema.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
};

const listProjectPaths = (path: string): readonly QaLocalPath[] =>
  isDirectory(path).match(
    (directory) => (directory ? listResolvablePaths(path) : []),
    () => [],
  );

export const readQaLocalPaths = (cwd: string): Result<QaLocalPaths, InternalError> =>
  readHomeDirectory().map((home) => ({
    projects: listProjectPaths(resolve(cwd)),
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
  const names = forms
    .map((form) =>
      form.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`).replace(/\/+/g, () => SEPARATOR),
    )
    .join('|');
  return params.text.replace(
    new RegExp(`${PATH_START}(?:${names})${params.end}`, 'g'),
    params.replacement,
  );
};

export const redactLocalPaths = (text: string, localPaths: QaLocalPaths): string => {
  const { projects, homes } = localPaths;
  return [
    { paths: projects, end: PROJECT_CHILD_END, replacement: '' },
    { paths: projects, end: PROJECT_SELF_END, replacement: '.' },
    { paths: homes, end: PATH_END, replacement: '~' },
  ].reduce((redacted, step) => replacePaths({ text: redacted, ...step }), text);
};
