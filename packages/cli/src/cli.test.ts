import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { ok, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from './cli.ts';
import { CliErrorReportSchema, type CliIo } from './cli.type.ts';
import { FeatureMapSchema } from './featuremap.type.ts';
import {
  buildFormalConformanceSuite,
  evaluateTypeScriptConformanceSuite,
} from './formal-conformance.ts';
import { LintReportSchema } from './lint.type.ts';
import { ProveReportSchema } from './prove.type.ts';
import {
  ProcessIdSchema,
  QaHttpStatusSchema,
  QaRunIdSchema,
  QaRunReportSchema,
} from './qa.type.ts';
import { QaReportResultSchema } from './qa-report-command.type.ts';
import {
  QA_SEED_SCHEMA_VERSION,
  type QaSeedDeps,
  QaSeedReportSchema,
  QaSeedResponseBodyTextSchema,
} from './qa-seed.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';
import { createFakeGitHub } from './testing/qa-gh-fake.ts';
import { type SkipReason, SkipReasonSchema, VerifyReportSchema } from './verify.type.ts';

const newCheckResult = (params: {
  readonly name: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}): CheckResult => CheckResultSchema.parse({ status: params.ok ? 'passed' : 'failed', ...params });

type SkipDetail = {
  readonly reason: SkipReason;
  readonly basis: 'keel-itself' | 'declared' | 'unused';
};

const newSkippedCheckResult = (name: string, reason: string): CheckResult => {
  const detail: SkipDetail = { reason: SkipReasonSchema.parse(reason), basis: 'keel-itself' };
  const check = CheckResultSchema.parse({
    status: 'skipped',
    ok: true,
    skipped: true,
    name,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
    ...detail,
  });
  return { ...check, ...detail };
};

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-cli-'));
  tempDirs.push(dir);
  return dir;
};

const createLintProject = (): string => {
  const dir = createTempProject();
  writeFileSync(join(dir, 'biome.json'), '{}');
  writeFileSync(join(dir, 'oxlint.json'), '{}');
  writeFileSync(join(dir, 'eslint.config.mjs'), 'export default [];');
  writeFileSync(join(dir, '.dependency-cruiser.cjs'), 'module.exports = {};');
  writeFileSync(join(dir, '.ls-lint.yml'), 'ls: {}');
  mkdirSync(join(dir, 'packages'), { recursive: true });
  return dir;
};

const createShapedProject = (): string => {
  const dir = createLintProject();
  writeFileSync(join(dir, 'keel.config.json'), '{}');
  mkdirSync(join(dir, 'apps', 'api'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'web'));
  return dir;
};

const createCapturingIo = (
  exec?: ExecRunner,
): {
  readonly io: CliIo;
  readonly read: () => { stdout: string; stderr: string; exitCode: number };
} => {
  let stdout = '';
  let stderr = '';
  let exitCode = -1;
  return {
    io: {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      ...(exec === undefined ? {} : { exec }),
    },
    read: () => ({ stdout, stderr, exitCode }),
  };
};

