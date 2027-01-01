import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import { PortSchema } from './featuremap.type.ts';
import {
  ErrnoLikeSchema,
  ProcessIdSchema,
  type QaFailure,
  type QaFilePath,
  QaFilePathSchema,
  type QaRunId,
} from './qa.type.ts';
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
const LOCAL_HOST_ALIASES: ReadonlySet<string> = new Set([
  '',
  LOCAL_HOST,
  'localhost.localdomain',
  '0.0.0.0',
  '[::]',
  '[::1]',
  '[::ffff:0:0]',
]);
const LOCAL_ADDRESS = /^(?:127(?:\.\d{1,3}){3}|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|\/.*)$/;
const LOCAL_SUBDOMAIN = /^(?:[^./]+\.)+localhost$/;
const IPV6_LIKE_HOST = /^[^%]*:/;
const SINGLE_HOST = /^[^\s/?#@\\%]+$/;
const OS_DEPENDENT_ADDRESS = /^0+[1-9]\d*(?:\.\d+){3}$|(?:^|\.)0x(?:\.|$)/;
const MAX_NAME_LENGTH = 100;
const STAGING_FILE_NAME = /^(?:db-|port-|sha256\.).*\.(\d+)\.tmp$/;
const CLAIM_SUFFIX = '.reclaim';
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const MAX_ATTEMPTS = 10;

const newMachineLockKey = (key: string): QaMachineLockKey => QaMachineLockKeySchema.parse(key);

const newFilePath = (path: string): QaFilePath => QaFilePathSchema.parse(path);

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

const newBoundedName = (name: string): string =>
  name.length <= MAX_NAME_LENGTH
    ? name
    : `sha256.${createHash('sha256').update(name).digest('hex')}`;

const configFailure = (message: string): QaFailure =>
  newQaFailure({ category: 'usage_error', code: 'config_invalid', phase: 'PREFLIGHT', message });

const readDatabasePort = (port: string): Result<string, QaFailure> => {
  const parsed = PortSchema.safeParse(/^\d+$/.test(port) ? Number(port) : null);
  return parsed.success
    ? ok(String(parsed.data))
    : err(
        configFailure(
          'DATABASE_URL のポートを読み取れません。URL とクエリの port は、1 から 65535 までの整数で指定してください',
        ),
      );
};

const decodeHost = Result.fromThrowable(
  (host: string): string => decodeURIComponent(host),
  (cause) => cause,
);

const parseIpv6Host = (host: string): string =>
  URL.parse(`postgresql://[${host}]`)?.hostname ?? host;

const parseNamedHost = (host: string): string =>
  SINGLE_HOST.test(host) && !OS_DEPENDENT_ADDRESS.test(host)
    ? (URL.parse(`http://${host}`)?.hostname ?? host)
    : host;

const isLocalHost = (host: string): boolean =>
  LOCAL_HOST_ALIASES.has(host) || LOCAL_ADDRESS.test(host) || LOCAL_SUBDOMAIN.test(host);

const newCanonicalHost = (host: string): string => {
  const plain = host
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[(.*)\]$/, '$1');
  const isIpv6 = IPV6_LIKE_HOST.test(plain);
  const resolved = isIpv6 ? parseIpv6Host(plain.replace(/%.*$/, '')) : parseNamedHost(plain);
  if (isLocalHost(resolved)) {
    return LOCAL_HOST;
  }
  return isIpv6 ? parseIpv6Host(plain) : plain;
};

const newDatabaseKey = (host: string, port: string): QaMachineLockKey =>
  newMachineLockKey(`db-${newBoundedName(encodeURIComponent(newCanonicalHost(host)))}-${port}`);

