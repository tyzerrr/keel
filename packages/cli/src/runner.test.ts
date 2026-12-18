import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveBin, runExec } from './runner.js';
import { CheckResultSchema } from './runner.type.js';

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-runner-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveBin', () => {
  it('対象ディレクトリの node_modules/.bin に存在するバイナリを優先して返す', () => {
    const cwd = createTempDir();
    const binDir = join(cwd, 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, 'custom-tool');
    writeFileSync(binPath, '');

    expect(resolveBin(cwd, 'custom-tool')).toBe(binPath);
  });

  it('いずれの node_modules/.bin にも見つからない場合はバイナリ名をそのまま返す', () => {
    const cwd = createTempDir();

    expect(resolveBin(cwd, 'definitely-missing-keel-tool')).toBe('definitely-missing-keel-tool');
  });
});

describe('runExec', () => {
  it('終了コード 0 のプロセスを実行して標準出力と ok=true を返す', async () => {
    const cwd = createTempDir();

    const result = await runExec({
      name: 'echo-ok',
      command: process.execPath,
      args: ['-e', 'process.stdout.write("hello world\\n")'],
      cwd,
    });

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(CheckResultSchema.safeParse(check).success).toBe(true);
    expect(check.name).toBe('echo-ok');
    expect(check.ok).toBe(true);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toBe('hello world');
    expect(check.stderr).toBe('');
    expect(check.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('非ゼロ終了コードのプロセスを実行して標準エラー出力と ok=false を返す', async () => {
    const cwd = createTempDir();

    const result = await runExec({
      name: 'fail-script',
      command: process.execPath,
      args: ['-e', 'process.stderr.write("something failed\\n"); process.exit(2)'],
      cwd,
    });

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(2);
    expect(check.stderr).toBe('something failed');
  });

  it('起動できないコマンドは reject せず終了コード 127 の失敗結果として返す', async () => {
    const cwd = createTempDir();

    const result = await runExec({
      name: 'missing-command',
      command: join(cwd, 'no-such-binary-for-keel'),
      args: [],
      cwd,
    });

    expect(result.isOk()).toBe(true);
    const check = result._unsafeUnwrap();
    expect(CheckResultSchema.safeParse(check).success).toBe(true);
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(127);
    expect(check.stderr.length).toBeGreaterThan(0);
  });
});
