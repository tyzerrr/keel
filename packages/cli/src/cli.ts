import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newInternalError, type InternalError } from '@keel/runtime';
import { cli, define } from 'gunshi';
import { Result, ResultAsync } from 'neverthrow';
import { StreamTextSchema, type CliIo } from './cli.type.js';
import { extractFeatureMap } from './featuremap.js';
import { runLint } from './lint.js';
import { ExitCodeSchema, type CheckResult } from './runner.type.js';
import { runVerify } from './verify.js';

const writeTextFile = Result.fromThrowable(
  (filePath: string, content: string): void => {
    writeFileSync(filePath, content, 'utf8');
  },
  (cause): InternalError => newInternalError(cause),
);

const writeStdout = (io: CliIo, text: string): void => {
  io.stdout(StreamTextSchema.parse(text));
};

const writeStderr = (io: CliIo, text: string): void => {
  io.stderr(StreamTextSchema.parse(text));
};

const setCode = (io: CliIo, code: number): void => {
  io.setExitCode(ExitCodeSchema.parse(code));
};

const writeHumanReport = (
  io: CliIo,
  title: string,
  ok: boolean,
  checks: readonly CheckResult[],
): void => {
  writeStdout(io, `[keel ${title}] ${ok ? 'PASS' : 'FAIL'}\n`);
  checks.forEach((check) => {
    const status = check.ok ? 'PASS' : 'FAIL';
    writeStdout(io, `  - ${check.name}: ${status} (${check.durationMs}ms)\n`);
    if (!check.ok) {
      if (check.stdout.length > 0) {
        writeStdout(io, `${check.stdout}\n`);
      }
      if (check.stderr.length > 0) {
        writeStderr(io, `${check.stderr}\n`);
      }
    }
  });
};

export const runCli = (
  argv: readonly string[],
  io: CliIo,
): ResultAsync<void, InternalError> => {
  const defaultCwd = io.cwd ?? process.cwd();

  const lintCommand = define({
    name: 'lint',
    description: 'Biome・oxlint・ESLint・dependency-cruiser・ls-lint を実行する',
    args: {
      fix: { type: 'boolean', default: false, description: '対応ツールで自動整形を実行する' },
      json: { type: 'boolean', default: false, description: 'JSON 形式で結果を出力する' },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const targetCwd = resolve(ctx.values.cwd || defaultCwd);
      return runLint({ cwd: targetCwd, fix: ctx.values.fix }, { exec: io.exec }).match(
        (report) => {
          if (ctx.values.json) {
            writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
          } else {
            writeHumanReport(io, 'lint', report.ok, report.checks);
          }
          setCode(io, report.ok ? 0 : 1);
        },
        () => {
          setCode(io, 1);
        },
      );
    },
  });

  const verifyCommand = define({
    name: 'verify',
    description: '型チェック・keel lint・テスト・OpenAPI 検証を実行する',
    args: {
      json: { type: 'boolean', default: false, description: 'JSON 形式で結果を出力する' },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const targetCwd = resolve(ctx.values.cwd || defaultCwd);
      return runVerify({ cwd: targetCwd }, { exec: io.exec }).match(
        (report) => {
          if (ctx.values.json) {
            writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
          } else {
            writeHumanReport(io, 'verify', report.ok, report.checks);
          }
          setCode(io, report.ok ? 0 : 1);
        },
        () => {
          setCode(io, 1);
        },
      );
    },
  });

  const featuremapCommand = define({
    name: 'featuremap',
    description: 'ルート・@keel/ui の testId・Hono OpenAPI から Feature Map JSON を静的抽出する',
    args: {
      json: { type: 'boolean', default: true, description: 'JSON 形式で出力する' },
      out: { type: 'string', default: '', description: 'Feature Map JSON の出力先ファイルパス' },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const targetCwd = resolve(ctx.values.cwd || defaultCwd);
      extractFeatureMap(targetCwd).match(
        (map) => {
          const serialized = JSON.stringify(map, null, 2);
          if (ctx.values.out) {
            const writeResult = writeTextFile(resolve(targetCwd, ctx.values.out), `${serialized}\n`);
            if (writeResult.isErr()) {
              writeStderr(io, 'Feature Map ファイルの書き込みに失敗しました\n');
              setCode(io, 1);
              return;
            }
          }
          if (ctx.values.json) {
            writeStdout(io, `${serialized}\n`);
          } else {
            writeStdout(
              io,
              `[keel featuremap] features=${map.features.length} apis=${map.allApis.length}\n`,
            );
          }
          setCode(io, 0);
        },
        (error) => {
          const message =
            error.kind === 'InvalidArgument'
              ? error.message
              : 'Feature Map の抽出に失敗しました';
          writeStderr(io, `${message}\n`);
          setCode(io, 1);
        },
      );
    },
  });

  const mainCommand = define({
    name: 'keel',
    description: 'B2B 自律型 AI 開発ガードレールの決定的 CLI',
    run: () => {
      writeStdout(io, 'Usage: keel <lint|verify|featuremap> [options]\n');
      setCode(io, 0);
    },
  });

  return ResultAsync.fromPromise(
    cli([...argv], mainCommand, {
      name: 'keel',
      version: '0.1.0',
      subCommands: {
        lint: lintCommand,
        verify: verifyCommand,
        featuremap: featuremapCommand,
      },
      renderHeader: null,
    }),
    (cause): InternalError => newInternalError(cause),
  ).map(() => undefined);
};
