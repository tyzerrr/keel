import {
  closeSync,
  constants,
  type Dirent,
  fstatSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  ErrnoLikeSchema,
  type QaFilePath,
  QaFilePathSchema,
  type QaRunReport,
  QaRunReportSchema,
  QaShaSchema,
  type QaTestId,
  QaTestIdSchema,
} from './qa.type.ts';
import {
  newQaEvidenceArchive,
  newQaEvidenceAssetName,
  newQaEvidenceHistory,
  QA_EVIDENCE_ATTEMPTS_PATH,
  QA_EVIDENCE_REPORT_PATH,
  readQaEvidence,
  renderQaEvidenceJson,
} from './qa-evidence.ts';
import {
  QA_EVIDENCE_MAX_ARCHIVE_BYTES,
  type QaEvidence,
  type QaEvidenceArchive,
  type QaEvidenceDrop,
  type QaEvidenceDropReason,
  type QaEvidenceItem,
  type QaEvidencePath,
  QaEvidencePathSchema,
} from './qa-evidence.type.ts';
import {
  type QaEvidenceBuildIssue,
  type QaEvidenceCandidate,
  type QaEvidenceLimits,
  QaEvidenceLimitsSchema,
  type QaEvidenceLoader,
  type QaEvidenceRequest,
  type QaEvidenceSavedIssue,
  type QaEvidenceSavedRequest,
  type QaEvidenceSaveIssue,
  type QaEvidenceSaveRequest,
  type QaEvidenceSelection,
  type QaEvidenceSource,
} from './qa-evidence-build.type.ts';
import {
  hasQaSecretValue,
  inspectQaTrace,
  isQaImage,
  redactQaEvidenceText,
} from './qa-evidence-secret.ts';
import type { QaEvidenceRedaction } from './qa-evidence-secret.type.ts';
import { parseQaTar } from './qa-evidence-tar.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

export const QA_EVIDENCE_LIMITS: QaEvidenceLimits = QaEvidenceLimitsSchema.parse({
  textBytes: 10_485_760,
  imageBytes: 20_971_520,
  traceBytes: 104_857_600,
  bundleBytes: 209_715_200,
  files: 5_000,
});

const ARTIFACTS_DIRECTORY = 'test-results';
const TRACE_NAME = 'trace.zip';
const CONTEXT_NAME = 'error-context.md';
const IMAGE_NAME_PATTERN = /\.(?:png|jpe?g)$/i;
const SAFE_NAME_LENGTH = 40;
const ORDER_DIGITS = 3;
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const PRIVATE_FILE_MODE = 0o600;
const OTHERS_MODE_BITS = 0o077;
const OTHERS_WRITE_BITS = 0o022;
const UNSUPPORTED_PREFIX = 'unsupported-';

const newTestId = (testId: string): QaTestId => QaTestIdSchema.parse(testId);

const newFilePath = (path: string): QaFilePath => QaFilePathSchema.parse(path);

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

const readErrnoCode = (cause: unknown): string | null => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : null;
};

const describeReadFailure = (cause: unknown): QaEvidenceDropReason =>
  readErrnoCode(cause) === 'ELOOP' ? 'symbolic_link' : 'unreadable';

const openFile = Result.fromThrowable(
  (path: string): number => openSync(path, READ_FLAGS),
  describeReadFailure,
);

const closeFile = Result.fromThrowable(closeSync, () => 'unreadable' as const);

const readDescriptor = Result.fromThrowable(
  (fd: number, maxBytes: number, maxLinks: number): Result<Uint8Array, QaEvidenceDropReason> => {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      return err('not_regular_file');
    }
    if (stats.nlink > maxLinks) {
      return err('hard_link');
    }
    if (stats.size > maxBytes) {
      return err('too_large');
    }
    const content = Buffer.alloc(stats.size);
    let filled = 0;
    while (filled < content.length) {
      const count = readSync(fd, content, filled, content.length - filled, filled);
      if (count === 0) {
        return err('unreadable');
      }
      filled += count;
    }
    return ok(content);
  },
  describeReadFailure,
);

const readRegularFile = (
  path: string,
  maxBytes: number,
  maxLinks = 1,
): Result<Uint8Array, QaEvidenceDropReason> =>
  openFile(path).andThen((fd) => {
    const content = readDescriptor(fd, maxBytes, maxLinks).andThen((result) => result);
    return closeFile(fd).andThen(() => content);
  });

