import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Result, ResultAsync } from 'neverthrow';
import {
  CheckNameSchema,
  CheckResultSchema,
  CommandArgSchema,
  CommandNameSchema,
  DirectoryPathSchema,
  DurationMsSchema,
  ExecParamsSchema,
  ExitCodeSchema,
  ProcessOutputSchema,
  type CheckResult,
  type CommandName,
  type ExecParams,
} from './runner.type.js';

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const spawnChild = Result.fromThrowable(
  (command: string, args: readonly string[], cwd: string) =>
    spawn(command, [...args], {
      cwd,
      env: { ...process.env, FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  (error) => (error instanceof Error ? error.message : String(error)),
);

export const newCheckResult = (params: {
  readonly name: string;
  readonly ok: boolean;
  readonly skipped?: boolean;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}): CheckResult =>
  CheckResultSchema.parse({
    name: CheckNameSchema.parse(params.name),
    ok: params.ok,
    ...(params.skipped !== undefined ? { skipped: params.skipped } : {}),
    durationMs: DurationMsSchema.parse(Math.max(0, Math.trunc(params.durationMs))),
    exitCode: ExitCodeSchema.parse(Math.max(0, Math.trunc(params.exitCode))),
    stdout: ProcessOutputSchema.parse(params.stdout),
    stderr: ProcessOutputSchema.parse(params.stderr),
  });

export const newExecParams = (params: {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}): ExecParams =>
  ExecParamsSchema.parse({
    name: CheckNameSchema.parse(params.name),
    command: CommandNameSchema.parse(params.command),
    args: params.args.map((arg) => CommandArgSchema.parse(arg)),
    cwd: DirectoryPathSchema.parse(params.cwd),
  });

export const resolveBin = (cwd: string, binName: string): CommandName => {
  const candidates = [
    join(cwd, 'node_modules', '.bin', binName),
    join(cliRoot, 'node_modules', '.bin', binName),
    join(cliRoot, '..', '..', 'node_modules', '.bin', binName),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  return CommandNameSchema.parse(found ?? binName);
};

export const runExec = (params: {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}): ResultAsync<CheckResult, never> => {
  const startedAt = Date.now();
  const promise = new Promise<CheckResult>((resolvePromise) => {
    spawnChild(params.command, params.args, params.cwd).match(
      (child) => {
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutChunks.push(chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderrChunks.push(chunk);
        });

        child.on('error', (error) => {
          const stderrText = Buffer.concat(stderrChunks).toString('utf8');
          resolvePromise(
            newCheckResult({
              name: params.name,
              ok: false,
              durationMs: Date.now() - startedAt,
              exitCode: 127,
              stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
              stderr: `${stderrText}\n${error.message}`.trim(),
            }),
          );
        });

        child.on('close', (code) => {
          const exitCode = code !== null && code >= 0 ? code : 1;
          resolvePromise(
            newCheckResult({
              name: params.name,
              ok: exitCode === 0,
              durationMs: Date.now() - startedAt,
              exitCode,
              stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
              stderr: Buffer.concat(stderrChunks).toString('utf8').trim(),
            }),
          );
        });
      },
      (errorMessage) => {
        resolvePromise(
          newCheckResult({
            name: params.name,
            ok: false,
            durationMs: Date.now() - startedAt,
            exitCode: 127,
            stdout: '',
            stderr: errorMessage.trim(),
          }),
        );
      },
    );
  });

  return ResultAsync.fromSafePromise<CheckResult, never>(promise);
};