const passingExec: ExecRunner = (params) =>
  okAsync(
    newCheckResult({
      name: params.name,
      ok: true,
      durationMs: 1,
      exitCode: 0,
      stdout: '',
      stderr: '',
    }),
  );

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runCli', () => {
  it('lint --json は標準出力に LintReport としてパース可能な純粋な JSON のみを出力し成功時は終了コード 0 を設定する', async () => {
    const cwd = createLintProject();
    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 3,
          exitCode: 0,
          stdout: '',
          stderr: '',
        }),
      );
    };

    let stdout = '';
    let stderr = '';
    let exitCode = -1;

    const result = await runCli(['lint', '--json', '--fix', '--cwd', cwd], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      exec: fakeExec,
    });

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const parsed = LintReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('lint');
      expect(parsed.data.ok).toBe(true);
      expect(stdout).not.toContain(cwd);
    }
    expect(calls[0]?.args).toEqual(['format', '--write', '.']);
  });

  it('lint で失敗チェックがある場合は終了コード 1 を設定する', async () => {
    const cwd = createTempProject();
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: false,
          durationMs: 2,
          exitCode: 1,
          stdout: '',
          stderr: 'format mismatch',
        }),
      );

    let stdout = '';
    let exitCode = -1;

    const result = await runCli(['lint', '--json', '--cwd', cwd], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: () => {},
      setExitCode: (code) => {
        exitCode = code;
      },
      exec: fakeExec,
    });

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(exitCode).toBe(1);
    const parsed = LintReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.ok).toBe(false);
    }
  });

  it('verify --json は標準出力に VerifyReport の純粋な JSON のみを出力し失敗時に終了コード 1 を設定する', async () => {
    const cwd = createTempProject();
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: params.name !== 'typecheck',
          durationMs: 4,
          exitCode: params.name === 'typecheck' ? 1 : 0,
          stdout: '',
          stderr: params.name === 'typecheck' ? 'TS2322' : '',
        }),
      );

    let stdout = '';
    let stderr = '';
    let exitCode = -1;

    const result = await runCli(['verify', '--json', '--cwd', cwd], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      exec: fakeExec,
    });

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(exitCode).toBe(1);
    expect(stderr).toBe('');
    const parsed = VerifyReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('verify');
      expect(parsed.data.ok).toBe(false);
      expect(parsed.data.checks.some((c) => c.name === 'lint:biome')).toBe(true);
    }
  });

  it('featuremap --json --out は FeatureMap JSON を標準出力とファイルへ出力する', async () => {
    const cwd = createTempProject();
    mkdirSync(join(cwd, 'apps/web/src/routes'), { recursive: true });
    writeFileSync(
      join(cwd, 'apps/web/src/routes/invoices.tsx'),
      `
export const Route = createFileRoute('/invoices')({
  staticData: {
    featureId: 'invoice.list',
    title: '請求書一覧',
    allowedRoles: ['admin'],
    seedScenario: 'default',
  },
});
`,
    );

    let stdout = '';
    let stderr = '';
    let exitCode = -1;

    const result = await runCli(
      ['featuremap', '--json', '--out', 'featuremap.json', '--cwd', cwd],
      {
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        setExitCode: (code) => {
          exitCode = code;
        },
      },
    );

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const parsed = FeatureMapSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.schemaVersion).toBe(1);
      expect(parsed.data.features).toHaveLength(1);
    }

    const written = readFileSync(join(cwd, 'featuremap.json'), 'utf8');
    expect(FeatureMapSchema.safeParse(JSON.parse(written)).success).toBe(true);
  });

  it('featuremap --json で keel.config.json が不正な場合は標準出力に CliErrorReport の JSON を出力し終了コード 1 を設定する', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'keel.config.json'), '{bad');
    const { io, read } = createCapturingIo();

    const result = await runCli(['featuremap', '--json', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stderr).toBe('');
    const parsed = CliErrorReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('featuremap');
      expect(parsed.data.ok).toBe(false);
      expect(parsed.data.error.kind).toBe('InvalidArgument');
    }
  });

  it('featuremap --json で --out の書き込みに失敗した場合は標準出力に CliErrorReport の JSON を出力し終了コード 1 を設定する', async () => {
    const cwd = createTempProject();
    const { io, read } = createCapturingIo();

    const result = await runCli(
      ['featuremap', '--json', '--out', 'missing-dir/featuremap.json', '--cwd', cwd],
      io,
    );

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stderr).toBe('');
    const parsed = CliErrorReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('featuremap');
      expect(parsed.data.error.kind).toBe('Internal');
    }
  });

  it('featuremap --no-json は人間向けの要約を出力する', async () => {
    const cwd = createTempProject();
    const { io, read } = createCapturingIo();

    const result = await runCli(['featuremap', '--no-json', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stdout).toBe('[keel featuremap] features=0 apis=0\n');
  });

  it('featuremap --no-json で keel.config.json が不正な場合は標準エラー出力にメッセージを出し標準出力は空にする', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'keel.config.json'), '{bad');
    const { io, read } = createCapturingIo();

    const result = await runCli(['featuremap', '--no-json', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr.length).toBeGreaterThan(0);
  });

  it.each([
    { label: '未知のサブコマンド', argv: ['unknown', '--json'] },
    { label: '未知のフラグ', argv: ['lint', '--json', '--fxi'] },
    { label: '値のない文字列フラグ', argv: ['lint', '--json', '--cwd'] },
    { label: 'featuremap の未知のフラグ', argv: ['featuremap', '--otu', 'out.json'] },
    { label: 'prove の未知のフラグ', argv: ['prove', '--json', '--unknown-flag'] },
    { label: '--json=true 形式での未知のフラグ', argv: ['lint', '--json=true', '--fxi'] },
  ])(
    '$label は process.stdout へ直接出力せず CliErrorReport の JSON と終了コード 1 を返す',
    async ({ argv }) => {
      const rawStdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const rawLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const calls: ExecParams[] = [];
      const { io, read } = createCapturingIo((params) => {
        calls.push(params);
        return passingExec(params);
      });

      const result = await runCli(argv, io);

      expect(rawStdout).not.toHaveBeenCalled();
      expect(rawLog).not.toHaveBeenCalled();
      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(calls).toHaveLength(0);
      const { stdout, stderr, exitCode } = read();
      expect(exitCode).toBe(1);
      expect(stderr).toBe('');
      const parsed = CliErrorReportSchema.safeParse(JSON.parse(stdout));
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.ok).toBe(false);
        expect(parsed.data.error.kind).toBe('InvalidArgument');
        expect(parsed.data.error.message.length).toBeGreaterThan(0);
      }
    },
  );

  it.each([
    { command: 'lint', target: 'missing' },
    { command: 'verify', target: 'missing' },
    { command: 'featuremap', target: 'missing' },
    { command: 'featuremap', target: 'file' },
    { command: 'prove', target: 'missing' },
  ])(
    '$command --json で --cwd が存在するディレクトリでない($target)場合は CliErrorReport の InvalidArgument と終了コード 1 を返す',
    async ({ command, target }) => {
      const base = createTempProject();
      const filePath = join(base, 'not-a-dir.txt');
      writeFileSync(filePath, '');
      const cwd = target === 'file' ? filePath : join(base, 'nonexistent');
      const calls: ExecParams[] = [];
      const { io, read } = createCapturingIo((params) => {
        calls.push(params);
        return passingExec(params);
      });

      const result = await runCli([command, '--json', '--cwd', cwd], io);

      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(calls).toHaveLength(0);
      const { stdout, stderr, exitCode } = read();
      expect(exitCode).toBe(1);
      expect(stderr).toBe('');
      const parsed = CliErrorReportSchema.safeParse(JSON.parse(stdout));
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.command).toBe(command);
        expect(parsed.data.error.kind).toBe('InvalidArgument');
        expect(parsed.data.error.message).toContain(cwd);
      }
    },
  );

  it('--json を指定しない引数エラーは標準エラー出力にメッセージを出し終了コード 1 を設定する', async () => {
    const rawStdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const { io, read } = createCapturingIo();

    const result = await runCli(['unknown'], io);

    expect(rawStdout).not.toHaveBeenCalled();
    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('unknown');
  });

  it.each([
    { argv: ['--help'], expected: 'USAGE:' },
    { argv: ['lint', '--help'], expected: 'keel lint' },
    { argv: ['--version'], expected: '0.1.0' },
  ])(
    '$argv は process.stdout ではなく io.stdout に出力し終了コード 0 を設定する',
    async ({ argv, expected }) => {
      const rawStdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const rawLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { io, read } = createCapturingIo();

      const result = await runCli(argv, io);

      expect(rawStdout).not.toHaveBeenCalled();
      expect(rawLog).not.toHaveBeenCalled();
      expect(result._unsafeUnwrap()).toBeUndefined();
      const { stdout, exitCode } = read();
      expect(exitCode).toBe(0);
      expect(stdout).toContain(expected);
    },
  );

  it('lint で --json を省略すると人間向けレポートを出力する', async () => {
    const cwd = createLintProject();
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: params.name !== 'oxlint',
          durationMs: 7,
          exitCode: params.name === 'oxlint' ? 1 : 0,
          stdout: params.name === 'oxlint' ? 'oxlint stdout' : '',
          stderr: params.name === 'oxlint' ? 'oxlint stderr' : '',
        }),
      );

    let stdout = '';
    let stderr = '';
    let exitCode = -1;

    const result = await runCli(['lint', '--cwd', cwd], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      exec: fakeExec,
    });

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(exitCode).toBe(1);
    expect(stdout).toContain('[keel lint] FAIL');
    expect(stdout).toContain('biome: PASS');
    expect(stdout).toContain('oxlint: FAIL');
    expect(stdout).toContain('oxlint stdout');
    expect(stderr).toContain('oxlint stderr');
  });

  it('lint で skipped のチェックが含まれると人間向けレポートでその行を SKIP と理由、passed の行を PASS と表示する', async () => {
    const cwd = createLintProject();
    const { io, read } = createCapturingIo((params) =>
      okAsync(
        params.name === 'ls-lint'
          ? newSkippedCheckResult(params.name, 'keel 自身のため対象外です')
          : newCheckResult({
              name: params.name,
              ok: true,
              durationMs: 3,
              exitCode: 0,
              stdout: '',
              stderr: '',
            }),
      ),
    );

    const result = await runCli(['lint', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('[keel lint] PASS\n');
    expect(stdout).toContain('  - biome: PASS (3ms)\n');
    expect(stdout).toContain('  - ls-lint: SKIP (0ms) keel 自身のため対象外です\n');
    expect(stdout).not.toContain('ls-lint: PASS');
  });

  it.each([
    {
      context: '改行を含む',
      reason: '1 行目\r\n2 行目\n\n3 行目\u20284 行目',
      line: '  - ls-lint: SKIP (0ms) 1 行目 2 行目 3 行目 4 行目\n',
    },
    {
      context: '色付けや制御文字を含む',
      reason: '\u001b[31m対象\u001b[0m外\u0007です\u009b\t(理由)',
      line: '  - ls-lint: SKIP (0ms) 対象外 です (理由)\n',
    },
    {
      context: '前後に空白や改行のある',
      reason: ' 対象外です\n',
      line: '  - ls-lint: SKIP (0ms) 対象外です\n',
    },
    {
      context: '色付けの制御文字列だけの',
      reason: '\u001b[0m',
      line: '  - ls-lint: SKIP (0ms)\n',
    },
  ])('$context 理由でも SKIP の行を 1 行で表示する', async ({ reason, line }) => {
    const cwd = createLintProject();
    const { io, read } = createCapturingIo((params) =>
      params.name === 'ls-lint'
        ? okAsync(newSkippedCheckResult(params.name, reason))
        : passingExec(params),
    );

    const result = await runCli(['lint', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout.endsWith(`\n${line}`)).toBe(true);
  });

  it.each([
    { status: 'passed', passed: true, exitCode: 0, line: '  - ls-lint: PASS (3ms)\n' },
    { status: 'failed', passed: false, exitCode: 1, line: '  - ls-lint: FAIL (3ms)\n' },
  ])(
    '$status の結果に reason が付いていても行に理由を表示しない',
    async ({ passed, exitCode, line }) => {
      const cwd = createLintProject();
      const extra = { reason: SkipReasonSchema.parse('表示しない理由') };
      const { io, read } = createCapturingIo((params) =>
        params.name === 'ls-lint'
          ? okAsync({
              ...newCheckResult({
                name: params.name,
                ok: passed,
                durationMs: 3,
                exitCode,
                stdout: '',
                stderr: '',
              }),
              ...extra,
            })
          : passingExec(params),
      );

      const result = await runCli(['lint', '--cwd', cwd], io);

      expect(result._unsafeUnwrap()).toBeUndefined();
      const output = read();
      expect(output.exitCode).toBe(exitCode);
      expect(output.stderr).toBe('');
      expect(output.stdout.endsWith(`\n${line}`)).toBe(true);
    },
  );

  it('verify で --json を省略すると人間向けレポートで passed・skipped・failed をそれぞれ PASS・SKIP と理由・FAIL と表示する', async () => {
    const cwd = createLintProject();
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc', test: 'vitest' } }),
    );
    const { io, read } = createCapturingIo((params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: params.name !== 'test',
          durationMs: 4,
          exitCode: params.name === 'test' ? 1 : 0,
          stdout: '',
          stderr: params.name === 'test' ? 'test failed' : '',
        }),
      ),
    );

    const result = await runCli(['verify', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stdout).toContain('[keel verify] FAIL\n');
    expect(stdout).toContain('  - typecheck: PASS (4ms)\n');
    expect(stdout).toContain(
      '  - openapi: SKIP (0ms) apps/api ディレクトリが存在しないため対象外です\n',
    );
    expect(stdout).toContain('  - test: FAIL (4ms)\n');
    expect(stderr).toContain('test failed');
  });

  it.each([
    { command: 'lint', name: 'project-shape' },
    { command: 'verify', name: 'lint:project-shape' },
  ])(
    '$command で --json を省略すると $name の予告を PASS の行に 1 行で表示する',
    async ({ command, name }) => {
      const cwd = createShapedProject();
      mkdirSync(join(cwd, 'services'));
      writeFileSync(join(cwd, 'services', 'a.ts'), 'export {};\n');
      mkdirSync(join(cwd, 'to\n\u0007ols'));
      writeFileSync(join(cwd, 'to\n\u0007ols', 'b.ts'), 'export {};\n');
      const { io, read } = createCapturingIo(passingExec);

      const result = await runCli([command, '--cwd', cwd], io);

      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(read().stdout.split('\n')).toContain(
        `  - ${name}: PASS (0ms) 次の minor から失敗になります: services: ここにソースは置けません (services/a.ts)。使える場所: apps, packages, e2e, scripts / to ols: ここにソースは置けません (to ols/b.ts)。使える場所: apps, packages, e2e, scripts`,
      );
    },
  );

  it('予告が無い project-shape と、標準出力のある成功したツールの行には何も足さない', async () => {
    const cwd = createShapedProject();
    const { io, read } = createCapturingIo((params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 1,
          exitCode: 0,
          stdout: 'ツールの出力',
          stderr: '',
        }),
      ),
    );

    const result = await runCli(['lint', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(read()).toEqual({
      stdout: [
        '[keel lint] PASS',
        '  - project-shape: PASS (0ms)',
        '  - biome: PASS (1ms)',
        '  - oxlint: PASS (1ms)',
        '  - eslint: PASS (1ms)',
        '  - dependency-cruiser: PASS (1ms)',
        '  - ls-lint: PASS (1ms)',
        '',
      ].join('\n'),
      stderr: '',
      exitCode: 0,
    });
  });

  it('verify でも、標準出力のある成功した検査の行には何も足さない', async () => {
    const cwd = createShapedProject();
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc', test: 'vitest' } }),
    );
    const { io, read } = createCapturingIo((params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 1,
          exitCode: 0,
          stdout: 'ツールの出力',
          stderr: '',
        }),
      ),
    );

    const result = await runCli(['verify', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(read().stdout.split('\n').slice(0, 10)).toEqual([
      '[keel verify] FAIL',
      '  - typecheck: PASS (1ms)',
      '  - typecheck:keel: SKIP (0ms) apps/*・packages/*・e2e の直下に tsconfig*.json が 1 つも無いため対象外です',
      '  - lint:project-shape: PASS (0ms)',
      '  - lint:biome: PASS (1ms)',
      '  - lint:oxlint: PASS (1ms)',
      '  - lint:eslint: PASS (1ms)',
      '  - lint:dependency-cruiser: PASS (1ms)',
      '  - lint:ls-lint: PASS (1ms)',
      '  - test: PASS (1ms)',
    ]);
  });

  it('予告の各行に残った端末の制御文字と改行を取り除いて 1 行にする', async () => {
    const cwd = createShapedProject();
    const { io, read } = createCapturingIo((params) =>
      params.name === 'ls-lint'
        ? okAsync(
            newCheckResult({
              name: 'project-shape',
              ok: true,
              durationMs: 1,
              exitCode: 0,
              stdout: '\u001b[31m見出し:\u001b[0m\r\n問題\u0007A\t1\n問題\u009b31mB',
              stderr: '',
            }),
          )
        : passingExec(params),
    );

    const result = await runCli(['lint', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(read().stdout.split('\n')).toContain(
      '  - project-shape: PASS (1ms) 見出し: 問題 A 1 / 問題B',
    );
  });

  it.each([
    { command: 'lint', name: 'project-shape' },
    { command: 'verify', name: 'lint:project-shape' },
  ])(
    '$command は、問題が 70 件ある予告でも見出しと省いた件数を残して 4,096 バイト以内の 1 行にする',
    async ({ command, name }) => {
      const cwd = createShapedProject();
      Array.from({ length: 70 }, (_, index) => `misplaced-source-directory-${index}`).forEach(
        (directory) => {
          mkdirSync(join(cwd, directory));
          writeFileSync(join(cwd, directory, 'x.ts'), 'export {};\n');
        },
      );
      const { io, read } = createCapturingIo(passingExec);

      const result = await runCli([command, '--cwd', cwd], io);

      expect(result._unsafeUnwrap()).toBeUndefined();
      const line = read()
        .stdout.split('\n')
        .find((candidate) => candidate.startsWith(`  - ${name}:`));
      expect(line).toMatch(
        /: PASS \(0ms\) 次の minor から失敗になります: misplaced-source-directory-0: .* \/ ほか 57 件は省きました$/u,
      );
      expect(line).not.toContain('[truncated');
      expect(Buffer.byteLength(line ?? '', 'utf8')).toBeLessThanOrEqual(4096);
    },
  );

  it('サブコマンドなしで実行すると使い方を出力して終了コード 0 を設定する', async () => {
    let stdout = '';
    let exitCode = -1;

    const result = await runCli([], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: () => {},
      setExitCode: (code) => {
        exitCode = code;
      },
    });

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Usage: keel <lint|verify|featuremap|prove> [options]');
    expect(stdout).toContain('keel qa report [options]');
  });

  it('prove --json は ProveReport JSON のみを出力し成功時は終了コード 0 を設定する', async () => {
    const cwd = createTempProject();
    mkdirSync(join(cwd, 'formal'), { recursive: true });
    writeFileSync(join(cwd, 'formal', 'lakefile.toml'), 'name = "keel"\n');
    writeFileSync(join(cwd, 'formal', 'ConformanceMain.lean'), 'def main : IO Unit := pure ()\n');

    const auditJson = JSON.stringify({
      ok: true,
      requiredTheorems: 87,
      verifiedTheorems: 87,
      checkedKeelDecls: 1334,
      approvedAxioms: ['propext', 'Classical.choice', 'Quot.sound'],
      duplicateRequiredTheorems: [],
      missingTheorems: [],
      nonTheoremDecls: [],
      unapprovedAxioms: [],
      forbiddenDecls: [],
      unimportedFiles: [],
    });

    const { io, read } = createCapturingIo((params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 5,
          exitCode: 0,
          stdout: params.name === 'formal-audit' ? auditJson : 'Build completed',
          stderr: '',
        }),
      ),
    );

    const result = await runCli(['prove', '--json', '--cwd', cwd], {
      ...io,
      prove: {
        runOracle: () => {
          const suite = buildFormalConformanceSuite();
          const output = evaluateTypeScriptConformanceSuite(suite);
          return okAsync(JSON.stringify({ ok: true, ...output }));
        },
      },
    });

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const parsed = ProveReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('prove');
      expect(parsed.data.ok).toBe(true);
      expect(parsed.data.audit?.verifiedTheorems).toBe(87);
      expect(parsed.data.conformance?.ok).toBe(true);
    }
  });

  it('prove で --json を省略すると人間向けレポートを出力する', async () => {
    const cwd = createTempProject();
    mkdirSync(join(cwd, 'formal'), { recursive: true });
    writeFileSync(join(cwd, 'formal', 'lakefile.toml'), 'name = "keel"\n');

    const auditJson = JSON.stringify({
      ok: true,
      requiredTheorems: 87,
      verifiedTheorems: 87,
      checkedKeelDecls: 1334,
      approvedAxioms: ['propext', 'Classical.choice', 'Quot.sound'],
      duplicateRequiredTheorems: [],
      missingTheorems: [],
      nonTheoremDecls: [],
      unapprovedAxioms: [],
      forbiddenDecls: [],
      unimportedFiles: [],
    });

    const { io, read } = createCapturingIo((params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 4,
          exitCode: 0,
          stdout: params.name === 'formal-audit' ? auditJson : '',
          stderr: '',
        }),
      ),
    );

    const result = await runCli(['prove', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('[keel prove] PASS');
    expect(stdout).toContain('lake-build: PASS');
    expect(stdout).toContain('formal-audit: PASS');
  });

  it('prove --json で formal/ が存在しない場合は CliErrorReport の InvalidArgument と終了コード 1 を返す', async () => {
    const cwd = createTempProject();
    const { io, read } = createCapturingIo();

    const result = await runCli(['prove', '--json', '--cwd', cwd], io);

    expect(result._unsafeUnwrap()).toBeUndefined();
    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stderr).toBe('');
    const parsed = CliErrorReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('prove');
      expect(parsed.data.error.kind).toBe('InvalidArgument');
    }
  });

  it.each([
    {
      label: '余分な位置引数',
      argv: ['prove', '--json', 'unexpected-arg'],
      expectedFragment: 'unexpected-arg',
    },
    {
      label: '-- 以降の引数',
      argv: ['prove', '--json', '--', '--foo'],
      expectedFragment: '--foo',
    },
  ])(
    'prove --json で $label を渡した場合は CliErrorReport の InvalidArgument と終了コード 1 を返し runProve を実行しない',
    async ({ argv, expectedFragment }) => {
      const calls: ExecParams[] = [];
      const { io, read } = createCapturingIo((params) => {
        calls.push(params);
        return passingExec(params);
      });

      const result = await runCli(argv, io);

      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(calls).toHaveLength(0);
      const { stdout, stderr, exitCode } = read();
      expect(exitCode).toBe(1);
      expect(stderr).toBe('');
      const parsed = CliErrorReportSchema.safeParse(JSON.parse(stdout));
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.command).toBe('prove');
        expect(parsed.data.error.kind).toBe('InvalidArgument');
        expect(parsed.data.error.message).toContain(expectedFragment);
      }
    },
  );

  it('qa をサブコマンドなしで実行すると run と report の使い方を出力する', async () => {
    const { io, read } = createCapturingIo();

    await runCli(['qa'], io);

    const { stdout, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      'keel qa run [--json] [--qa-sha <sha>] [--spec <spec>] [--grep <pattern>] [--wait <seconds>] [--cwd <dir>]',
    );
    expect(stdout).toContain(
      'keel qa report [--run <runId>] [--notes <file>] [--post-pr <number> [--no-evidence]] [--repo <owner/name>] [--json] [--cwd <dir>]',
    );
    expect(stdout).toContain('keel qa seed [--json] [--wait <seconds>] [--cwd <dir>]');
  });

  it.each([
    {
      label: '-- 以降に渡された --qa-sha 引数',
      argv: ['qa', 'run', '--json', '--', '--qa-sha', '0123456789abcdef'],
      expectedFragment: '--qa-sha 0123456789abcdef',
    },
    {
      label: '余分な位置引数',
      argv: ['qa', 'run', '--json', 'unexpected-arg'],
      expectedFragment: 'unexpected-arg',
    },
  ])(
    'qa run で $label を渡した場合は usage_error の JSON と終了コード 2 を返し QA を実行しない',
    async ({ argv, expectedFragment }) => {
      const calls: ExecParams[] = [];
      const { io, read } = createCapturingIo((params) => {
        calls.push(params);
        return passingExec(params);
      });

      const result = await runCli(argv, io);

      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(calls).toHaveLength(0);
      const { stdout, stderr, exitCode } = read();
      expect(exitCode).toBe(2);
      expect(stderr).toBe('');
      const parsed = QaRunReportSchema.safeParse(JSON.parse(stdout));
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.ok).toBe(false);
        expect(parsed.data.exitCode).toBe(2);
        expect(parsed.data.category).toBe('usage_error');
        expect(parsed.data.error?.message).toContain(expectedFragment);
      }
    },
  );
});

