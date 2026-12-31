import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import { ErrnoLikeSchema, type QaFailure, type QaFilePath, QaFilePathSchema } from './qa.type.ts';
import type { QaDatabaseUrl } from './qa-env.type.ts';
import { newQaFailure } from './qa-guard.ts';
import {
  type QaMachineLockDeps,
  type QaMachineLockKey,
  QaMachineLockKeySchema,
  type QaMachineLockOwner,
  QaMachineLockOwnerSchema,
  type QaMachineLockReadFailure,
  type QaMachineLockRequest,
  type QaMachineLocks,
  type QaMachineResources,
} from './qa-machine-lock.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const DEFAULT_POSTGRES_PORT = '5432';
const LOCAL_HOST = 'localhost';
const LOCAL_HOST_ALIASES: ReadonlySet<string> = new Set(['', LOCAL_HOST, '127.0.0.1', '[::1]']);
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const MAX_ATTEMPTS = 10;

const newMachineLockKey = (key: string): QaMachineLockKey => QaMachineLockKeySchema.parse(key);

const newFilePath = (path: string): QaFilePath => QaFilePathSchema.parse(path);

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

const newDatabaseKey = (databaseUrl: QaDatabaseUrl): QaMachineLockKey => {
  const parsed = URL.parse(databaseUrl);
  const host = parsed?.hostname.toLowerCase() ?? '';
  const port = parsed === null || parsed.port === '' ? DEFAULT_POSTGRES_PORT : parsed.port;
  const serverHost = LOCAL_HOST_ALIASES.has(host) ? LOCAL_HOST : host;
  return newMachineLockKey(`db-${encodeURIComponent(serverHost)}-${port}`);
};

export const newQaMachineLockKeys = ({
  databaseUrl,
  ports,
}: QaMachineResources): readonly QaMachineLockKey[] =>
  [
    newDatabaseKey(databaseUrl),
    ...ports.map((port) => newMachineLockKey(`port-${port}`)),
  ].toSorted();

export const resolveQaLocksDir = (homeDir: DirectoryPath): Result<DirectoryPath, QaFailure> =>
  isAbsolute(homeDir)
    ? ok(newDirectoryPath(join(homeDir, '.keel', 'locks')))
    : err(
        newQaFailure({
          category: 'usage_error',
          code: 'config_invalid',
          phase: 'PREFLIGHT',
          message:
            'ホームディレクトリを絶対パスで特定できないため、機械全体のロックの置き場所を決められません',
        }),
      );

const ensureLocksDir = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(path, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  },
  (cause) => cause,
);

const writeNewFile = Result.fromThrowable(
  (path: string, content: string): void => {
    writeFileSync(path, content, { encoding: 'utf8', flag: 'wx', mode: PRIVATE_FILE_MODE });
  },
  (cause) => cause,
);

const linkExclusive = Result.fromThrowable(
  (source: string, target: string): void => {
    linkSync(source, target);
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

const parseJson = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => cause,
);

const readErrnoCode = (cause: unknown): string | null => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : null;
};

const lockIoFailure =
  (path: string) =>
  (cause: unknown): QaFailure =>
    newQaFailure({
      category: 'infra_error',
      code: 'lock_io_failed',
      phase: 'PREFLIGHT',
      message: `機械全体のロック ${path} の操作に失敗しました: ${cause instanceof Error ? cause.message : String(cause)}`,
    });

const unreadableFailure = (path: string): QaFailure =>
  lockIoFailure(path)(
    '持ち主を読み取れないため奪いません。QA が動いていないことを確かめてから、このファイルを削除してください',
  );

const busyFailure = (path: string, owner: QaMachineLockOwner): QaFailure =>
  newQaFailure({
    category: 'lock_unavailable',
    code: 'lane_busy',
    phase: 'PREFLIGHT',
    message: `同じポートか同じ DB を使う QA が、この機械で実行中です (pid=${owner.pid}, runId=${owner.runId}, ロック=${path})。完了を待って再実行してください。その PID が QA でないと確かめられたときだけ、このファイルを削除してください`,
  });

