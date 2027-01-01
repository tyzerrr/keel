import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InternalError } from '@keel/runtime';
import { Result, type ResultAsync } from 'neverthrow';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { parseExecParams, resolveBin, runExec } from './runner.ts';
import {
  CheckResultSchema,
  CommandNameSchema,
  DirectoryPathSchema,
  type CheckResult,
  type ExecParams,
} from './runner.type.ts';

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-runner-'));
  tempDirs.push(dir);
  return dir;
};

const isProcessAlive = (pid: number): boolean =>
  Result.fromThrowable(
    () => process.kill(pid, 0),
    (error) => error,
  )().isOk();

const waitUntilDead = async (pid: number, limitMs: number): Promise<boolean> => {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  return !isProcessAlive(pid);
};

const execParams = (raw: Parameters<typeof parseExecParams>[0]): ExecParams =>
  parseExecParams(raw)._unsafeUnwrap();

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.KEEL_RUNNER_SECRET_FOR_TEST;
  delete process.env.KEEL_RUNNER_OTHER_FOR_TEST;
  vi.unstubAllEnvs();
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

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('0 以下の timeoutMs は Result のエラーとして返す', () => {
    const result = parseExecParams({
      name: 'echo',
      command: 'node',
      args: [],
      cwd: '/tmp',
      timeoutMs: 0,
    });

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it.each(['', 'GH_TOKEN=dummy', '1TOKEN', 'GH TOKEN'])(
    '環境変数名として不正な passEnv "%s" は Result のエラーとして返す',
    (name) => {
      const result = parseExecParams({
        name: 'echo',
        command: 'node',
        args: [],
        cwd: '/tmp',
        passEnv: [name],
      });

      expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    },
  );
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

  it('passed なのに非ゼロの終了コードを持つ結果を拒否する', () => {
    const parsed = CheckResultSchema.safeParse({
      status: 'passed',
      name: 'x',
      ok: true,
      durationMs: 0,
      exitCode: 127,
      stdout: '',
      stderr: '',
    });

    expect(parsed.success).toBe(false);
  });

  const skippedCheck = {
    status: 'skipped',
    name: 'x',
    ok: true,
    skipped: true,
    reason: 'keel 自身のため対象外です',
    basis: 'keel-itself',
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  };

  it.each(['keel-itself', 'declared', 'unused'])(
    '理由と根拠 %s を持つ skipped を、どちらも落とさずに受け入れる',
    (basis) => {
      expect(CheckResultSchema.parse({ ...skippedCheck, basis })).toEqual({
        ...skippedCheck,
        basis,
      });
    },
  );

  it('前後に空白や改行のある理由を、削らずに受け入れる', () => {
    const reason = ' 対象外です\n';

    expect(CheckResultSchema.parse({ ...skippedCheck, reason })).toEqual({
      ...skippedCheck,
      reason,
    });
  });

  it.each([
    ['非ゼロの終了コードを持つ', { exitCode: 1 }],
    ['理由が無い', { reason: undefined }],
    ['理由が空の', { reason: '' }],
    ['理由が空白だけの', { reason: ' \u3000' }],
    ['理由が改行とタブだけの', { reason: '\r\n\t\u2028' }],
    ['理由が制御文字だけの', { reason: '\u0007\u009b' }],
    ['根拠が無い', { basis: undefined }],
    ['根拠が 3 つのどれでもない', { basis: 'apps/api が無い' }],
  ])('%s skipped を拒否する', (_label, override) => {
    expect(CheckResultSchema.safeParse({ ...skippedCheck, ...override }).success).toBe(false);
  });

  it('failed なのに終了コード 0 を持つ結果を拒否する', () => {
    const parsed = CheckResultSchema.safeParse({
      status: 'failed',
      name: 'x',
      ok: false,
      durationMs: 0,
      exitCode: 0,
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

    expect(resolveBin(DirectoryPathSchema.parse(cwd), CommandNameSchema.parse('custom-tool'))).toBe(
      binPath,
    );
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

  it('stdin を渡すと標準入力に書いて閉じ、渡さなければ何も読めない', async () => {
    const cwd = createTempDir();
    const echo = {
      name: 'echo-stdin',
      command: process.execPath,
      args: ['-e', 'process.stdin.pipe(process.stdout)'],
      cwd,
    };

    const written = await runExec(execParams({ ...echo, stdin: '1 行目\n2 行目' }));
    expect(written._unsafeUnwrap()).toMatchObject({ ok: true, stdout: '1 行目\n2 行目' });
    const silent = await runExec(execParams(echo));
    expect(silent._unsafeUnwrap()).toMatchObject({ ok: true, stdout: '' });
  });

  it('標準入力を読まずに終わるプロセスへ大きな stdin を渡しても、終了コードを返す', async () => {
    const result = await runExec(
      execParams({
        name: 'ignore-stdin',
        command: process.execPath,
        args: ['-e', 'process.exit(7)'],
        cwd: createTempDir(),
        stdin: 'x'.repeat(4_000_000),
      }),
    );

    expect(result._unsafeUnwrap()).toMatchObject({ ok: false, exitCode: 7 });
  });

  it('stdoutEncoding が latin1 なら、UTF-8 として読めないバイトも失わずに返す', async () => {
    const bytes = [0x41, 0xff, 0x00, 0x90, 0xbf, 0x42];
    const params = {
      name: 'raw-bytes',
      command: process.execPath,
      args: ['-e', `process.stdout.write(Buffer.from([${bytes.join(',')}]))`],
      cwd: createTempDir(),
    };

    const raw = (
      await runExec(execParams({ ...params, stdoutEncoding: 'latin1' }))
    )._unsafeUnwrap();
    expect([...Buffer.from(raw.stdout, 'latin1')]).toEqual(bytes);
    const text = (await runExec(execParams(params)))._unsafeUnwrap();
    expect(text.stdout).toContain('\ufffd');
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

  it.each([
    {
      label: '指定した名前だけを渡す',
      passEnv: ['KEEL_RUNNER_SECRET_FOR_TEST'],
      expected: ['dummy-a'],
    },
    {
      label: '親に無い名前は無視し、ある名前だけを渡す',
      passEnv: ['KEEL_RUNNER_MISSING_FOR_TEST', 'KEEL_RUNNER_OTHER_FOR_TEST'],
      expected: ['dummy-b'],
    },
    { label: '空の指定では何も渡さない', passEnv: [], expected: [] },
    { label: '未指定では何も渡さない', passEnv: undefined, expected: [] },
  ])('passEnv: $label', async ({ passEnv, expected }) => {
    process.env.KEEL_RUNNER_SECRET_FOR_TEST = 'dummy-a';
    process.env.KEEL_RUNNER_OTHER_FOR_TEST = 'dummy-b';

    const result = await runExec(
      execParams({
        name: 'env',
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify(Object.entries(process.env).filter(([key]) => key.startsWith("KEEL_RUNNER_")).map(([, value]) => value)))',
        ],
        cwd: createTempDir(),
        passEnv,
      }),
    );

    expect(JSON.parse(result._unsafeUnwrap().stdout)).toEqual(expected);
  });

  it('passEnv に Object.prototype のプロパティ名を指定しても、親に無ければ子プロセスへ渡さない', async () => {
    const names = ['toString', 'constructor', 'hasOwnProperty', '__proto__'];

    const result = await runExec(
      execParams({
        name: 'env',
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify(process.argv.slice(1).filter((name) => Object.hasOwn(process.env, name))))',
          ...names,
        ],
        cwd: createTempDir(),
        passEnv: names,
      }),
    );

    expect(names.filter((name) => Object.hasOwn(process.env, name))).toEqual([]);
    expect(JSON.parse(result._unsafeUnwrap().stdout)).toEqual([]);
  });

  it('passEnv を指定しても既定の環境変数はそのまま渡し、親の値で CI=1 と FORCE_COLOR=0 を上書きさせない', async () => {
    vi.stubEnv('CI', '0');
    vi.stubEnv('FORCE_COLOR', '3');

    const result = await runExec(
      execParams({
        name: 'env',
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify([process.env.PATH, process.env.CI, process.env.FORCE_COLOR]))',
        ],
        cwd: createTempDir(),
        passEnv: ['CI', 'FORCE_COLOR'],
      }),
    );

    expect(JSON.parse(result._unsafeUnwrap().stdout)).toEqual([process.env.PATH, '1', '0']);
  });

  it('呼び出し側が起こせない失敗は InvalidArgument ではなく Internal として型に表す', () => {
    expectTypeOf(runExec).returns.toEqualTypeOf<ResultAsync<CheckResult, InternalError>>();
  });

  it('直接の子が終了すれば、パイプを握ったままの孫プロセスがいても成功として返す', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'background-grandchild',
        command: 'sh',
        args: ['-c', 'sleep 30 & exit 0'],
        cwd,
        timeoutMs: 5_000,
      }),
    );

    const check = result._unsafeUnwrap();
    expect(check.status).toBe('passed');
    expect(check.exitCode).toBe(0);
    expect(check.durationMs).toBeLessThan(5_000);
  });

  it('タイムアウト時はプロセスグループごと停止し、孫プロセスも残さない', async () => {
    const cwd = createTempDir();

    const result = await runExec(
      execParams({
        name: 'hang-tree',
        command: 'sh',
        args: ['-c', 'sleep 30 & echo $!; wait'],
        cwd,
        timeoutMs: 500,
      }),
    );

    const check = result._unsafeUnwrap();
    expect(check.exitCode).toBe(124);
    const grandchildPid = Number(check.stdout);
    expect(grandchildPid).toBeGreaterThan(0);
    expect(await waitUntilDead(grandchildPid, 2_000)).toBe(true);
  });
});