const readRealPath = Result.fromThrowable(
  (path: string): DirectoryPath => newDirectoryPath(realpathSync(path)),
  () => 'unreadable' as const,
);

const listEntries = Result.fromThrowable(
  (path: string): readonly Dirent[] =>
    readdirSync(path, { withFileTypes: true }).toSorted((left, right) =>
      compareText(left.name, right.name),
    ),
  () => 'unreadable' as const,
);

const checkDirectory = Result.fromThrowable(
  (path: string): QaEvidenceDropReason | null => {
    const stats = lstatSync(path);
    return stats.isSymbolicLink()
      ? 'symbolic_link'
      : stats.isDirectory()
        ? null
        : 'not_regular_file';
  },
  (cause) => cause,
);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'invalid_json' as const,
);

const decodeText = (content: Uint8Array): string => Buffer.from(content).toString('utf8');

const readReport = (
  runDir: string,
  limits: QaEvidenceLimits,
): Result<QaRunReport, QaEvidenceBuildIssue> =>
  readRegularFile(join(runDir, 'report.json'), limits.textBytes)
    .mapErr((reason): QaEvidenceBuildIssue => ({ code: 'report_unreadable', reason }))
    .andThen((content) =>
      parseJsonText(decodeText(content))
        .andThen((raw) => validateZodSchema(QaRunReportSchema, raw))
        .mapErr((): QaEvidenceBuildIssue => ({ code: 'report_schema_invalid' })),
    );

const newRejected =
  (reason: QaEvidenceDropReason): QaEvidenceLoader =>
  () =>
    err(reason);

const newOrderText = (order: number): string => String(order).padStart(ORDER_DIGITS, '0');

const newCandidate = (params: {
  readonly directory: string;
  readonly name: string;
  readonly order: number;
  readonly testId: QaTestId | null;
  readonly load: QaEvidenceLoader;
  readonly redaction: QaEvidenceRedaction;
}): QaEvidenceCandidate => {
  const { directory, name, order, testId, load, redaction } = params;
  const safeName = redactQaEvidenceText(name, redaction);
  const path = QaEvidencePathSchema.safeParse(`${directory}/${name}`);
  return path.success && safeName === name && !name.startsWith(UNSUPPORTED_PREFIX)
    ? { path: path.data, testId, load }
    : {
        path: QaEvidencePathSchema.parse(
          `${directory}/${UNSUPPORTED_PREFIX}${newOrderText(order)}-${safeName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, SAFE_NAME_LENGTH)}`,
        ),
        testId,
        load: newRejected('name_unsupported'),
      };
};

const newTextLoader =
  (path: string, { redaction, limits }: QaEvidenceSource): QaEvidenceLoader =>
  () =>
    readRegularFile(path, limits.textBytes).map((content) =>
      Buffer.from(redactQaEvidenceText(decodeText(content), redaction)),
    );

const newImageLoader =
  (path: string, { redaction, limits }: QaEvidenceSource): QaEvidenceLoader =>
  () =>
    readRegularFile(path, limits.imageBytes).andThen((content) => {
      if (!isQaImage(content)) {
        return err('not_an_image');
      }
      return hasQaSecretValue({ content, secrets: redaction.secrets })
        ? err('secret_found')
        : ok(content);
    });

const newTraceLoader =
  (path: string, { redaction, limits }: QaEvidenceSource): QaEvidenceLoader =>
  () =>
    readRegularFile(path, limits.traceBytes).andThen((trace) =>
      inspectQaTrace({ trace, secrets: redaction.secrets }).map(() => trace),
    );

const listLogs = (source: QaEvidenceSource): Result<readonly QaEvidenceCandidate[], 'unreadable'> =>
  listEntries(source.runDir).map((entries) =>
    entries
      .filter(({ name }) => name.endsWith('.log'))
      .map(({ name }, index) =>
        newCandidate({
          directory: 'logs',
          name,
          order: index + 1,
          testId: null,
          load: newTextLoader(join(source.runDir, name), source),
          redaction: source.redaction,
        }),
      ),
  );

