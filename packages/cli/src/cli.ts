import { statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  newInternalError,
  validate,
  type InternalError,
  type InvalidArgumentError,
} from '@keel/runtime';
import { cli, define, isArgsValidationError, isCommandNotFoundError } from 'gunshi';
import { err, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import {
  StreamTextSchema,
  type CliCommandName,
  type CliErrorReport,
  type CliFailure,
  type CliIo,
  type StreamText,
} from './cli.type.js';
import { extractFeatureMap } from './featuremap.js';
import { runLint } from './lint.js';
import {
  DirectoryPathSchema,
  ExitCodeSchema,
  type CheckResult,
  type DirectoryPath,
  type ExitCode,
} from './runner.type.js';
import { runVerify } from './verify.js';

const writeTextFile = Result.fromThrowable(
  (filePath: string, content: string): void => {
    writeFileSync(filePath, content, 'utf8');
  },
  (cause): InternalError => newInternalError(cause),
);

const isDirectory = Result.fromThrowable(
  (path: string): boolean => statSync(path).isDirectory(),
  (cause): InternalError => newInternalError(cause),
);

const parseExistingDirectory = (path: string): Result<DirectoryPath, CliFailure> => {
  const failure: CliFailure = {
    kind: 'InvalidArgument',
    message: `--cwd が存在するディレクトリではありません: ${path}`,
  };
  return isDirectory(path)
    .mapErr(() => failure)
    .andThen((directory) =>
      directory ? validate(DirectoryPathSchema, path).mapErr(() => failure) : err(failure),
    );
};

const describeCommandError = (
  error: InvalidArgumentError | InternalError,
  internalMessage: string,
): CliFailure =>
  error.kind === 'InvalidArgument'
    ? { kind: 'InvalidArgument', message: error.message }
    : { kind: 'Internal', message: internalMessage };

const newStreamText = (text: string): StreamText => StreamTextSchema.parse(text);

const newExitCode = (code: 0 | 1): ExitCode => ExitCodeSchema.parse(code);

const writeStdout = (io: CliIo, text: string): void => {
  io.stdout(newStreamText(text));
};

const writeStderr = (io: CliIo, text: string): void => {
  io.stderr(newStreamText(text));
};

const setCode = (io: CliIo, code: 0 | 1): void => {
  io.setExitCode(newExitCode(code));
};

const emitFailure = (
  io: CliIo,
  params: {
    readonly command: CliCommandName;
    readonly json: boolean;
    readonly failure: CliFailure;
  },
): void => {
  if (params.json) {
    const report: CliErrorReport = { command: params.command, ok: false, error: params.failure };
    writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
  } else {
    writeStderr(io, `${params.failure.message}\n`);
  }
  setCode(io, 1);
};

const collectArgumentMessages = (cause: unknown): readonly string[] => {
  if (isCommandNotFoundError(cause) || isArgsValidationError(cause)) {
    return [cause.message];
  }
  if (cause instanceof AggregateError) {
    const errors: readonly unknown[] = cause.errors;
    return errors.flatMap(collectArgumentMessages);
  }
  return [];
};

const describeCliFailure = (cause: unknown): CliFailure => {
  const messages = collectArgumentMessages(cause);
  return messages.length > 0
    ? { kind: 'InvalidArgument', message: messages.join('\n') }
    : { kind: 'Internal', message: 'keel コマンドの実行に失敗しました' };
};

const isJsonFlag = (arg: string): boolean =>
  arg === '--json' || (arg.startsWith('--json=') && arg !== '--json=false');

const isJsonRequested = (argv: readonly string[]): boolean =>
  argv.some(isJsonFlag) || (argv[0] === 'featuremap' && !argv.includes('--no-json'));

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

export const runCli = (argv: readonly string[], io: CliIo): ResultAsync<void, never> => {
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
      return parseExistingDirectory(resolve(ctx.values.cwd || defaultCwd))
        .asyncAndThen((cwd) =>
          runLint({ cwd, fix: ctx.values.fix }, { exec: io.exec }).mapErr((error) =>
            describeCommandError(error, 'keel lint の実行に失敗しました'),
          ),
        )
        .match(
          (report) => {
            if (ctx.values.json) {
              writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
            } else {
              writeHumanReport(io, 'lint', report.ok, report.checks);
            }
            setCode(io, report.ok ? 0 : 1);
          },
          (failure) => {
            emitFailure(io, { command: 'lint', json: ctx.values.json, failure });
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
      return parseExistingDirectory(resolve(ctx.values.cwd || defaultCwd))
        .asyncAndThen((cwd) =>
          runVerify({ cwd }, { exec: io.exec }).mapErr((error) =>
            describeCommandError(error, 'keel verify の実行に失敗しました'),
          ),
        )
        .match(
          (report) => {
            if (ctx.values.json) {
              writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
            } else {
              writeHumanReport(io, 'verify', report.ok, report.checks);
            }
            setCode(io, report.ok ? 0 : 1);
          },
          (failure) => {
            emitFailure(io, { command: 'verify', json: ctx.values.json, failure });
          },
        );
    },
  });

  const featuremapCommand = define({
    name: 'featuremap',
    description: 'ルート・@keel/ui の testId・Hono OpenAPI から Feature Map JSON を静的抽出する',
    args: {
      json: {
        type: 'boolean',
        default: true,
        negatable: true,
        description: 'JSON 形式で出力する（--no-json で人間向け要約）',
      },
      out: { type: 'string', default: '', description: 'Feature Map JSON の出力先ファイルパス' },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const outPath = ctx.values.out;
      parseExistingDirectory(resolve(ctx.values.cwd || defaultCwd))
        .andThen((targetCwd) =>
          extractFeatureMap(targetCwd)
            .mapErr((error) => describeCommandError(error, 'Feature Map の抽出に失敗しました'))
            .map((map) => ({ map, targetCwd })),
        )
        .andThen(({ map, targetCwd }) => {
          const serialized = `${JSON.stringify(map, null, 2)}\n`;
          const written = outPath
            ? writeTextFile(resolve(targetCwd, outPath), serialized)
            : ok(undefined);
          return written
            .mapErr(
              (): CliFailure => ({
                kind: 'Internal',
                message: 'Feature Map ファイルの書き込みに失敗しました',
              }),
            )
            .map(() => ({ map, serialized }));
        })
        .match(
          ({ map, serialized }) => {
            if (ctx.values.json) {
              writeStdout(io, serialized);
            } else {
              writeStdout(
                io,
                `[keel featuremap] features=${map.features.length} apis=${map.allApis.length}\n`,
              );
            }
            setCode(io, 0);
          },
          (failure) => {
            emitFailure(io, { command: 'featuremap', json: ctx.values.json, failure });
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
      usageSilent: true,
      strict: true,
    }),
    describeCliFailure,
  )
    .map((rendered) => {
      if (typeof rendered === 'string' && rendered.length > 0) {
        writeStdout(io, `${rendered}\n`);
        setCode(io, 0);
      }
    })
    .orElse((failure) => {
      emitFailure(io, { command: 'keel', json: isJsonRequested(argv), failure });
      return okAsync(undefined);
    });
};