describe('runCli の qa report', () => {
  const RUN_ID = 'qr_20261229_101500_ab12cd34';
  const SHA = '1111111111111111111111111111111111111111';
  const HEAD_SHA = '3333333333333333333333333333333333333333';
  const COMMENT_URL = 'https://github.com/example/app/pull/53#issuecomment-1';

  const createQaRun = (): string => {
    const cwd = createTempProject();
    const linksDir = join(cwd, '.keel', 'qa-runs');
    const runDir = join(realpathSync(createTempProject()), RUN_ID);
    mkdirSync(linksDir, { recursive: true });
    mkdirSync(runDir);
    symlinkSync(runDir, join(linksDir, RUN_ID), 'dir');
    writeFileSync(
      join(runDir, 'started.json'),
      JSON.stringify({
        schema: 'keel.qa.start/v1',
        runId: RUN_ID,
        startedAt: '2026-12-29T01:15:00.000Z',
        headSha: SHA,
        dirty: false,
        qaSha: SHA,
        spec: null,
        grep: null,
        projectPath: '.',
      }),
    );
    writeFileSync(
      join(runDir, 'report.json'),
      JSON.stringify({
        schema: 'keel.qa.run/v1',
        command: 'keel qa run',
        ok: true,
        exitCode: 0,
        category: 'ok',
        runId: RUN_ID,
        git: { sha: SHA, dirty: false },
        env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
        phases: [],
        guard: {
          ok: true,
          qaSha: SHA,
          protectedDiff: [],
          executedEqualsListed: true,
          allExpectedPassed: true,
          skipped: 0,
        },
        tests: {
          listed: 1,
          executed: 1,
          passed: 1,
          failed: 0,
          skipped: 0,
          failedIds: [],
          pending: [],
          titleWarnings: [],
          failures: [],
          cases: [
            {
              testId: 'QA-a-R01',
              title: '[QA-a-R01] 一覧を見られる',
              featureId: null,
              category: null,
              oracle: null,
              oracleKind: null,
              expectation: null,
              pending: [],
              file: 'e2e/qa/a.qa.spec.ts',
              line: 1,
              status: 'passed',
              durationMs: 1,
            },
          ],
        },
        coverage: {
          status: 'evaluated',
          total: 1,
          covered: [{ id: 'role_allow:GET /api/clients:viewer', testIds: ['QA-a-R01'] }],
          mismatched: [],
          untested: [],
          unreadable: [],
        },
        error: null,
        teardown: { ok: true },
      }),
    );
    writeFileSync(join(cwd, 'notes.md'), 'QA Agent が書いた所見');
    return cwd;
  };

  const githubOutputs = new Map<string, string>([
    [
      'gh pr view',
      JSON.stringify({
        number: 53,
        url: 'https://github.com/example/app/pull/53',
        headRefOid: HEAD_SHA,
      }),
    ],
    ['gh pr comment', COMMENT_URL],
  ]);

  const readCommitIds = ({ args }: ExecParams): string =>
    args
      .filter((arg) => arg.endsWith('^{commit}'))
      .map((arg) => arg.replace('^{commit}', ''))
      .join('\n');

  const githubExec: ExecRunner = (params) =>
    okAsync(
      newCheckResult({
        name: params.name,
        ok: true,
        durationMs: 1,
        exitCode: 0,
        stdout: githubOutputs.get(params.name) ?? readCommitIds(params),
        stderr: '',
      }),
    );

  it('--json なしの標準出力は保存した Markdown 本文と完全に一致する', async () => {
    const cwd = createQaRun();
    const { io, read } = createCapturingIo();

    await runCli(['qa', 'report', '--cwd', cwd, '--notes', 'notes.md'], io);

    const saved = readFileSync(join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md'), 'utf8');
    expect(read()).toEqual({ stdout: saved, stderr: '', exitCode: 0 });
    expect(saved).toContain('QA Agent が書いた所見');
  });

  it('--json の標準出力は keel.qa.report/v1 の JSON だけにする', async () => {
    const { io, read } = createCapturingIo();

    await runCli(['qa', 'report', '--json', '--run', RUN_ID, '--cwd', createQaRun()], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(QaReportResultSchema.parse(JSON.parse(stdout))).toMatchObject({
      ok: true,
      runId: RUN_ID,
      verdict: 'passed',
      posted: null,
    });
  });

  it('--post-pr と --repo を渡すと投稿し、--json なしでは URL を標準エラー出力に書く', async () => {
    const cwd = createQaRun();
    const calls: ExecParams[] = [];
    const github = createFakeGitHub();
    const { io, read } = createCapturingIo((params) => {
      calls.push(params);
      return githubOutputs.has(params.name) || params.name.startsWith('git')
        ? githubExec(params)
        : github.exec(params);
    });

    await runCli(['qa', 'report', '--cwd', cwd, '--post-pr', '53', '--repo', 'example/app'], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stdout.startsWith('<!-- keel-qa ')).toBe(true);
    expect(stdout).not.toContain(COMMENT_URL);
    expect(stderr).toContain(COMMENT_URL);
    expect(stdout).toContain('| 証跡 |');
    expect(github.listCommands()).toContain('release upload');
    expect(calls.at(-1)?.args.slice(0, 7)).toEqual([
      'GH_PAGER=cat',
      'gh',
      'pr',
      'comment',
      '53',
      '--repo',
      'example/app',
    ]);
  });

  it('実行した環境の変数にある秘密を、投稿の結果から伏せる', async () => {
    const secret = 'fake-secret-value';
    vi.stubEnv('KEEL_TEST_API_TOKEN', secret);
    const github = createFakeGitHub();
    const { io, read } = createCapturingIo((params) =>
      params.name === 'gh pr comment'
        ? okAsync(
            newCheckResult({
              name: params.name,
              ok: false,
              durationMs: 1,
              exitCode: 1,
              stdout: '',
              stderr: `rejected ${secret}`,
            }),
          )
        : githubOutputs.has(params.name) || params.name.startsWith('git')
          ? githubExec(params)
          : github.exec(params),
    );

    await runCli(['qa', 'report', '--json', '--cwd', createQaRun(), '--post-pr', '53'], io);
    vi.unstubAllEnvs();

    const { stdout, exitCode } = read();
    expect(exitCode).toBe(3);
    expect(QaReportResultSchema.parse(JSON.parse(stdout))).toMatchObject({
      error: { code: 'post_failed', message: expect.stringContaining('rejected') },
      evidence: { method: 'uploaded' },
    });
    expect(stdout).not.toContain(secret);
  });

  it('失敗時は --json なしなら標準エラー出力だけにメッセージを書き終了コード 2 を設定する', async () => {
    const { io, read } = createCapturingIo();

    await runCli(['qa', 'report', '--cwd', createTempProject()], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('keel qa run');
  });

  it('外部コマンドの失敗は終了コード 3 と post_failed / pr_lookup_failed の JSON を返す', async () => {
    const { io, read } = createCapturingIo((params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: false,
          durationMs: 1,
          exitCode: 4,
          stdout: '',
          stderr: 'gh auth login',
        }),
      ),
    );

    await runCli(['qa', 'report', '--json', '--cwd', createQaRun(), '--post-pr', '53'], io);

    const { stdout, exitCode } = read();
    expect(exitCode).toBe(3);
    expect(QaReportResultSchema.parse(JSON.parse(stdout))).toMatchObject({
      ok: false,
      exitCode: 3,
      runId: RUN_ID,
      error: { code: 'pr_lookup_failed' },
    });
  });

  it.each([
    { label: '未知のオプション', args: ['--unknown'], fragment: 'unknown' },
    { label: '余分な位置引数', args: ['extra'], fragment: 'extra' },
    { label: '-- 以降の引数', args: ['--', '--post-pr', '53'], fragment: '--post-pr 53' },
    { label: '空の --post-pr', args: ['--post-pr', ''], fragment: '--post-pr' },
    { label: '値の無い --post-pr', args: ['--post-pr'], fragment: 'post-pr' },
    { label: '空の --notes', args: ['--notes='], fragment: 'notes' },
    { label: '--post-pr の無い --no-evidence', args: ['--no-evidence'], fragment: '--no-evidence' },
    {
      label: '合格の --no-evidence',
      args: ['--post-pr', '53', '--no-evidence'],
      fragment: '--no-evidence は、不合格',
    },
    { label: '空の --cwd', args: ['--post-pr', '53', '--cwd', ''], fragment: '--cwd' },
    { label: '= の後が空の --cwd', args: ['--post-pr', '53', '--cwd='], fragment: '--cwd' },
    { label: '値の無い --cwd', args: ['--post-pr', '53', '--cwd'], fragment: 'cwd' },
  ])(
    '$label は keel.qa.report/v1 の invalid_options と終了コード 2 を返し外部コマンドを呼ばない',
    async ({ args, fragment }) => {
      const calls: ExecParams[] = [];
      const { io, read } = createCapturingIo((params) => {
        calls.push(params);
        return githubExec(params);
      });

      await runCli(['qa', 'report', '--json', '--cwd', createQaRun(), ...args], io);

      const { stdout, stderr, exitCode } = read();
      expect(exitCode).toBe(2);
      expect(stderr).toBe('');
      const report = QaReportResultSchema.parse(JSON.parse(stdout));
      expect(report.error?.code).toBe('invalid_options');
      expect(report.error?.message).toContain(fragment);
      expect(calls).toHaveLength(0);
    },
  );

  it('--cwd を省略すると io.cwd の実行を描画する', async () => {
    const { io, read } = createCapturingIo();

    await runCli(['qa', 'report', '--json'], {
      ...io,
      cwd: DirectoryPathSchema.parse(createQaRun()),
    });

    const { stdout, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(QaReportResultSchema.parse(JSON.parse(stdout)).runId).toBe(RUN_ID);
  });

  it('引数エラーのメッセージにローカルの絶対パスを残さない', async () => {
    const { io, read } = createCapturingIo();

    await runCli(['qa', 'report', '--json', `${homedir()}/notes.md`], io);

    const { error } = QaReportResultSchema.parse(JSON.parse(read().stdout));
    expect(error?.message).toContain('/notes.md');
    expect(error?.message).not.toContain(homedir());
  });

  it.each([
    {
      label: '--json ありは標準出力の JSON だけ',
      flags: ['--json'],
      parseStdout: (text: string): unknown => CliErrorReportSchema.parse(JSON.parse(text)),
      expected: {
        stdout: {
          command: 'qa',
          ok: false,
          error: { kind: 'Internal', message: 'qa-report.md を作成できませんでした' },
        },
        stderr: '',
      },
    },
    {
      label: '--json なしは標準エラー出力だけ',
      flags: [],
      parseStdout: (text: string): unknown => text,
      expected: {
        stdout: '',
        stderr: expect.stringContaining('qa-report.md を作成できませんでした'),
      },
    },
  ])(
    'qa-report.md を保存できない内部エラーは、$label で知らせて終了コード 3 を設定する',
    async ({ flags, parseStdout, expected }) => {
      const cwd = createQaRun();
      mkdirSync(join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md'));
      const { io, read } = createCapturingIo();

      await runCli(['qa', 'report', ...flags, '--cwd', cwd], io);

      const { stdout, stderr, exitCode } = read();
      expect({ stdout: parseStdout(stdout), stderr, exitCode }).toEqual({
        ...expected,
        exitCode: 3,
      });
    },
  );

  it('--json なしの引数エラーは標準エラー出力にメッセージを書き終了コード 2 を設定する', async () => {
    const { io, read } = createCapturingIo();

    await runCli(['qa', 'report', '--unknown'], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('unknown');
  });
});

describe('テストの実行環境', () => {
  it('homeDir を渡し忘れたテストも、利用者のホームには書かない', () => {
    expect(basename(homedir())).toMatch(/^keel-cli-test-home-/);
    expect(homedir()).not.toBe(userInfo().homedir);
  });
});

describe('runCli の qa seed', () => {
  const RUN_ID = QaRunIdSchema.parse('qr_20261231_100000_abcd1234');

  const createSeedIo = (options?: {
    readonly onGetStatus?: number;
    readonly alivePids?: readonly number[];
  }) => {
    const cwd = createTempProject();
    const homeDir = createTempProject();
    const sleeps: number[] = [];
    let clock = 1_000;
    const spawnedDaemons: { readonly pid: number; exitCode: ExitCode | null }[] = [];
    let nextPid = 9101;
    const qaSeed: QaSeedDeps = {
      now: () => clock,
      newRunId: () => RUN_ID,
      env: { DATABASE_URL: 'postgresql://keel:secret@127.0.0.1:5439/app' },
      homeDir: DirectoryPathSchema.parse(homeDir),
      checkPortAvailable: () => okAsync(true),
      spawnDaemon: (params) => {
        const daemon: { readonly pid: number; exitCode: ExitCode | null } = {
          pid: nextPid++,
          exitCode: null,
        };
        spawnedDaemons.push(daemon);
        return ok({
          name: params.name,
          pid: ProcessIdSchema.parse(daemon.pid),
          logPath: params.logPath,
          exitCode: () => daemon.exitCode,
        });
      },
      probeHealth: () => okAsync({ status: 200, runId: RUN_ID }),
      currentPid: () => ProcessIdSchema.parse(4242),
      isProcessAlive: (pid) => (options?.alivePids ?? []).includes(pid),
      killProcessGroup: (request) => {
        const target = spawnedDaemons.find((daemon) => daemon.pid === request.pgid);
        if (target !== undefined) {
          target.exitCode = ExitCodeSchema.parse(143);
        }
      },
      sleep: (durationMs) => {
        sleeps.push(durationMs);
        clock += durationMs;
        return okAsync(undefined);
      },
      isInterrupted: () => false,
      extractFeatureMap: () =>
        ok(
          FeatureMapSchema.parse({
            schemaVersion: 1,
            roles: ['admin'],
            shell: null,
            features: [
              {
                id: 'settings.view',
                title: '設定',
                route: '/settings',
                allowedRoles: ['admin'],
                deniedRoles: [],
                seedScenario: 'default',
                sourceFile: 'apps/web/src/routes/settings.tsx',
                ui: [],
                apis: [],
                calls: [],
              },
            ],
            allApis: [
              { method: 'GET', path: '/api/settings', roles: ['admin'], feature: 'settings' },
            ],
            diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
          }),
        ),
      httpFetch: (request) => {
        if (request.method === 'POST') {
          return okAsync({
            status: QaHttpStatusSchema.parse(200),
            bodyText: QaSeedResponseBodyTextSchema.parse(
              JSON.stringify({
                schemaVersion: 1,
                scenario: 'default',
                epoch: '2026-01-01T00:00:00Z',
                tenants: {
                  'tenant-a': { tenantId: 't-a', canary: 'canaryaaaa11', users: { admin: 'u-a' } },
                  'tenant-b': { tenantId: 't-b', canary: 'canarybbbb22', users: { admin: 'u-b' } },
                },
                entities: { 'tenant-a': {}, 'tenant-b': {} },
                counts: { 'tenant-a': {}, 'tenant-b': {} },
              }),
            ),
          });
        }
        return okAsync({
          status: QaHttpStatusSchema.parse(options?.onGetStatus ?? 200),
          bodyText: QaSeedResponseBodyTextSchema.parse(JSON.stringify({ pageSize: 20 })),
        });
      },
    };
    const exec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 1,
          exitCode: 0,
          stdout:
            {
              'docker-compose-ps': 'postgres\n',
              'docker-compose-port': '0.0.0.0:5439\n',
              'git-rev-parse': '1111111111111111111111111111111111111111',
            }[String(params.name)] ?? '',
          stderr: '',
        }),
      );
    const { io, read } = createCapturingIo(exec);
    return { cwd, homeDir, sleeps, io: { ...io, qaSeed, qa: qaSeed }, read };
  };

  it('--json は標準出力に JSON.parse 可能な keel.qa.seed/v1 だけを出し .keel/qa-seed.json に同じ内容を書く', async () => {
    const { cwd, io, read } = createSeedIo();

    await runCli(['qa', 'seed', '--json', '--cwd', cwd], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const parsed = QaSeedReportSchema.parse(JSON.parse(stdout));
    expect(parsed.schema).toBe(QA_SEED_SCHEMA_VERSION);
    expect(parsed.ok).toBe(true);
    expect(readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8')).toBe(stdout);
  });

  it.each(['run', 'seed'])(
    'qa %s が死んだ実行のロックを奪ったら、理由を標準エラー出力に書き、標準出力は JSON だけに保つ',
    async (subcommand) => {
      const { cwd, homeDir, io, read } = createSeedIo();
      const locksDir = join(homeDir, '.keel', 'locks');
      mkdirSync(locksDir, { recursive: true });
      writeFileSync(
        join(locksDir, 'port-3101.lock'),
        JSON.stringify({
          pid: 777,
          runId: 'qr_20261231_080000_bbbb2222',
          acquiredAt: '2026-12-31T08:00:00.000Z',
        }),
      );

      await runCli(['qa', subcommand, '--json', '--cwd', cwd], io);

      const { stdout, stderr } = read();
      expect(stderr).toContain('~/.keel/locks/port-3101.lock');
      expect(stderr).toContain('pid=777');
      expect(stderr.endsWith('。その実行が残したプロセスは止めていません\n')).toBe(true);
      expect(stderr.match(/奪いました/g)).toHaveLength(1);
      expect(JSON.parse(stdout)).toMatchObject({ command: `keel qa ${subcommand}` });
    },
  );

  it('奪った後に別の鍵が使用中で止まっても、奪った理由は標準エラー出力に残る', async () => {
    const { cwd, homeDir, io, read } = createSeedIo({ alivePids: [888] });
    const locksDir = join(homeDir, '.keel', 'locks');
    mkdirSync(locksDir, { recursive: true });
    const plant = (name: string, pid: number): void => {
      writeFileSync(
        join(locksDir, name),
        JSON.stringify({
          pid,
          runId: 'qr_20261231_080000_bbbb2222',
          acquiredAt: '2026-12-31T08:00:00.000Z',
        }),
      );
    };
    plant('db-localhost-5439.lock', 777);
    plant('port-3101.lock', 888);

    await runCli(['qa', 'seed', '--json', '--cwd', cwd], io);

    const { stdout, stderr } = read();
    expect(stderr.match(/奪いました/g)).toHaveLength(1);
    expect(stderr).toContain('~/.keel/locks/db-localhost-5439.lock');
    expect(JSON.parse(stdout)).toMatchObject({ error: { code: 'lane_busy' } });
  });

  it('奪う途中で死んだ実行の印が残っていても、標準エラー出力は奪ったロックの 1 行だけになる', async () => {
    const { cwd, homeDir, io, read } = createSeedIo();
    const lockPath = join(homeDir, '.keel', 'locks', 'port-3101.lock');
    const dead = JSON.stringify({
      pid: 777,
      runId: 'qr_20261231_080000_bbbb2222',
      acquiredAt: '2026-12-31T08:00:00.000Z',
    });
    mkdirSync(join(homeDir, '.keel', 'locks'), { recursive: true });
    writeFileSync(lockPath, dead);
    writeFileSync(`${lockPath}.qr_20261231_080000_bbbb2222.reclaim`, dead);

    await runCli(['qa', 'seed', '--json', '--cwd', cwd], io);

    expect(read().stderr.split('\n')).toEqual([
      expect.stringContaining('機械全体のロック ~/.keel/locks/port-3101.lock を奪いました'),
      '',
    ]);
  });

  it.each([
    { subcommand: 'run', wait: ['--wait', '3'], waitedMs: 3_000 },
    { subcommand: 'seed', wait: ['--wait', '3'], waitedMs: 3_000 },
    { subcommand: 'run', wait: [], waitedMs: 0 },
    { subcommand: 'seed', wait: [], waitedMs: 0 },
  ])(
    'qa $subcommand $wait は、使用中のロックを $waitedMs ミリ秒待ってから lane_busy (exit 5) で終わる',
    async ({ subcommand, wait, waitedMs }) => {
      const { cwd, homeDir, sleeps, io, read } = createSeedIo({ alivePids: [777] });
      const locksDir = join(homeDir, '.keel', 'locks');
      mkdirSync(locksDir, { recursive: true });
      writeFileSync(
        join(locksDir, 'port-3101.lock'),
        JSON.stringify({
          pid: 777,
          runId: 'qr_20261231_080000_bbbb2222',
          acquiredAt: '2026-12-31T08:00:00.000Z',
        }),
      );

      await runCli(['qa', subcommand, '--json', '--cwd', cwd, ...wait], io);

      const { stdout, exitCode } = read();
      expect(exitCode).toBe(5);
      expect(JSON.parse(stdout)).toMatchObject({ error: { code: 'lane_busy' } });
      expect(sleeps.reduce((total, duration) => total + duration, 0)).toBe(waitedMs);
    },
  );

  it.each(
    ['run', 'seed'].flatMap((subcommand) =>
      [
        '--wait=',
        '--wait=abc',
        '--wait=-1',
        '--wait=-0',
        '--wait=1.5',
        '--wait=1e3',
        '--wait=86401',
        '--wait=9007199254741',
        '--wait=99999999999999999999999999',
      ].map((wait) => ({ subcommand, wait })),
    ),
  )('qa $subcommand $wait は、QA を始めずに invalid_options (exit 2) を返す', async (params) => {
    const { cwd, homeDir, io, read } = createSeedIo();

    await runCli(['qa', params.subcommand, '--json', '--cwd', cwd, params.wait], io);

    const { stdout, exitCode } = read();
    expect(exitCode).toBe(2);
    expect(JSON.parse(stdout)).toMatchObject({
      command: `keel qa ${params.subcommand}`,
      error: {
        code: 'invalid_options',
        message: expect.stringContaining('--wait には 0 から 86400 までの整数'),
      },
    });
    expect([existsSync(join(cwd, '.keel')), existsSync(join(homeDir, '.keel'))]).toEqual([
      false,
      false,
    ]);
  });

  it.each(['run', 'seed'])(
    'qa %s --wait=86400 は、上限ちょうどなので QA を始める',
    async (subcommand) => {
      const { cwd, io, read } = createSeedIo();

      await runCli(['qa', subcommand, '--json', '--cwd', cwd, '--wait=86400'], io);

      expect(read().stdout).not.toContain('invalid_options');
      expect(existsSync(join(cwd, '.keel'))).toBe(true);
    },
  );

  it.each(['run', 'seed'])('qa %s の --help に、--wait の上限の秒数を出す', async (subcommand) => {
    const { io, read } = createSeedIo();

    await runCli(['qa', subcommand, '--help'], io);

    expect(read().stdout).toContain('86400');
  });

  it('--json なしでは人間向けの要約を出力する', async () => {
    const { cwd, io, read } = createSeedIo();

    await runCli(['qa', 'seed', '--cwd', cwd], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('[keel qa seed] PASS');
    expect(stdout).toContain('.keel/qa-seed.json');
  });

  it('5xx で観測に失敗すると失敗終了コードと ok: false の JSON を出力する', async () => {
    const { cwd, io, read } = createSeedIo({ onGetStatus: 500 });

    await runCli(['qa', 'seed', '--json', '--cwd', cwd], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(1);
    expect(stderr).toBe('');
    expect(QaSeedReportSchema.parse(JSON.parse(stdout))).toMatchObject({
      ok: false,
      exitCode: 1,
      error: { phase: 'OBSERVE', code: 'seed_http_error' },
    });
  });

  it.each([
    { label: '未知のオプション', args: ['--unknown'] },
    { label: '余分な位置引数', args: ['extra'] },
    { label: '-- 以降の引数', args: ['--', '--foo'] },
    { label: '空の --cwd', args: ['--cwd', ''] },
  ])('$label は exit 2 と keel.qa.seed/v1 の invalid_options JSON を返す', async ({ args }) => {
    const calls: ExecParams[] = [];
    const { io, read } = createCapturingIo((params) => {
      calls.push(params);
      return passingExec(params);
    });

    await runCli(['qa', 'seed', '--json', ...args], io);

    const { stdout, stderr, exitCode } = read();
    expect(exitCode).toBe(2);
    expect(stderr).toBe('');
    expect(calls).toHaveLength(0);
    expect(QaSeedReportSchema.parse(JSON.parse(stdout))).toMatchObject({
      ok: false,
      exitCode: 2,
      category: 'usage_error',
      error: { phase: 'PREFLIGHT', code: 'invalid_options' },
    });
  });
});

describe('CliErrorReportSchema', () => {
  it('パース結果のレポートと error を不変オブジェクトとして返す', () => {
    const parsed = CliErrorReportSchema.parse({
      command: 'lint',
      ok: false,
      error: { kind: 'InvalidArgument', message: 'bad flag' },
    });

    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.error)).toBe(true);
  });
});