const newArtifactLoader = (path: string, source: QaEvidenceSource): QaEvidenceLoader | null => {
  const name = basename(path);
  if (name === TRACE_NAME) {
    return newTraceLoader(path, source);
  }
  if (name === CONTEXT_NAME) {
    return newTextLoader(path, source);
  }
  return IMAGE_NAME_PATTERN.test(name) ? newImageLoader(path, source) : null;
};

const listTestIdsByDirectory = (
  report: QaRunReport,
  redaction: QaEvidenceRedaction,
): ReadonlyMap<string, QaTestId> =>
  new Map(
    report.tests.failures.flatMap(({ testId, artifacts }) =>
      [artifacts.trace, ...artifacts.screenshots].flatMap((path) => {
        const directory = path?.split('/').at(-2);
        return directory === undefined
          ? []
          : [
              [
                directory.normalize('NFC'),
                newTestId(redactQaEvidenceText(testId, redaction)),
              ] as const,
            ];
      }),
    ),
  );

const newRejectedDirectory = (path: string, reason: QaEvidenceDropReason): QaEvidenceCandidate => ({
  path: QaEvidencePathSchema.parse(path),
  testId: null,
  load: newRejected(reason),
});

const listCaseArtifacts = (params: {
  readonly entry: Dirent;
  readonly directory: string;
  readonly testId: QaTestId | null;
  readonly source: QaEvidenceSource;
}): readonly QaEvidenceCandidate[] => {
  const { entry, directory, testId, source } = params;
  if (entry.isSymbolicLink()) {
    return [newRejectedDirectory(directory, 'symbolic_link')];
  }
  if (!entry.isDirectory()) {
    return [];
  }
  const root = join(source.runDir, ARTIFACTS_DIRECTORY, entry.name);
  return listEntries(root).match(
    (files) =>
      files.flatMap(({ name }, index) => {
        const load = newArtifactLoader(join(root, name), source);
        return load === null
          ? []
          : [
              newCandidate({
                directory,
                name,
                order: index + 1,
                testId,
                load,
                redaction: source.redaction,
              }),
            ];
      }),
    (reason) => [newRejectedDirectory(directory, reason)],
  );
};

const newCaseDirectory = (order: number): string => `failures/${newOrderText(order)}`;

const isTrace = ({ path }: QaEvidenceCandidate): boolean => path.endsWith(`/${TRACE_NAME}`);

const listArtifacts = (
  report: QaRunReport,
  source: QaEvidenceSource,
): readonly QaEvidenceCandidate[] => {
  const root = join(source.runDir, ARTIFACTS_DIRECTORY);
  const rejection = checkDirectory(root).match(
    (reason) => reason,
    (cause) => (readErrnoCode(cause) === 'ENOENT' ? 'missing' : 'unreadable'),
  );
  if (rejection !== null) {
    return rejection === 'missing' ? [] : [newRejectedDirectory('failures', rejection)];
  }
  const testIds = listTestIdsByDirectory(report, source.redaction);
  const cases = listEntries(root).match(
    (entries) =>
      entries.reduce<readonly (readonly QaEvidenceCandidate[])[]>((found, entry) => {
        const candidates = listCaseArtifacts({
          entry,
          directory: newCaseDirectory(found.length + 1),
          testId: testIds.get(entry.name.normalize('NFC')) ?? null,
          source,
        });
        return candidates.length === 0 ? found : [...found, candidates];
      }, []),
    (reason) => [[newRejectedDirectory('failures', reason)]],
  );
  const candidates = cases.flat();
  return [...candidates.filter((candidate) => !isTrace(candidate)), ...candidates.filter(isTrace)];
};

const collect = (params: {
  readonly required: readonly QaEvidenceItem[];
  readonly candidates: readonly QaEvidenceCandidate[];
  readonly limits: QaEvidenceLimits;
}): QaEvidenceSelection => {
  const { required, candidates, limits } = params;
  const items = [...required];
  const dropped: QaEvidenceDrop[] = [];
  let bytes = required.reduce((total, { content }) => total + content.length, 0);
  candidates.forEach(({ path, testId, load }, index) => {
    (index < limits.files ? load() : err('too_many_files' as const))
      .andThen((content) =>
        bytes + content.length > limits.bundleBytes
          ? err('bundle_too_large' as const)
          : ok(content),
      )
      .match(
        (content) => {
          items.push({ path, testId, content });
          bytes += content.length;
        },
        (reason) => {
          dropped.push({ path, testId, reason });
        },
      );
  });
  return { items, dropped: dropped.toSorted((left, right) => compareText(left.path, right.path)) };
};

