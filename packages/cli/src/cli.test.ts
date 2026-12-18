import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { FeatureMapSchema } from './featuremap.type.js';
import { LintReportSchema } from './lint.type.js';
import { newCheckResult } from './runner.js';
import type { ExecParams, ExecRunner } from './runner.type.js';
import { VerifyReportSchema } from './verify.type.js';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-cli-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runCli', () => {
  it('lint --json は標準出力に LintReport としてパース可能な純粋な JSON のみを出力し成功時は終了コード 0 を設定する', async () => {
    const cwd = createTempProject();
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

    expect(result.isOk()).toBe(true);
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const parsed = LintReportSchema.safeParse(JSON.parse(stdout));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.command).toBe('lint');
      expect(parsed.data.ok).toBe(true);
      expect(parsed.data.cwd).toBe(cwd);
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

    expect(result.isOk()).toBe(true);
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

    expect(result.isOk()).toBe(true);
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

    expect(result.isOk()).toBe(true);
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

  it('featuremap で keel.config.json が不正な場合は標準エラー出力を出して終了コード 1 を設定する', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'keel.config.json'), '{bad');

    let stdout = '';
    let stderr = '';
    let exitCode = -1;

    const result = await runCli(['featuremap', '--json', '--cwd', cwd], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      setExitCode: (code) => {
        exitCode = code;
      },
    });

    expect(result.isOk()).toBe(true);
    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr.length).toBeGreaterThan(0);
  });

  it('lint で --json を省略すると人間向けレポートを出力する', async () => {
    const cwd = createTempProject();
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

    expect(result.isOk()).toBe(true);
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

    expect(result.isOk()).toBe(true);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Usage: keel <lint|verify|featuremap> [options]');
  });
});
