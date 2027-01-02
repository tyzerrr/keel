import { randomUUID } from 'node:crypto';
import { statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  validateZodSchema,
} from '@keel/runtime';
import { cli, define, isArgsValidationError, isCommandNotFoundError } from 'gunshi';
import { err, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import {
  type CliCommandName,
  type CliErrorReport,
  type CliFailure,
  type CliIo,
  QA_LOCK_WAIT_MAX_SECONDS,
  QaLockWaitSchema,
  type StreamText,
  StreamTextSchema,
} from './cli.type.ts';
import { checkFeatureMap, extractFeatureMap } from './featuremap.ts';
import type { FeatureMapCheckReport } from './featuremap.type.ts';
import { PROJECT_SHAPE_CHECK, runLint } from './lint.ts';
import { runProve } from './prove.ts';
import { parseQaUsageErrorReport, runQa } from './qa.ts';
import {
  type QaExitCode,
  type QaOnNotice,
  type QaRunId,
  QaRunIdSchema,
  type QaRunReport,
} from './qa.type.ts';
import { parseQaReportUsageFailure, runQaReport } from './qa-report-command.ts';
import type { QaReportResult } from './qa-report-command.type.ts';
import { parseQaSeedUsageErrorReport, runQaSeed } from './qa-seed.ts';
import type { QaSeedReport } from './qa-seed.type.ts';
import {
  type CheckResult,
  type DirectoryPath,
  DirectoryPathSchema,
  type DurationMs,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';
import { LINT_CHECK_PREFIX, runVerify } from './verify.ts';
import type { VerifyCheckResult } from './verify.type.ts';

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

const readHomeDirectory = (): Result<DirectoryPath, InternalError> =>
  Result.fromThrowable((): string => homedir(), newInternalError)().andThen((home) =>
    validateZodSchema(DirectoryPathSchema, home).mapErr(newInternalError),
  );

const parseExistingDirectory = (path: string): Result<DirectoryPath, CliFailure> => {
  const failure: CliFailure = {
    kind: 'InvalidArgument',
    message: `--cwd が存在するディレクトリではありません: ${path}`,
  };
  return isDirectory(path)
    .mapErr(() => failure)
    .andThen((directory) =>
      directory ? validateZodSchema(DirectoryPathSchema, path).mapErr(() => failure) : err(failure),
    );
};

const QA_LOCK_WAIT_DESCRIPTION = `他の QA がロックを使っているときに待つ秒数（最大 ${QA_LOCK_WAIT_MAX_SECONDS}。省略時は 0 で、すぐ lane_busy で終わる）`;

const parseQaLockWait = (seconds: string): Result<DurationMs, CliFailure> =>
  validateZodSchema(QaLockWaitSchema, seconds).mapErr(() => ({
    kind: 'InvalidArgument',
    message: `--wait には 0 から ${QA_LOCK_WAIT_MAX_SECONDS} までの整数を秒で指定してください: ${seconds}`,
  }));

const describeCommandError = (
  error: InvalidArgumentError | InternalError,
  internalMessage: string,
): CliFailure =>
  error.kind === 'InvalidArgument'
    ? { kind: 'InvalidArgument', message: error.message }
    : { kind: 'Internal', message: internalMessage };

const newStreamText = (text: string): StreamText => StreamTextSchema.parse(text);

const newExitCode = (code: 0 | 1): ExitCode => ExitCodeSchema.parse(code);

const newQaExitCode = (code: QaExitCode): ExitCode => ExitCodeSchema.parse(code);

const newQaRunId = (): QaRunId => {
  const iso = new Date(Date.now()).toISOString();
  const stamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}_${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  return QaRunIdSchema.parse(`qr_${stamp}_${randomUUID().replaceAll('-', '').slice(0, 8)}`);
};

const newInterruptionFlag = (): {
  readonly isInterrupted: () => boolean;
  readonly dispose: () => void;
} => {
  let interrupted = false;
  const onSignal = (): void => {
    interrupted = true;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return {
    isInterrupted: () => interrupted,
    dispose: () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    },
  };
};

const writeStdout = (io: CliIo, text: string): void => {
  io.stdout(newStreamText(text));
};

const writeStderr = (io: CliIo, text: string): void => {
  io.stderr(newStreamText(text));
};

const writeQaNotice =
  (io: CliIo): QaOnNotice =>
  (message) => {
    writeStderr(io, `${message}\n`);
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
    readonly exitCode: ExitCode;
  },
): void => {
  if (params.json) {
    const report: CliErrorReport = { command: params.command, ok: false, error: params.failure };
    writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
  } else {
    writeStderr(io, `${params.failure.message}\n`);
  }
  io.setExitCode(params.exitCode);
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

const emitQaUsageFailure = (io: CliIo, argv: readonly string[], failure: CliFailure): void => {
  const exitCode = newQaExitCode(2);
  if (!isJsonRequested(argv)) {
    emitFailure(io, { command: 'qa', json: false, failure, exitCode });
    return;
  }
  parseQaUsageErrorReport({
    runId: (io.qa?.newRunId ?? newQaRunId)(),
    message: failure.message,
  }).match(
    (report) => {
      writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
      io.setExitCode(exitCode);
    },
    () => {
      emitFailure(io, { command: 'qa', json: true, failure, exitCode });
    },
  );
};

const emitQaReportResult = (
  io: CliIo,
  params: { readonly json: boolean; readonly result: QaReportResult },
): void => {
  const { json, result } = params;
  if (json) {
    writeStdout(io, `${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok) {
    writeStdout(io, result.markdown);
    if (result.posted !== null) {
      writeStderr(io, `PR #${result.posted.pr} に投稿しました: ${result.posted.url}\n`);
    }
  } else {
    writeStderr(io, `${result.error.code}: ${result.error.message}\n`);
  }
  io.setExitCode(newQaExitCode(result.exitCode));
};

const emitQaReportInternalFailure = (io: CliIo, json: boolean): void => {
  emitFailure(io, {
    command: 'qa',
    json,
    failure: { kind: 'Internal', message: 'qa-report.md を作成できませんでした' },
    exitCode: newQaExitCode(3),
  });
};

const emitQaReportUsageFailure = (
  io: CliIo,
  params: { readonly json: boolean; readonly message: string; readonly cwd: string },
): void => {
  const { json, message, cwd } = params;
  readHomeDirectory()
    .andThen((homeDir) => parseQaReportUsageFailure({ message, cwd, homeDir }))
    .match(
      (result) => {
        emitQaReportResult(io, { json, result });
      },
      () => {
        emitQaReportInternalFailure(io, json);
      },
    );
};

const isQaReportRequested = (argv: readonly string[]): boolean =>
  argv[0] === 'qa' && argv.slice(1).find((arg) => !arg.startsWith('-')) === 'report';

const isQaSeedRequested = (argv: readonly string[]): boolean =>
  argv[0] === 'qa' && argv.slice(1).find((arg) => !arg.startsWith('-')) === 'seed';

const emitQaSeedUsageFailure = (
  io: CliIo,
  params: { readonly json: boolean; readonly message: string; readonly cwd: string },
): void => {
  const exitCode = newQaExitCode(2);
  if (!params.json) {
    emitFailure(io, {
      command: 'qa',
      json: false,
      failure: { kind: 'InvalidArgument', message: params.message },
      exitCode,
    });
    return;
  }
  (io.qaSeed?.homeDir === undefined ? readHomeDirectory() : ok(io.qaSeed.homeDir))
    .andThen((homeDir) =>
      parseQaSeedUsageErrorReport({
        message: params.message,
        cwd: params.cwd,
        homeDir,
      }),
    )
    .match(
      (report) => {
        writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
        io.setExitCode(exitCode);
      },
      () => {
        emitFailure(io, {
          command: 'qa',
          json: true,
          failure: { kind: 'InvalidArgument', message: params.message },
          exitCode,
        });
      },
    );
};

const writeQaSeedHumanReport = (io: CliIo, report: QaSeedReport): void => {
  if (report.ok) {
    writeStdout(
      io,
      `[keel qa seed] PASS scenarios=${report.featureMap.scenarios.length} observations=${report.observations.length} volatiles=${report.volatiles.length}\n`,
    );
    writeStdout(io, '  output: .keel/qa-seed.json\n');
    return;
  }
  writeStdout(io, `[keel qa seed] FAIL exit=${report.exitCode} category=${report.category}\n`);
  writeStderr(
    io,
    `${report.error.phase} ${report.error.code}: ${report.error.message}${report.error.logPath === undefined ? '' : ` (log: ${report.error.logPath})`}\n`,
  );
};

const CHECK_STATUS_LABELS = {
  passed: 'PASS',
  skipped: 'SKIP',
  failed: 'FAIL',
} as const satisfies Readonly<Record<CheckResult['status'], string>>;

const NOTICE_CHECK_NAMES: ReadonlySet<string> = new Set([
  PROJECT_SHAPE_CHECK,
  `${LINT_CHECK_PREFIX}${PROJECT_SHAPE_CHECK}`,
]);

const formatSingleLine = (text: string): string =>
  stripVTControlCharacters(text)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();

const formatNotice = (text: string): string => {
  const [heading = '', ...problems] = text.split('\n').map(formatSingleLine);
  return `${heading} ${problems.join(' / ')}`.trim();
};

const describePassedCheck = (check: { readonly name: string; readonly stdout: string }): string =>
  NOTICE_CHECK_NAMES.has(check.name) ? formatNotice(check.stdout) : '';

const writeHumanReport = (
  io: CliIo,
  title: string,
  ok: boolean,
  checks: readonly (
    | Exclude<CheckResult | VerifyCheckResult, { status: 'skipped' }>
    | (Extract<CheckResult | VerifyCheckResult, { status: 'skipped' }> & {
        readonly reason?: string;
      })
  )[],
): void => {
  writeStdout(io, `[keel ${title}] ${ok ? 'PASS' : 'FAIL'}\n`);
  checks.forEach((check) => {
    const status = CHECK_STATUS_LABELS[check.status];
    const reason = check.status === 'skipped' ? formatSingleLine(check.reason ?? '') : '';
    const detail = check.status === 'passed' ? describePassedCheck(check) : reason;
    writeStdout(
      io,
      `  - ${check.name}: ${status} (${check.durationMs}ms)${detail === '' ? '' : ` ${detail}`}\n`,
    );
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

const writeFeatureMapCheckSummary = (io: CliIo, report: FeatureMapCheckReport): void => {
  writeStdout(io, `[keel featuremap --check] ${report.ok ? 'PASS' : 'FAIL'}\n`);
  report.reasons.forEach((reason) => {
    writeStdout(io, `  - ${reason}\n`);
  });
};

const writeQaHumanReport = (io: CliIo, report: QaRunReport): void => {
  writeStdout(
    io,
    `[keel qa run] ${report.ok ? 'PASS' : 'FAIL'} exit=${report.exitCode} category=${report.category} runId=${report.runId}\n`,
  );
  report.phases.forEach((phase) => {
    writeStdout(io, `  - ${phase.name}: ${phase.ok ? 'PASS' : 'FAIL'} (${phase.durationMs}ms)\n`);
  });
  writeStdout(
    io,
    `  tests: listed=${report.tests.listed} executed=${report.tests.executed} passed=${report.tests.passed} failed=${report.tests.failed} skipped=${report.tests.skipped} pending=${report.tests.pending.join(',') || '-'}\n`,
  );
  report.tests.failures.forEach((failure) => {
    writeStdout(io, `  ✗ ${failure.testId} [${failure.kind}] ${failure.reproduce}\n`);
  });
  if (report.error !== null) {
    writeStderr(
      io,
      `${report.error.phase} ${report.error.code}: ${report.error.message}${report.error.logPath === undefined ? '' : ` (log: ${report.error.logPath})`}\n`,
    );
  }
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
            emitFailure(io, {
              command: 'lint',
              json: ctx.values.json,
              failure,
              exitCode: newExitCode(1),
            });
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
            emitFailure(io, {
              command: 'verify',
              json: ctx.values.json,
              failure,
              exitCode: newExitCode(1),
            });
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
      check: {
        type: 'boolean',
        default: false,
        description:
          '保存済み featuremap.json とのドリフトと診断を検査し、問題があれば終了コード 1 にする',
      },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const outPath = ctx.values.out;
      if (ctx.values.check) {
        parseExistingDirectory(resolve(ctx.values.cwd || defaultCwd))
          .andThen((targetCwd) =>
            checkFeatureMap(targetCwd).mapErr((error) =>
              describeCommandError(error, 'Feature Map の検査に失敗しました'),
            ),
          )
          .match(
            (report) => {
              if (ctx.values.json) {
                writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
              } else {
                writeFeatureMapCheckSummary(io, report);
              }
              setCode(io, report.exitCode);
            },
            (failure) => {
              emitFailure(io, {
                command: 'featuremap',
                json: ctx.values.json,
                failure,
                exitCode: newExitCode(1),
              });
            },
          );
        return;
      }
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
            emitFailure(io, {
              command: 'featuremap',
              json: ctx.values.json,
              failure,
              exitCode: newExitCode(1),
            });
          },
        );
    },
  });

  const qaRunCommand = define({
    name: 'run',
    description:
      'keel_qa 専用 DB・固定 QA ポート・keel 固有 Playwright 設定で QA スイートを実行し keel.qa.run/v1 を出力する',
    args: {
      json: { type: 'boolean', default: false, description: 'keel.qa.run/v1 JSON のみを出力する' },
      'qa-sha': {
        type: 'string',
        default: '',
        description: '凍結済み QA スイートのコミット SHA（改ざんガード (a)〜(d) を有効化）',
      },
      spec: { type: 'string', default: '', description: '実行するスペック (file[:line])' },
      grep: { type: 'string', default: '', description: 'テストタイトルの絞り込みパターン' },
      wait: {
        type: 'string',
        description: QA_LOCK_WAIT_DESCRIPTION,
      },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const unexpectedArgs = [...ctx.positionals.slice(2), ...ctx.rest];
      if (unexpectedArgs.length > 0) {
        emitQaUsageFailure(io, argv, {
          kind: 'InvalidArgument',
          message: `keel qa run は未知の位置引数または "--" 以降の引数を受け付けません: ${unexpectedArgs.join(' ')}`,
        });
        return;
      }
      const lockWait = parseQaLockWait(ctx.values.wait ?? (ctx.explicit.wait ? '' : '0'));
      if (lockWait.isErr()) {
        emitQaUsageFailure(io, argv, lockWait.error);
        return;
      }
      const interruption = newInterruptionFlag();
      return (io.qa?.homeDir === undefined ? readHomeDirectory() : ok(io.qa.homeDir))
        .asyncAndThen((homeDir) =>
          runQa(
            {
              cwd: resolve(ctx.values.cwd || defaultCwd),
              qaSha: ctx.values['qa-sha'],
              spec: ctx.values.spec,
              grep: ctx.values.grep,
            },
            {
              now: () => Date.now(),
              newRunId: newQaRunId,
              env: process.env,
              homeDir,
              exec: io.exec,
              isInterrupted: interruption.isInterrupted,
              onNotice: writeQaNotice(io),
              lockWaitMs: lockWait.value,
              ...io.qa,
            },
          ),
        )
        .match(
          (report) => {
            interruption.dispose();
            if (ctx.values.json) {
              writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
            } else {
              writeQaHumanReport(io, report);
            }
            io.setExitCode(newQaExitCode(report.exitCode));
          },
          (error) => {
            interruption.dispose();
            emitFailure(io, {
              command: 'qa',
              json: ctx.values.json,
              failure: describeCommandError(error, 'keel qa run の実行に失敗しました'),
              exitCode: newQaExitCode(3),
            });
          },
        );
    },
  });

  const qaReportCommand = define({
    name: 'report',
    description:
      'keel qa run の結果を PR コメント用の Markdown に描画し、--post-pr 指定時は証跡を Release に上げてから GitHub の PR に投稿する',
    args: {
      run: {
        type: 'string',
        description: '対象の実行 ID（省略時は report.json を持つ最後の実行）',
      },
      notes: { type: 'string', description: 'QA Agent が書いた判定案の Markdown ファイル' },
      'post-pr': { type: 'string', description: '描画結果をコメントとして投稿する PR 番号' },
      'no-evidence': {
        type: 'boolean',
        default: false,
        description: '証跡を上げずに投稿する（--post-pr と併用。不合格とガード違反の実行だけ）',
      },
      repo: {
        type: 'string',
        description: 'gh に渡すリポジトリ <owner/name>（省略時は gh が cwd から推定）',
      },
      json: {
        type: 'boolean',
        default: false,
        description: 'keel.qa.report/v1 JSON のみを出力する',
      },
      cwd: { type: 'string', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const { json } = ctx.values;
      const readOption = (name: 'cwd' | 'run' | 'notes' | 'post-pr' | 'repo'): string | undefined =>
        ctx.values[name] ?? (ctx.explicit[name] ? '' : undefined);
      const cwd = readOption('cwd') ?? defaultCwd;
      const unexpectedArgs = [...ctx.positionals.slice(2), ...ctx.rest];
      if (unexpectedArgs.length > 0) {
        emitQaReportUsageFailure(io, {
          json,
          message: `keel qa report は未知の位置引数または "--" 以降の引数を受け付けません: ${unexpectedArgs.join(' ')}`,
          cwd,
        });
        return;
      }
      return readHomeDirectory()
        .asyncAndThen((homeDir) =>
          runQaReport(
            {
              cwd,
              run: readOption('run'),
              notes: readOption('notes'),
              postPr: readOption('post-pr'),
              repo: readOption('repo'),
              noEvidence: ctx.values['no-evidence'],
            },
            { exec: io.exec, env: process.env, homeDir },
          ),
        )
        .match(
          (result) => {
            emitQaReportResult(io, { json, result });
          },
          () => {
            emitQaReportInternalFailure(io, json);
          },
        );
    },
  });

  const qaSeedCommand = define({
    name: 'seed',
    description:
      'QA シードの初期状態を公開 GET API の 2 回観測として取得し .keel/qa-seed.json と keel.qa.seed/v1 を出力する',
    args: {
      json: {
        type: 'boolean',
        default: false,
        description: 'keel.qa.seed/v1 JSON のみを出力する',
      },
      wait: {
        type: 'string',
        description: QA_LOCK_WAIT_DESCRIPTION,
      },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const { json } = ctx.values;
      const unexpectedArgs = [...ctx.positionals.slice(2), ...ctx.rest];
      if (unexpectedArgs.length > 0) {
        emitQaSeedUsageFailure(io, {
          json,
          message: `keel qa seed は未知の位置引数または "--" 以降の引数を受け付けません: ${unexpectedArgs.join(' ')}`,
          cwd: defaultCwd,
        });
        return;
      }
      if (ctx.explicit.cwd && ctx.values.cwd.trim().length === 0) {
        emitQaSeedUsageFailure(io, {
          json,
          message: '--cwd に対象プロジェクトのディレクトリを指定してください',
          cwd: defaultCwd,
        });
        return;
      }
      const lockWait = parseQaLockWait(ctx.values.wait ?? (ctx.explicit.wait ? '' : '0'));
      if (lockWait.isErr()) {
        emitQaSeedUsageFailure(io, { json, message: lockWait.error.message, cwd: defaultCwd });
        return;
      }
      const interruption = newInterruptionFlag();
      const homeDirSource =
        io.qaSeed?.homeDir !== undefined
          ? ok(io.qaSeed.homeDir)
          : io.qa?.homeDir !== undefined
            ? ok(io.qa.homeDir)
            : readHomeDirectory();
      return homeDirSource
        .asyncAndThen((homeDir) =>
          runQaSeed(
            { cwd: resolve(ctx.values.cwd || defaultCwd) },
            {
              now: () => Date.now(),
              newRunId: newQaRunId,
              env: process.env,
              homeDir,
              exec: io.exec,
              isInterrupted: interruption.isInterrupted,
              onNotice: writeQaNotice(io),
              lockWaitMs: lockWait.value,
              ...io.qa,
              ...io.qaSeed,
            },
          ),
        )
        .match(
          (report) => {
            interruption.dispose();
            if (json) {
              writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
            } else {
              writeQaSeedHumanReport(io, report);
            }
            io.setExitCode(newQaExitCode(report.exitCode));
          },
          (error) => {
            interruption.dispose();
            emitFailure(io, {
              command: 'qa',
              json,
              failure: describeCommandError(error, 'keel qa seed の実行に失敗しました'),
              exitCode: newQaExitCode(3),
            });
          },
        );
    },
  });

  const proveCommand = define({
    name: 'prove',
    description: 'Lean 4 ビルド・カーネル公理監査・TypeScript 照合を実行する',
    args: {
      json: { type: 'boolean', default: false, description: 'JSON 形式で結果を出力する' },
      cwd: { type: 'string', default: '', description: '対象プロジェクトのディレクトリ' },
    },
    run: (ctx) => {
      const unexpectedArgs = [...ctx.positionals.slice(1), ...ctx.rest];
      if (unexpectedArgs.length > 0) {
        emitFailure(io, {
          command: 'prove',
          json: ctx.values.json,
          failure: {
            kind: 'InvalidArgument',
            message: `keel prove は未知の位置引数または "--" 以降の引数を受け付けません: ${unexpectedArgs.join(' ')}`,
          },
          exitCode: newExitCode(1),
        });
        return;
      }
      return parseExistingDirectory(resolve(ctx.values.cwd || defaultCwd))
        .asyncAndThen((cwd) =>
          runProve({ cwd }, { exec: io.exec, now: () => Date.now(), ...io.prove }).mapErr((error) =>
            describeCommandError(error, 'keel prove の実行に失敗しました'),
          ),
        )
        .match(
          (report) => {
            if (ctx.values.json) {
              writeStdout(io, `${JSON.stringify(report, null, 2)}\n`);
            } else {
              writeHumanReport(io, 'prove', report.ok, report.checks);
            }
            setCode(io, report.ok ? 0 : 1);
          },
          (failure) => {
            emitFailure(io, {
              command: 'prove',
              json: ctx.values.json,
              failure,
              exitCode: newExitCode(1),
            });
          },
        );
    },
  });

  const qaCommand = define({
    name: 'qa',
    description: '独立 QA ハーネス（keel qa run / keel qa report / keel qa seed）',
    subCommands: { run: qaRunCommand, report: qaReportCommand, seed: qaSeedCommand },
    run: () => {
      writeStdout(
        io,
        'Usage: keel qa run [--json] [--qa-sha <sha>] [--spec <spec>] [--grep <pattern>] [--wait <seconds>] [--cwd <dir>]\n       keel qa report [--run <runId>] [--notes <file>] [--post-pr <number> [--no-evidence]] [--repo <owner/name>] [--json] [--cwd <dir>]\n       keel qa seed [--json] [--wait <seconds>] [--cwd <dir>]\n',
      );
      setCode(io, 0);
    },
  });

  const mainCommand = define({
    name: 'keel',
    description: 'B2B 自律型 AI 開発ガードレールの決定的 CLI',
    run: () => {
      writeStdout(
        io,
        'Usage: keel <lint|verify|featuremap|prove> [options]\n       keel qa run [options]\n       keel qa report [options]\n       keel qa seed [options]\n',
      );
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
        prove: proveCommand,
        qa: qaCommand,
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
      if (isQaReportRequested(argv) && failure.kind === 'InvalidArgument') {
        emitQaReportUsageFailure(io, {
          json: isJsonRequested(argv),
          message: failure.message,
          cwd: defaultCwd,
        });
      } else if (isQaSeedRequested(argv) && failure.kind === 'InvalidArgument') {
        emitQaSeedUsageFailure(io, {
          json: isJsonRequested(argv),
          message: failure.message,
          cwd: defaultCwd,
        });
      } else if (argv[0] === 'qa' && failure.kind === 'InvalidArgument') {
        emitQaUsageFailure(io, argv, failure);
      } else {
        emitFailure(io, {
          command: 'keel',
          json: isJsonRequested(argv),
          failure,
          exitCode: newExitCode(1),
        });
      }
      return okAsync(undefined);
    });
};