const newRequiredItem = (params: {
  readonly path: QaEvidencePath;
  readonly value: unknown;
  readonly redaction: QaEvidenceRedaction;
}): QaEvidenceItem => ({
  path: params.path,
  testId: null,
  content: Buffer.from(
    redactQaEvidenceText(decodeText(renderQaEvidenceJson(params.value)), params.redaction),
  ),
});

const readIdentity = (runDir: string, report: QaRunReport) =>
  basename(runDir) === report.runId
    ? Result.combine([
        validateZodSchema(QaShaSchema, report.git.sha),
        validateZodSchema(QaShaSchema, report.guard.qaSha),
      ]).mapErr((): QaEvidenceBuildIssue => ({ code: 'run_not_identified' }))
    : err<never, QaEvidenceBuildIssue>({ code: 'run_not_identified' });

const listResultIds = ({ tests }: QaRunReport) => ({
  cases: tests.cases.map(({ testId }) => testId),
  failures: tests.failures.map(({ testId }) => testId),
  failedIds: tests.failedIds,
});

const requireSameResults = (
  original: Pick<QaEvidence, 'report' | 'history'>,
  saved: QaEvidence,
): Result<void, QaEvidenceBuildIssue> =>
  isDeepStrictEqual(listResultIds(saved.report), listResultIds(original.report)) &&
  isDeepStrictEqual(saved.history, original.history)
    ? ok(undefined)
    : err({ code: 'redaction_changed_results' });

const requireReadable = (
  archive: QaEvidenceArchive,
  original: Pick<QaEvidence, 'report' | 'history'>,
): Result<QaEvidenceArchive, QaEvidenceBuildIssue> =>
  readQaEvidence(archive.content)
    .mapErr((issue): QaEvidenceBuildIssue => ({ code: 'evidence_rejected', issue }))
    .andThen((saved) => requireSameResults(original, saved))
    .map(() => archive);

export const buildQaEvidence = ({
  runDir: requestedDir,
  kind,
  history: attemptHistory,
  redaction,
  limits = QA_EVIDENCE_LIMITS,
}: QaEvidenceRequest): Result<QaEvidenceArchive, QaEvidenceBuildIssue> =>
  readRealPath(requestedDir)
    .mapErr((): QaEvidenceBuildIssue => ({ code: 'run_dir_unreadable' }))
    .andThen((runDir) =>
      readReport(runDir, limits).andThen((report) =>
        readIdentity(runDir, report).andThen(([headSha, qaSha]) => {
          const source: QaEvidenceSource = { runDir, redaction, limits };
          const history = newQaEvidenceHistory(attemptHistory, report.runId);
          return listLogs(source)
            .mapErr((): QaEvidenceBuildIssue => ({ code: 'run_dir_unreadable' }))
            .map((logs) =>
              collect({
                required: [
                  newRequiredItem({ path: QA_EVIDENCE_REPORT_PATH, value: report, redaction }),
                  newRequiredItem({ path: QA_EVIDENCE_ATTEMPTS_PATH, value: history, redaction }),
                ],
                candidates: [...logs, ...(kind === 'full' ? listArtifacts(report, source) : [])],
                limits,
              }),
            )
            .map((collected) =>
              newQaEvidenceArchive({ kind, runId: report.runId, headSha, qaSha, ...collected }),
            )
            .andThen((archive) => requireReadable(archive, { report, history }));
        }),
      ),
    );

const newPartialDirectory = Result.fromThrowable(
  (path: string): string => mkdtempSync(`${path}.partial-`),
  (cause) => cause,
);

const removeDirectory = Result.fromThrowable(
  (path: string): void => {
    rmSync(path, { recursive: true, force: true });
  },
  (cause) => cause,
);

const writeNewFile = Result.fromThrowable(
  (path: string, content: Uint8Array): void => {
    writeFileSync(path, content, { flag: 'wx', mode: PRIVATE_FILE_MODE });
  },
  (cause) => cause,
);

const linkNewFile = Result.fromThrowable(
  (source: string, path: string): void => {
    linkSync(source, path);
  },
  (cause) => cause,
);

