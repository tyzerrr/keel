import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  newInternalError,
  validateZodSchema,
  type InternalError,
  type InvalidArgumentError,
} from '@keel/runtime';
import { Result, ResultAsync } from 'neverthrow';
import {
  CheckResultSchema,
  CommandNameSchema,
  ExecParamsSchema,
  type CheckResult,
  type CommandName,
  type DirectoryPath,
  type EnvName,
  type ExecParams,
  type ExecParamsInput,
} from './runner.type.ts';

const TIMEOUT_EXIT_CODE = 124;
const SPAWN_FAILURE_EXIT_CODE = 127;
const SIGNAL_EXIT_CODE_BASE = 128;
const KILL_GRACE_MS = 5_000;
const DRAIN_GRACE_MS = 1_000;

const ALLOWED_ENV_KEYS: readonly string[] = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'NODE_ENV',
  'PNPM_HOME',
  'SYSTEMROOT',
];

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const buildChildEnv = (params: {
  readonly sourceEnv: NodeJS.ProcessEnv;
  readonly passEnv: readonly EnvName[];
}): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    [...ALLOWED_ENV_KEYS, ...params.passEnv].flatMap((key) => {
      const value = Object.hasOwn(params.sourceEnv, key) ? params.sourceEnv[key] : undefined;
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  CI: '1',
  FORCE_COLOR: '0',
});

const spawnChild = Result.fromThrowable(
  ({
    command,
    args,
    cwd,
    passEnv = [],
    stdin,
  }: ExecParams): ChildProcessByStdio<Writable | null, Readable, Readable> => {
    const options = {
      cwd,
      env: buildChildEnv({ sourceEnv: process.env, passEnv }),
      detached: true,
    };
    if (stdin === undefined) {
      return spawn(command, [...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    }
    const child = spawn(command, [...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin);
    return child;
  },
  (error) => (error instanceof Error ? error.message : String(error)),
);

const killProcessGroup = Result.fromThrowable(
  (leaderPid: number, signal: NodeJS.Signals) => process.kill(-leaderPid, signal),
  (error) => error,
);

const signalProcessGroup = (leaderPid: number | undefined, signal: NodeJS.Signals): void => {
  if (leaderPid !== undefined) {
    killProcessGroup(leaderPid, signal);
  }
};

export const parseExecParams = (raw: ExecParamsInput): Result<ExecParams, InvalidArgumentError> =>
  validateZodSchema(ExecParamsSchema, raw);

export const resolveBin = (cwd: DirectoryPath, binName: CommandName): CommandName => {
  const candidates = [
    join(cwd, 'node_modules', '.bin', binName),
    join(cliRoot, 'node_modules', '.bin', binName),
    join(cliRoot, '..', '..', 'node_modules', '.bin', binName),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  return found === undefined
    ? binName
    : validateZodSchema(CommandNameSchema, found).match(
        (command) => command,
        () => binName,
      );
};

export const runExec = (params: ExecParams): ResultAsync<CheckResult, InternalError> => {
  const startedAt = Date.now();
  const settle = (
    exitCode: number,
    stdout: string,
    stderr: string,
  ): Result<CheckResult, InternalError> =>
    validateZodSchema(CheckResultSchema, {
      status: exitCode === 0 ? 'passed' : 'failed',
      ok: exitCode === 0,
      name: params.name,
      durationMs: Math.max(0, Math.trunc(Date.now() - startedAt)),
      exitCode,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    }).mapErr(newInternalError);

  const promise = new Promise<Result<CheckResult, InternalError>>((resolvePromise) => {
    spawnChild(params).match(
      (child) => {
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        const stdoutText = (): string =>
          Buffer.concat(stdoutChunks).toString(params.stdoutEncoding ?? 'utf8');
        const stderrText = (): string => Buffer.concat(stderrChunks).toString('utf8');
        const releasePipes = (): void => {
          child.stdout.destroy();
          child.stderr.destroy();
        };

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutChunks.push(chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderrChunks.push(chunk);
        });

        const timer = setTimeout(() => {
          signalProcessGroup(child.pid, 'SIGTERM');
          setTimeout(() => {
            signalProcessGroup(child.pid, 'SIGKILL');
          }, KILL_GRACE_MS).unref();
          resolvePromise(
            settle(
              TIMEOUT_EXIT_CODE,
              stdoutText(),
              `${stderrText()}\nProcess timed out after ${params.timeoutMs}ms`,
            ),
          );
          releasePipes();
        }, params.timeoutMs);

        child.on('error', (error) => {
          clearTimeout(timer);
          resolvePromise(
            settle(SPAWN_FAILURE_EXIT_CODE, stdoutText(), `${stderrText()}\n${error.message}`),
          );
        });

        child.on('exit', (code, signal) => {
          clearTimeout(timer);
          const finish = (): void => {
            resolvePromise(
              signal === null
                ? settle(code !== null && code >= 0 ? code : 1, stdoutText(), stderrText())
                : settle(
                    SIGNAL_EXIT_CODE_BASE + constants.signals[signal],
                    stdoutText(),
                    `${stderrText()}\nProcess terminated by signal ${signal}`,
                  ),
            );
          };
          const drainTimer = setTimeout(() => {
            signalProcessGroup(child.pid, 'SIGKILL');
            finish();
            releasePipes();
          }, DRAIN_GRACE_MS);
          child.once('close', () => {
            clearTimeout(drainTimer);
            finish();
          });
        });
      },
      (errorMessage) => {
        resolvePromise(settle(SPAWN_FAILURE_EXIT_CODE, '', errorMessage));
      },
    );
  });

  return ResultAsync.fromSafePromise(promise).andThen((result) => result);
};
