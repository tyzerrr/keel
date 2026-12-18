import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, type InvalidArgumentError } from '@keel/runtime';
import { Result, ResultAsync } from 'neverthrow';
import {
  CheckResultSchema,
  CommandNameSchema,
  ExecParamsSchema,
  type CheckResult,
  type CommandName,
  type DirectoryPath,
  type ExecParams,
  type ExecParamsInput,
} from './runner.type.js';

const TIMEOUT_EXIT_CODE = 124;
const SPAWN_FAILURE_EXIT_CODE = 127;
const SIGNAL_EXIT_CODE_BASE = 128;
const KILL_GRACE_MS = 5_000;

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

const buildChildEnv = (sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    ALLOWED_ENV_KEYS.flatMap((key) => {
      const value = sourceEnv[key];
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  CI: '1',
  FORCE_COLOR: '0',
});

const spawnChild = Result.fromThrowable(
  (command: string, args: readonly string[], cwd: string) =>
    spawn(command, [...args], {
      cwd,
      env: buildChildEnv(process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  (error) => (error instanceof Error ? error.message : String(error)),
);

export const parseExecParams = (raw: ExecParamsInput): Result<ExecParams, InvalidArgumentError> =>
  validate(ExecParamsSchema, raw);

export const resolveBin = (cwd: DirectoryPath, binName: CommandName): CommandName => {
  const candidates = [
    join(cwd, 'node_modules', '.bin', binName),
    join(cliRoot, 'node_modules', '.bin', binName),
    join(cliRoot, '..', '..', 'node_modules', '.bin', binName),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  return found === undefined ? binName : validate(CommandNameSchema, found).unwrapOr(binName);
};

export const runExec = (params: ExecParams): ResultAsync<CheckResult, InvalidArgumentError> => {
  const startedAt = Date.now();
  const settle = (
    exitCode: number,
    stdout: string,
    stderr: string,
  ): Result<CheckResult, InvalidArgumentError> =>
    validate(CheckResultSchema, {
      status: exitCode === 0 ? 'passed' : 'failed',
      ok: exitCode === 0,
      name: params.name,
      durationMs: Math.max(0, Math.trunc(Date.now() - startedAt)),
      exitCode,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    });

  const promise = new Promise<Result<CheckResult, InvalidArgumentError>>((resolvePromise) => {
    spawnChild(params.command, params.args, params.cwd).match(
      (child) => {
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        const stdoutText = (): string => Buffer.concat(stdoutChunks).toString('utf8');
        const stderrText = (): string => Buffer.concat(stderrChunks).toString('utf8');

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutChunks.push(chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderrChunks.push(chunk);
        });

        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          setTimeout(() => {
            child.kill('SIGKILL');
          }, KILL_GRACE_MS).unref();
          resolvePromise(
            settle(
              TIMEOUT_EXIT_CODE,
              stdoutText(),
              `${stderrText()}\nProcess timed out after ${params.timeoutMs}ms`,
            ),
          );
        }, params.timeoutMs);

        child.on('error', (error) => {
          clearTimeout(timer);
          resolvePromise(
            settle(SPAWN_FAILURE_EXIT_CODE, stdoutText(), `${stderrText()}\n${error.message}`),
          );
        });

        child.on('close', (code, signal) => {
          clearTimeout(timer);
          resolvePromise(
            signal === null
              ? settle(code !== null && code >= 0 ? code : 1, stdoutText(), stderrText())
              : settle(
                  SIGNAL_EXIT_CODE_BASE + constants.signals[signal],
                  stdoutText(),
                  `${stderrText()}\nProcess terminated by signal ${signal}`,
                ),
          );
        });
      },
      (errorMessage) => {
        resolvePromise(settle(SPAWN_FAILURE_EXIT_CODE, '', errorMessage));
      },
    );
  });

  return ResultAsync.fromSafePromise(promise).andThen((result) => result);
};