const writeWholeFile = (path: string, content: Uint8Array): Result<void, unknown> =>
  newPartialDirectory(path).andThen((directory) => {
    const partial = join(directory, 'content');
    const linked = writeNewFile(partial, content).andThen(() => linkNewFile(partial, path));
    return removeDirectory(directory).andThen(() => linked);
  });

const requireSameContent = (path: string, content: Uint8Array): Result<void, QaEvidenceSaveIssue> =>
  readRegularFile(path, content.length, Number.POSITIVE_INFINITY)
    .mapErr((): QaEvidenceSaveIssue => ({ code: 'evidence_exists_with_other_content' }))
    .andThen(
      (existing): Result<void, QaEvidenceSaveIssue> =>
        Buffer.from(existing).equals(content)
          ? ok(undefined)
          : err({ code: 'evidence_exists_with_other_content' }),
    );

const hasPrivateMode = Result.fromThrowable(
  (path: string): boolean => (lstatSync(path).mode & OTHERS_MODE_BITS) === 0,
  (): QaEvidenceSaveIssue => ({ code: 'evidence_exists_with_other_content' }),
);

const requirePrivate = (path: string): Result<void, QaEvidenceSaveIssue> =>
  hasPrivateMode(path).andThen(
    (isPrivate): Result<void, QaEvidenceSaveIssue> =>
      isPrivate ? ok(undefined) : err({ code: 'evidence_exists_unprotected' }),
  );

export const saveQaEvidence = ({
  directory,
  archive,
}: QaEvidenceSaveRequest): Result<QaFilePath, QaEvidenceSaveIssue> => {
  const path = join(directory, newQaEvidenceAssetName(archive.manifest.runId));
  return writeWholeFile(path, archive.content)
    .orElse(
      (cause): Result<void, QaEvidenceSaveIssue> =>
        readErrnoCode(cause) === 'EEXIST' ? ok(undefined) : err({ code: 'evidence_write_failed' }),
    )
    .andThen(() => requireSameContent(path, archive.content))
    .andThen(() => requirePrivate(path))
    .map(() => newFilePath(path));
};

const newSavedIssue = (code: QaEvidenceSavedIssue['code']): QaEvidenceSavedIssue => ({ code });

const hasEntry = Result.fromThrowable(
  (path: string): boolean => {
    lstatSync(path);
    return true;
  },
  (cause) => cause,
);

const isProtected = Result.fromThrowable(
  ({ directory, path }: { readonly directory: DirectoryPath; readonly path: string }): boolean =>
    (statSync(directory).mode & OTHERS_WRITE_BITS) === 0 &&
    (lstatSync(path).mode & OTHERS_MODE_BITS) === 0,
  () => newSavedIssue('bundle_unreadable'),
);

const isCleanBundle = (bundle: Uint8Array, { secrets }: QaEvidenceRedaction): boolean =>
  !hasQaSecretValue({ content: bundle, secrets }) &&
  parseQaTar(bundle).match(
    (entries) =>
      entries
        .filter(({ path }) => path.endsWith(`/${TRACE_NAME}`))
        .every(({ content }) => inspectQaTrace({ trace: content, secrets }).isOk()),
    () => true,
  );

export const readSavedQaEvidence = ({
  directory,
  runId,
  redaction,
}: QaEvidenceSavedRequest): Result<Uint8Array | null, QaEvidenceSavedIssue> => {
  const path = join(directory, newQaEvidenceAssetName(runId));
  return hasEntry(path)
    .orElse((cause) =>
      readErrnoCode(cause) === 'ENOENT' ? ok(false) : err(newSavedIssue('bundle_unreadable')),
    )
    .andThen((found) =>
      found
        ? readRegularFile(path, QA_EVIDENCE_MAX_ARCHIVE_BYTES, Number.POSITIVE_INFINITY).mapErr(
            () => newSavedIssue('bundle_unreadable'),
          )
        : ok(null),
    )
    .andThen((content) =>
      content === null
        ? ok(null)
        : isProtected({ directory, path }).andThen((isSafe) => {
            if (!isSafe) {
              return err(newSavedIssue('evidence_exists_unprotected'));
            }
            return isCleanBundle(content, redaction)
              ? ok(content)
              : err(newSavedIssue('bundle_has_secret'));
          }),
    );
};
