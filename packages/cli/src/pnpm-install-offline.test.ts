import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type OfflineInstallError,
  type OfflineInstallParams,
  type PnpmStoreDir,
  PnpmStoreDirSchema,
} from './exported-tree.type.ts';
import { installOffline } from './pnpm-install-offline.ts';
import { runExec } from './runner.ts';
import {
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  EnvNameSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const tempDirs: string[] = [];

const createTempDir = (): DirectoryPath => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-install-test-')));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const place = (path: string, content: string): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

const placeJson = (path: string, value: unknown): string => place(path, JSON.stringify(value));

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const newParams = (directory: string): OfflineInstallParams => ({
  directory: DirectoryPathSchema.parse(directory),
  storeDir: PnpmStoreDirSchema.parse(join(createTempDir(), 'store')),
  homeDir: createTempDir(),
});

const newExecResult = (exitCode: number, output: { stdout?: string; stderr?: string } = {}) =>
  CheckResultSchema.parse({
    status: exitCode === 0 ? 'passed' : 'failed',
    ok: exitCode === 0,
    name: 'pnpm',
    durationMs: 1,
    exitCode,
    stdout: output.stdout ?? '',
    stderr: output.stderr ?? '',
  });

const finishWith =
  (exitCode: number, output?: { stdout?: string; stderr?: string }): ExecRunner =>
  () =>
    okAsync(newExecResult(exitCode, output));

const installWith = (directory: string, exec: ExecRunner) =>
  installOffline(newParams(directory), { exec });

const expectFailure = async (
  directory: string,
  exec: ExecRunner,
  kind: OfflineInstallError['kind'],
): Promise<OfflineInstallError> => {
  const error = (await installWith(directory, exec))._unsafeUnwrapErr();
  expect(error.kind).toBe(kind);
  expect(error.message).not.toContain(directory);
  return error;
};

const LOCKFILE_HEADER = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .: {}

  packages/a:
    dependencies:
`;

const createWorkspace = (
  root: string,
  dependencies: Readonly<Record<string, string>>,
  lockfile: string,
): string => {
  const directory = join(root, 'app');
  place(join(directory, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  placeJson(join(directory, 'package.json'), { name: 'root', private: true });
  placeJson(join(directory, 'packages/a/package.json'), { name: 'a', dependencies });
  place(join(directory, 'pnpm-lock.yaml'), `${LOCKFILE_HEADER}${lockfile}`);
  return directory;
};

const LINKED = { linked: 'link:../../../shared/linked' };

const LINKED_LOCK = `      linked:
        specifier: link:../../../shared/linked
        version: link:../../../shared/linked
`;

const ABSENT_LOCK = `      absent:
        specifier: 1.0.0
        version: 1.0.0

packages:

  absent@1.0.0:
    resolution: {integrity: sha512-${Buffer.alloc(64).toString('base64')}}

snapshots:

  absent@1.0.0: {}
`;

describe('installOffline (本物の pnpm)', () => {
  it('リンクの先があれば成功し、保存先にも、書き出した場所とホームの外にも書かない', async () => {
    const root = createTempDir();
    const directory = createWorkspace(root, LINKED, LINKED_LOCK);
    placeJson(join(root, 'shared/linked/package.json'), { name: 'linked', version: '1.0.0' });
    const params = newParams(directory);

    expect((await installOffline(params, { exec: runExec }))._unsafeUnwrap()).toBeUndefined();
    expect(realpathSync(join(directory, 'packages/a/node_modules/linked'))).toBe(
      join(root, 'shared/linked'),
    );
    expect(existsSync(params.storeDir)).toBe(false);
    expect(readdirSync(root).toSorted()).toEqual(['app', 'shared']);
  });

  it('リンクの先が無ければ、pnpm が成功で終わっても失敗にし、どの参照かを示す', async () => {
    const directory = createWorkspace(createTempDir(), LINKED, LINKED_LOCK);
    const results: number[] = [];
    const exec: ExecRunner = (params) =>
      runExec(params).map((result) => {
        results.push(result.exitCode);
        return result;
      });
    const error = await expectFailure(directory, exec, 'LinkTargetMissing');
    expect(results).toEqual([0]);
    expect(error.message).toContain('packages/a/package.json の linked');
  });

  it('保存先に無いパッケージがあれば、取りに行かずに StoreIncomplete で止める', async () => {
    const directory = createWorkspace(createTempDir(), { absent: '1.0.0' }, ABSENT_LOCK);
    const error = await expectFailure(directory, runExec, 'StoreIncomplete');
    expect(error.message).toContain('ERR_PNPM_NO_OFFLINE_TARBALL');
  });

  it('lockfile と package.json が合わなければ LockfileMismatch で止め、lockfile を直さない', async () => {
    const directory = createWorkspace(createTempDir(), { other: '1.0.0' }, ABSENT_LOCK);
    const error = await expectFailure(directory, runExec, 'LockfileMismatch');
    expect(error.message).toContain('ERR_PNPM_OUTDATED_LOCKFILE');
    expect(readFileSync(join(directory, 'pnpm-lock.yaml'), 'utf8')).toBe(
      `${LOCKFILE_HEADER}${ABSENT_LOCK}`,
    );
  });
});

describe('installOffline (起動のしかた)', () => {
  it('決めた引数と、書き出した場所で、pnpm を 1 回だけ起動する', async () => {
    const calls: ExecParams[] = [];
    const params = newParams(createTempDir());
    await installOffline(params, {
      exec: (received) => {
        calls.push(received);
        return okAsync(newExecResult(0));
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cwd).toBe(params.directory);
    expect(calls[0]).not.toHaveProperty('passEnv');
    expect(calls[0]?.args.slice(-8)).toEqual([
      'pnpm',
      'install',
      '--frozen-lockfile',
      '--offline',
      '--trust-lockfile',
      '--frozen-store',
      '--store-dir',
      params.storeDir,
    ]);
  });

  it('実行の口が余分な環境変数を通しても、PATH・HOME・TMPDIR・CI だけを渡す', async () => {
    const params = newParams(createTempDir());
    const bin = createTempDir();
    chmodSync(
      place(join(bin, 'pnpm'), '#!/bin/sh\n/usr/bin/env >"$HOME/env"\necho "$@" >"$HOME/args"\n'),
      0o755,
    );
    const path = `${bin}:${process.env['PATH'] ?? ''}`;
    const leaked = ['XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'npm_config_offline', 'PNPM_HOME'];
    vi.stubEnv('PATH', path);
    leaked.forEach((name) => {
      vi.stubEnv(name, '/leaked');
    });
    const passEnv = leaked.map((name) => EnvNameSchema.parse(name));

    (
      await installOffline(params, { exec: (received) => runExec({ ...received, passEnv }) })
    )._unsafeUnwrap();
    const addedByShell = /^(?:PWD|OLDPWD|SHLVL|_)=/;
    expect(
      readFileSync(join(params.homeDir, 'env'), 'utf8')
        .trim()
        .split('\n')
        .filter((line) => !addedByShell.test(line))
        .toSorted(),
    ).toEqual(['CI=1', `HOME=${params.homeDir}`, `PATH=${path}`, `TMPDIR=${params.homeDir}`]);
    expect(readFileSync(join(params.homeDir, 'args'), 'utf8')).toBe(
      `install --frozen-lockfile --offline --trust-lockfile --frozen-store --store-dir ${params.storeDir}\n`,
    );
  });

  it('PATH が空でも、書き出した場所に置かれた pnpm を動かさずに止める', async () => {
    const directory = createTempDir();
    const marker = join(createTempDir(), 'executed');
    chmodSync(place(join(directory, 'pnpm'), `#!/bin/sh\ntouch '${marker}'\n`), 0o755);
    vi.stubEnv('PATH', '');
    const error = (await installWith(directory, runExec))._unsafeUnwrapErr();
    expect(error.unredactedOutput).toContain('PATH');
    expect(existsSync(marker)).toBe(false);
  });

  it('pnpm が見つからなければ PnpmUnavailable で止める', async () => {
    vi.stubEnv('PATH', createTempDir());
    await expectFailure(createTempDir(), runExec, 'PnpmUnavailable');
  });

  it('保存先は、絶対パスだと確かめた値だけを受け取る', () => {
    expect(PnpmStoreDirSchema.safeParse('store').success).toBe(false);
    expect(PnpmStoreDirSchema.safeParse('').success).toBe(false);
    expect(PnpmStoreDirSchema.safeParse('/store').success).toBe(true);
    expectTypeOf<DirectoryPath>().not.toExtend<PnpmStoreDir>();
    expectTypeOf<OfflineInstallParams>().toHaveProperty('storeDir').toEqualTypeOf<PnpmStoreDir>();
  });
});

