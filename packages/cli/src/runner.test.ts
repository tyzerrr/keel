import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseExecParams, resolveBin, runExec } from './runner.js';
import {
  CheckResultSchema,
  CommandNameSchema,
  DirectoryPathSchema,
  type ExecParams,
} from './runner.type.js';

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-runner-'));
  tempDirs.push(dir);
  return dir;
};

const execParams = (raw: Parameters<typeof parseExecParams>[0]): ExecParams =>
  parseExecParams(raw)._unsafeUnwrap();

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.KEEL_RUNNER_SECRET_FOR_TEST;
});

describe('parseExecParams', () => {
  it('妥当な入力をブランド済みの ExecParams として返し、timeoutMs の既定値を補う', () => {
    const result = parseExecParams({ name: 'echo', command: 'node', args: ['-v'], cwd: '/tmp' });

    expect(result.isOk()).toBe(true);
    const params = result._unsafeUnwrap();
    expect(params.name).toBe('echo');
    expect(params.timeoutMs).toBe(300_000);
  });

  it('空のチェック名は例外を投げず Result のエラーとして返す', () => {
    const result = parseExecParams({ name: '', command: 'node', args: [], cwd: '/tmp' });

    expect(result.isErr()).toBe(true);
  });

  it('0 以下の timeoutMs は Result のエラーとして返す', () => {
    const result = parseExecParams({
      name: 'echo',
      command: 'node',
      args: [],
      cwd: '/tmp',
      timeoutMs: 0,
    });

    expect(result.isErr()).toBe(true);
  });
});

describe('CheckResultSchema', () => {
  it('status と ok が矛盾する結果を拒否する', () => {
    const parsed = CheckResultSchema.safeParse({
      status: 'failed',
      name: 'x',
      ok: true,
      durationMs: 0,
      exitCode: 1,
      stdout: '',
      stderr: '',
    });

    expect(parsed.success).toBe(false);
  });
});

describe('resolveBin', () => {
  it('対象ディレクトリの node_modules/.bin に存在するバイナリを優先して返す', () => {
    const cwd = createTempDir();
    const binDir = join(cwd, 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, 'custom-tool');
    writeFileSync(binPath, '');

    expect(
      resolveBin(
        DirectoryPathSchema.parse(cwd),
        CommandNameSchema.parse('custom-tool'),
      ),
    ).toBe(binPath);
  });

  it('いずれの node_modules/.bin にも見つからない場合はバイナリ名をそのまま返す', () => {
    const cwd = createTempDir();

    expect(
      resolveBin(
        DirectoryPathSchema.parse(cwd),
        CommandNameSchema.parse('definitely-missing-keel-tool'),
      ),
    ).toBe('definitely-missing-keel-tool');
  });
});

describe('runExec', () => {
  it('終了コード 0 のプロセスを実行して標準出力と ok=true を返す', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'echo-ok',
        command: process.execPath,
        args: ['-e', 'process.stdout.write("hello world\\n")'],
        cwd,
      }),
    );

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(CheckResultSchema.safeParse(check).success).toBe(true);
    expect(check.name).toBe('echo-ok');
    expect(check.status).toBe('passed');
    expect(check.ok).toBe(true);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toBe('hello world');
    expect(check.stderr).toBe('');
    expect(check.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('非ゼロ終了コードのプロセスを実行して標準エラー出力と ok=false を返す', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'fail-script',
        command: process.execPath,
        args: ['-e', 'process.stderr.write("something failed\\n"); process.exit(2)'],
        cwd,
      }),
    );

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(check.status).toBe('failed');
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(2);
    expect(check.stderr).toBe('something failed');
  });

  it('起動できないコマンドは reject せず終了コード 127 の失敗結果として返す', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'missing-command',
        command: join(cwd, 'no-such-binary-for-keel'),
        args: [],
        cwd,
      }),
    );

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(CheckResultSchema.safeParse(check).success).toBe(true);
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(127);
    expect(check.stderr.length).toBeGreaterThan(0);
  });

  it('timeoutMs を超えたプロセスは停止して終了コード 124 の失敗結果として返す', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'hang',
        command: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 30000)'],
        cwd,
        timeoutMs: 100,
      }),
    );

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(124);
    expect(check.stderr).toContain('100');
  });

  it('シグナルで終了したプロセスはシグナル名を stderr に残して失敗結果として返す', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'killed',
        command: process.execPath,
        args: ['-e', 'process.kill(process.pid, "SIGKILL")'],
        cwd,
      }),
    );

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(137);
    expect(check.stderr).toContain('SIGKILL');
  });

  it('許可されていない環境変数を子プロセスへ渡さず CI=1 を設定する', async () => {
    const cwd = createTempDir();
    process.env.KEEL_RUNNER_SECRET_FOR_TEST = 'leaked';

    const result = await runExec(
      execParams({
        name: 'env',
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify([process.env.KEEL_RUNNER_SECRET_FOR_TEST ?? null, process.env.CI ?? null]))',
        ],
        cwd,
      }),
    );

    expect(result.isOk()).toBe(true);
    expect(JSON.parse(result._unsafeUnwrap().stdout)).toEqual([null, '1']);
  });
});
