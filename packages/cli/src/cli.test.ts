import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from './cli.js';
import { CliErrorReportSchema, type CliIo } from './cli.type.js';
import { FeatureMapSchema } from './featuremap.type.js';
import { LintReportSchema } from './lint.type.js';
import { QaRunReportSchema } from './qa.type.js';
import {
  CheckResultSchema,
  type CheckResult,
  type ExecParams,
  type ExecRunner,
} from './runner.type.js';
import { VerifyReportSchema } from './verify.type.js';

const newCheckResult = (params: {
  readonly name: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}): CheckResult => CheckResultSchema.parse({ status: params.ok ? 'passed' : 'failed', ...params });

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
    expect(stdout).toContain('Usage: keel <lint|verify|featuremap> [options]');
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