describe('installOffline (失敗の種類)', () => {
  it.each([
    { code: 'NO_OFFLINE_TARBALL', kind: 'StoreIncomplete' as const },
    { code: 'NO_OFFLINE_META', kind: 'StoreIncomplete' as const },
    { code: 'FROZEN_STORE_NEEDS_BUILD', kind: 'StoreIncomplete' as const },
    { code: 'OUTDATED_LOCKFILE', kind: 'LockfileMismatch' as const },
    { code: 'NO_LOCKFILE', kind: 'LockfileMismatch' as const },
    { code: 'LOCKFILE_CONFIG_MISMATCH', kind: 'LockfileMismatch' as const },
    { code: 'BROKEN_LOCKFILE', kind: 'LockfileMismatch' as const },
    { code: 'LOCKFILE_MISSING_DEPENDENCY', kind: 'LockfileMismatch' as const },
    { code: 'EXECUTOR_LIFECYCLE_SCRIPT_FAILED', kind: 'InstallFailed' as const },
    { code: 'NO_OFFLINE', kind: 'InstallFailed' as const },
    { code: 'AUDIT_NO_LOCKFILE', kind: 'InstallFailed' as const },
    { code: 'NO_LOCKFILE_X', kind: 'InstallFailed' as const },
  ])(
    'pnpm が ERR_PNPM_$code で失敗したら $kind にし、コードを文面に出す',
    async ({ code, kind }) => {
      const exec = finishWith(1, { stderr: `Error: ERR_PNPM_${code}\n\n  × installing` });
      const error = await expectFailure(createTempDir(), exec, kind);
      expect(error.message).toContain(`ERR_PNPM_${code}`);
    },
  );

  it.each([124, 126, 127, 130, 137, 143])(
    '終了コード %d は、リンクの先が無くても、出力に別のコードがあっても PnpmUnavailable にする',
    async (exitCode) => {
      const directory = createTempDir();
      placeJson(join(directory, 'package.json'), { dependencies: { x: 'link:./missing' } });
      const exec = finishWith(exitCode, { stderr: 'Error: ERR_PNPM_NO_LOCKFILE' });
      const error = await expectFailure(directory, exec, 'PnpmUnavailable');
      expect(error.message).toContain(`exit ${exitCode}`);
    },
  );

  it('起動の口が失敗したら PnpmUnavailable にする', async () => {
    const error = await expectFailure(
      createTempDir(),
      () => errAsync(newInternalError(new Error('broken runner'))),
      'PnpmUnavailable',
    );
    expect(error.unredactedOutput).toContain('broken runner');
  });

  it('コードの無い失敗は InstallFailed にし、出力は文面に混ぜず、伏せていない値として分けて返す', async () => {
    const directory = createTempDir();
    const exec = finishWith(3, { stdout: `in ${directory}`, stderr: 'boom' });
    const error = await expectFailure(directory, exec, 'InstallFailed');
    expect(error.message).toContain('exit 3');
    expect(error.message).not.toContain('boom');
    expect(error.unredactedOutput).toBe(`in ${directory}\nboom`);
    const quiet = await expectFailure(
      directory,
      finishWith(3, { stderr: 'boom' }),
      'InstallFailed',
    );
    expect(quiet.unredactedOutput).toBe('boom');
  });

  it('標準エラーのコードを、標準出力のコードより先に使う', async () => {
    const exec = finishWith(1, {
      stdout: 'ERR_PNPM_NO_LOCKFILE',
      stderr: 'Error: ERR_PNPM_NO_OFFLINE_META',
    });
    await expectFailure(createTempDir(), exec, 'StoreIncomplete');
    await expectFailure(
      createTempDir(),
      finishWith(1, { stdout: ' ERR_PNPM_NO_LOCKFILE  x' }),
      'LockfileMismatch',
    );
  });
});