const parseDatabaseKeys = (
  databaseUrl: QaDatabaseUrl,
): Result<readonly QaMachineLockKey[], QaFailure> => {
  const parsed = URL.parse(databaseUrl);
  if (parsed === null) {
    return err(configFailure('DATABASE_URL を URL として解釈できません'));
  }
  const host = decodeHost(parsed.hostname).match(
    (decoded) => decoded,
    () => parsed.hostname,
  );
  const writtenPort = parsed.port === '' ? DEFAULT_POSTGRES_PORT : parsed.port;
  const queryHost = parsed.searchParams.getAll('host').at(-1) ?? '';
  const queryPort = parsed.searchParams.getAll('port').at(-1) ?? writtenPort;
  return readDatabasePort(writtenPort).andThen((port) =>
    readDatabasePort(queryPort).map((effectivePort) => [
      newDatabaseKey(host, port),
      newDatabaseKey(queryHost === '' ? host : queryHost, effectivePort),
    ]),
  );
};

export const parseQaMachineLockKeys = ({
  databaseUrl,
  ports,
}: QaMachineResources): Result<readonly QaMachineLockKey[], QaFailure> =>
  parseDatabaseKeys(databaseUrl).map((databaseKeys) =>
    [
      ...new Set([...databaseKeys, ...ports.map((port) => newMachineLockKey(`port-${port}`))]),
    ].toSorted(),
  );

export const resolveQaLocksDir = (homeDir: DirectoryPath): Result<DirectoryPath, QaFailure> =>
  isAbsolute(homeDir)
    ? ok(newDirectoryPath(join(homeDir, '.keel', 'locks')))
    : err(
        configFailure(
          'ホームディレクトリを絶対パスで特定できないため、機械全体のロックの置き場所を決められません',
        ),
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

const listNames = Result.fromThrowable(
  (path: string): readonly string[] => readdirSync(path),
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

const contendedFailure = (path: string): QaFailure =>
  lockIoFailure(path)(
    '取り合いが続いたか、この場所にロックでないものがあります。少し待って再実行し、続くときは QA が動いていないことを確かめてから、このファイルを削除してください',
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

const newSidecarStem = (path: string, runId: QaRunId): string =>
  join(dirname(path), newBoundedName(`${basename(path)}.${runId}`));

export const newQaReclaimPath = (path: QaFilePath, deadRunId: QaRunId): QaFilePath =>
  newFilePath(`${newSidecarStem(path, deadRunId)}${CLAIM_SUFFIX}`);

const publishOwner = (path: string, owner: QaMachineLockOwner): Result<void, unknown> => {
  const stagingPath = `${newSidecarStem(path, owner.runId)}.${owner.pid}.tmp`;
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
    if (readErrnoCode(cause) !== 'EEXIST') {
      return err(lockIoFailure(path)(cause));
    }
    const retry = (): Result<void, QaFailure> =>
      attemptsLeft <= 1
        ? err(contendedFailure(path))
        : acquireLock(path, owner, deps, attemptsLeft - 1);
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
  const claimPath = newQaReclaimPath(path, deadOwner.runId);
  const silentDeps: QaMachineLockDeps = { ...deps, onReclaimed: () => undefined };
  return acquireLock(claimPath, owner, silentDeps, MAX_ATTEMPTS).andThen(() => {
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

const removeDeadLeftovers = (
  locksDir: DirectoryPath,
  owner: QaMachineLockOwner,
  deps: QaMachineLockDeps,
): void => {
  const names = listNames(locksDir).match(
    (found) => found,
    (): readonly string[] => [],
  );
  names
    .filter((name) => {
      const pid = ProcessIdSchema.safeParse(Number(STAGING_FILE_NAME.exec(name)?.[1]));
      return pid.success && !deps.isProcessAlive(pid.data);
    })
    .forEach((name) => {
      removeFile(join(locksDir, name));
    });
  names
    .filter((name) => name.endsWith(CLAIM_SUFFIX))
    .map((name) => newFilePath(join(locksDir, name)))
    .forEach((path) => {
      readOwner(path).map((deadOwner) =>
        deps.isProcessAlive(deadOwner.pid)
          ? ok(undefined)
          : reclaimLock({ path, deadOwner, owner }, { ...deps, onReclaimed: () => undefined }),
      );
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
      [...new Set(keys)]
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
    .map((paths) => {
      removeDeadLeftovers(locksDir, owner, deps);
      return {
        paths,
        release: () => {
          releaseAll(paths);
        },
      };
    });
};