const readOwner = (path: string): Result<QaMachineLockOwner, QaMachineLockReadFailure> =>
  readText(path)
    .mapErr(
      (cause): QaMachineLockReadFailure =>
        readErrnoCode(cause) === 'ENOENT' ? 'missing' : 'unreadable',
    )
    .andThen((text) =>
      parseJson(text)
        .andThen((raw) => validateZodSchema(QaMachineLockOwnerSchema, raw))
        .mapErr((): QaMachineLockReadFailure => 'unreadable'),
    );

const publishOwner = (path: string, owner: QaMachineLockOwner): Result<void, unknown> => {
  const stagingPath = `${path}.${owner.runId}.tmp`;
  return writeNewFile(stagingPath, `${JSON.stringify(owner, null, 2)}\n`).andThen(() => {
    const linked = linkExclusive(stagingPath, path);
    removeFile(stagingPath);
    return linked;
  });
};

const isOwnedBy = (path: string, owner: QaMachineLockOwner): boolean =>
  readOwner(path).match(
    (current) => isDeepStrictEqual(current, owner),
    () => false,
  );

const releaseLock = (path: string, owner: QaMachineLockOwner): void => {
  if (isOwnedBy(path, owner)) {
    removeFile(path);
  }
};

const acquireLock = (
  path: QaFilePath,
  owner: QaMachineLockOwner,
  deps: QaMachineLockDeps,
  attemptsLeft: number,
): Result<void, QaFailure> =>
  publishOwner(path, owner).orElse((cause) => {
    if (readErrnoCode(cause) !== 'EEXIST' || attemptsLeft <= 1) {
      return err(lockIoFailure(path)(cause));
    }
    const retry = (): Result<void, QaFailure> => acquireLock(path, owner, deps, attemptsLeft - 1);
    return readOwner(path).match(
      (current) =>
        deps.isProcessAlive(current.pid)
          ? err(busyFailure(path, current))
          : reclaimLock({ path, deadOwner: current, owner }, deps).andThen(retry),
      (reason) => (reason === 'missing' ? retry() : err(unreadableFailure(path))),
    );
  });

const reclaimLock = (
  params: {
    readonly path: QaFilePath;
    readonly deadOwner: QaMachineLockOwner;
    readonly owner: QaMachineLockOwner;
  },
  deps: QaMachineLockDeps,
): Result<void, QaFailure> => {
  const { path, deadOwner, owner } = params;
  const claimPath = newFilePath(`${path}.${deadOwner.runId}.reclaim`);
  return acquireLock(claimPath, owner, deps, MAX_ATTEMPTS).andThen(() => {
    const removed = isOwnedBy(path, deadOwner)
      ? removeFile(path).map(() => true)
      : ok<boolean, unknown>(false);
    releaseLock(claimPath, owner);
    return removed.mapErr(lockIoFailure(path)).map((reclaimed) => {
      if (reclaimed) {
        deps.onReclaimed({ path, deadOwner });
      }
    });
  });
};

export const acquireQaMachineLocks = (
  { locksDir, keys, runId }: QaMachineLockRequest,
  deps: QaMachineLockDeps,
): Result<QaMachineLocks, QaFailure> => {
  const owner: QaMachineLockOwner = {
    pid: deps.currentPid(),
    runId,
    acquiredAt: new Date(deps.now()).toISOString(),
  };
  const releaseAll = (paths: readonly QaFilePath[]): void => {
    paths.forEach((path) => {
      releaseLock(path, owner);
    });
  };
  return ensureLocksDir(locksDir)
    .mapErr(lockIoFailure(locksDir))
    .andThen(() =>
      keys
        .toSorted()
        .map((key) => newFilePath(join(locksDir, `${key}.lock`)))
        .reduce<Result<readonly QaFilePath[], QaFailure>>(
          (acquired, path) =>
            acquired.andThen((held) =>
              acquireLock(path, owner, deps, MAX_ATTEMPTS)
                .map(() => [...held, path])
                .mapErr((failure) => {
                  releaseAll(held);
                  return failure;
                }),
            ),
          ok([]),
        ),
    )
    .map((paths) => ({
      paths,
      release: () => {
        releaseAll(paths);
      },
    }));
};
