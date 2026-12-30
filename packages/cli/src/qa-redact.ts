import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type InternalError, newInternalError } from '@keel/runtime';
import { ok, Result } from 'neverthrow';
import {
  type QaLocalPath,
  type QaLocalPathForm,
  QaLocalPathSchema,
  type QaLocalPaths,
  type QaRedactedText,
  type QaRedaction,
} from './qa-redact.type.ts';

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

const omitUnreadableProjectDirectory = (): readonly QaLocalPath[] => [];

const listProjectPaths = (path: string): readonly QaLocalPath[] =>
  isDirectory(path).match(
    (directory) => (directory ? listResolvablePaths(path) : []),
    omitUnreadableProjectDirectory,
  );

export const readQaLocalPaths = (
  cwd: string,
  options?: { readonly homeDir?: string },
): Result<QaLocalPaths, InternalError> =>
  (options?.homeDir === undefined ? readHomeDirectory() : ok(options.homeDir)).map((home) => ({
    projects: listProjectPaths(resolve(cwd)),
    homes: home.length === 0 ? [] : listResolvablePaths(home),
  }));

const newLocalPathForm = (name: string): QaLocalPathForm => `/${name}`;

const listLocalPathForms = (path: QaLocalPath): readonly QaLocalPathForm[] => {
  const name = path.slice(1).replace(/\/+$/, '');
  const names = new Set([name, name.normalize('NFC'), name.normalize('NFD')]);
  return [...names]
    .map(newLocalPathForm)
    .flatMap((form) => [form, newLocalPathForm(pathToFileURL(form).pathname.slice(1))]);
};

const listRedactions = ({ projects, homes }: QaLocalPaths): readonly QaRedaction[] => {
  const projectForms = new Set(projects.flatMap(listLocalPathForms));
  const homeForms = new Set(homes.flatMap(listLocalPathForms));
  return [
    ...[...projectForms].map((form): QaRedaction => ({ form, mark: '.' })),
    ...[...homeForms]
      .filter((form) => !projectForms.has(form))
      .map((form): QaRedaction => ({ form, mark: '~' })),
  ].toSorted((left, right) => right.form.length - left.form.length);
};

const prependChunk = (chunk: string, rest: QaRedactedText): QaRedactedText => [
  chunk,
  rest,
  rest === null ? 1 : rest[2] + 1,
];

const startsWithForm = (text: QaRedactedText, form: string): boolean => {
  if (text === null) {
    return false;
  }
  const [chunk, rest] = text;
  return (
    chunk.startsWith(form) ||
    (form.startsWith(chunk) && startsWithForm(rest, form.slice(chunk.length)))
  );
};

const dropCharacters = (text: QaRedactedText, count: number): QaRedactedText => {
  if (text === null) {
    return null;
  }
  const [chunk, rest] = text;
  return chunk.length > count
    ? prependChunk(chunk.slice(count), rest)
    : dropCharacters(rest, count - chunk.length);
};

const redactHead = (text: QaRedactedText, redactions: readonly QaRedaction[]): QaRedactedText => {
  const found = redactions.find(({ form }) => startsWithForm(text, form));
  return found === undefined
    ? text
    : prependChunk(found.mark, dropCharacters(text, found.form.length));
};

const joinChunks = (text: QaRedactedText): string =>
  Array.from({ length: text === null ? 0 : text[2] }).reduce<
    readonly [joined: string, rest: QaRedactedText]
  >(
    ([joined, rest]) => (rest === null ? [joined, rest] : [joined + rest[0], rest[1]]),
    ['', text],
  )[0];

const redactFromEnd = (text: string, redactions: readonly QaRedaction[]): string =>
  joinChunks(
    text
      .split(/(?=\/)/)
      .reduceRight<QaRedactedText>(
        (rest, chunk) => redactHead(prependChunk(chunk, rest), redactions),
        null,
      ),
  );

export const redactLocalPaths = (text: string, localPaths: QaLocalPaths): string => {
  const redactions = listRedactions(localPaths);
  const replaced = redactions.reduce(
    (current, { form, mark }) => current.replaceAll(form, mark),
    text,
  );
  return redactions.some(({ form }) => replaced.includes(form))
    ? redactFromEnd(replaced, redactions)
    : replaced;
};