describe('installOffline (参照の先)', () => {
  it.each(['dependencies', 'devDependencies', 'optionalDependencies'])(
    '%s の link: と file: の先が無ければ、全部の名前を示して止める',
    async (field) => {
      const directory = createTempDir();
      placeJson(join(directory, 'package.json'), {
        [field]: {
          one: 'link:../gone',
          two: 'file:./gone.tgz',
          three: '1.0.0',
          four: 'git+file:///gone',
          here: 'link:.',
        },
      });
      const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
      expect(message).toContain('package.json の one, package.json の two');
      expect(message).not.toContain('three');
      expect(message).not.toContain('four');
      expect(message).not.toContain('here');
    },
  );

  it('file: の先が無いために lockfile と合わないと言われたときも、参照の先が無いと伝える', async () => {
    const directory = createTempDir();
    placeJson(join(directory, 'package.json'), { dependencies: { ext: 'file:../gone' } });
    const exec = finishWith(1, { stderr: 'Error: ERR_PNPM_OUTDATED_LOCKFILE' });
    await expectFailure(directory, exec, 'LinkTargetMissing');
  });

  it('package.json に link: と書いていなくても、入った依存が行き先の無いリンクなら止める', async () => {
    const directory = createTempDir();
    placeJson(join(directory, 'package.json'), { dependencies: { '@x/y': 'catalog:' } });
    mkdirSync(join(directory, 'node_modules/@x'), { recursive: true });
    symlinkSync('missing', join(directory, 'node_modules/@x/y'));
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain('package.json の @x/y');
  });

  it('先がリンクでも、たどった先があれば通す', async () => {
    const root = createTempDir();
    mkdirSync(join(root, 'real/linked'), { recursive: true });
    symlinkSync('real', join(root, 'shared'));
    const directory = join(root, 'app');
    placeJson(join(directory, 'package.json'), {
      dependencies: { linked: 'link:../shared/linked', absolute: `link:${root}/real/linked` },
    });
    expect((await installWith(directory, finishWith(0)))._unsafeUnwrap()).toBeUndefined();
  });

  it('依存の中の package.json と、読めない package.json と、依存の無い package.json は見ない', async () => {
    const directory = createTempDir();
    const broken = { dependencies: { x: 'link:./missing' } };
    placeJson(join(directory, 'node_modules/dep/package.json'), broken);
    placeJson(join(directory, 'packages/a/node_modules/dep/package.json'), broken);
    place(join(directory, 'fixtures/package.json'), '{ broken');
    placeJson(join(directory, 'package.json'), { name: 'root' });
    expect((await installWith(directory, finishWith(0)))._unsafeUnwrap()).toBeUndefined();
  });
});
