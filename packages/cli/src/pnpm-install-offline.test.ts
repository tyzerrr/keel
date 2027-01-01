import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { afterAll, afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { type AbsoluteDirectoryPath, AbsoluteDirectoryPathSchema } from './exported-tree.type.ts';
import { installOffline } from './pnpm-install-offline.ts';
import {
  type OfflineInstallError,
  type OfflineInstallParams,
  type PnpmStoreDir,
  PnpmStoreDirSchema,
} from './pnpm-install-offline.type.ts';
import { runExec } from './runner.ts';
import {
  CheckResultSchema,
  type DirectoryPath,
  EnvNameSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const testRoot = realpathSync(mkdtempSync(join(tmpdir(), 'keel-install-test-')));

afterAll(() => {
  rmSync(testRoot, { recursive: true, force: true });
});

const createTempDir = (): AbsoluteDirectoryPath =>
  AbsoluteDirectoryPathSchema.parse(mkdtempSync(join(testRoot, 'case-')));

const place = (path: string, content: string): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

const placeJson = (path: string, value: unknown): string => place(path, JSON.stringify(value));

afterEach(() => {
  vi.unstubAllEnvs();
});

const newParams = (directory: string): OfflineInstallParams => ({
  directory: AbsoluteDirectoryPathSchema.parse(directory),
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

const STATE_FILE = 'node_modules/.pnpm-workspace-state-v1.json';

const finishInstalled = (
  directory: string,
  projects: readonly string[] = [directory],
): ExecRunner => {
  placeJson(join(directory, STATE_FILE), {
    projects: Object.fromEntries(projects.map((project) => [project, {}])),
  });
  return finishWith(0);
};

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

  it('package.yaml で書いた参照も、先が無ければ失敗にする', async () => {
    const yaml = createWorkspace(createTempDir(), LINKED, LINKED_LOCK);
    rmSync(join(yaml, 'packages/a/package.json'));
    place(
      join(yaml, 'packages/a/package.yaml'),
      'name: a\ndependencies:\n  linked: link:../../../shared/linked\n',
    );
    const error = await expectFailure(yaml, runExec, 'LinkTargetMissing');
    expect(error.message).toContain('"packages/a/node_modules/linked"');
  });

  const createStocked = (workspace: string) => {
    const root = createTempDir();
    const source = join(root, 'source');
    placeJson(join(source, 'package/package.json'), { name: 'stocked', version: '1.0.0' });
    place(join(source, 'package/index.js'), 'export {};\n');
    const directory = join(root, 'parent/app');
    placeJson(join(directory, 'package.json'), {
      name: 'root',
      private: true,
      dependencies: { stocked: 'file:stocked.tgz' },
    });
    execFileSync('tar', ['-czf', join(directory, 'stocked.tgz'), '-C', source, 'package']);
    place(join(directory, 'pnpm-workspace.yaml'), workspace);
    const params = newParams(directory);
    const seed = (): void => {
      execFileSync(
        '/usr/bin/env',
        [
          '-i',
          `PATH=${process.env['PATH'] ?? ''}`,
          `HOME=${createTempDir()}`,
          'pnpm',
          'install',
          '--no-frozen-lockfile',
          '--offline',
          '--store-dir',
          params.storeDir,
        ],
        { cwd: directory, stdio: 'ignore' },
      );
      rmSync(join(directory, 'node_modules'), { recursive: true });
    };
    return { directory, parent: dirname(directory), params, seed };
  };

  const listFiles = (directory: string): readonly string[] =>
    execFileSync('find', [directory], { encoding: 'utf8' }).split('\n').toSorted();

  it('ツリーの設定が、置き場・保存先の共有・ハードリンクを指定していても、外と保存先に書かない', async () => {
    const { directory, parent, params, seed } = createStocked('packages: []\n');
    seed();
    place(
      join(directory, 'pnpm-workspace.yaml'),
      'packages: []\nmodulesDir: ../modules\nvirtualStoreDir: ../virtual\nenableGlobalVirtualStore: true\npackageImportMethod: hardlink\n',
    );
    const stored = listFiles(params.storeDir);

    (await installOffline(params, { exec: runExec }))._unsafeUnwrap();
    expect(readdirSync(parent)).toEqual(['app']);
    expect(listFiles(params.storeDir)).toEqual(stored);
    const installed = realpathSync(join(directory, 'node_modules/stocked/index.js'));
    expect(installed.startsWith(`${directory}/node_modules/.pnpm/`)).toBe(true);
    expect(statSync(installed).nlink).toBe(1);
  });

  it('ワークスペースが外のパッケージを含むなら、成功にしない', async () => {
    const { directory, parent, params, seed } = createStocked('packages:\n  - ../other\n');
    placeJson(join(parent, 'other/package.json'), {
      name: 'other',
      dependencies: { stocked: 'file:../app/stocked.tgz' },
    });
    seed();

    const error = (await installOffline(params, { exec: runExec }))._unsafeUnwrapErr();
    expect(error.kind).toBe('ProjectOutside');
    expect(error.message).toContain('"../other"');
    expect(error.message).not.toContain(directory);
  });
});

describe('installOffline (起動のしかた)', () => {
  it('決めた引数と、書き出した場所で、pnpm を 1 回だけ起動する', async () => {
    const calls: ExecParams[] = [];
    const params = newParams(createTempDir());
    await installOffline(params, {
      exec: (received) => {
        calls.push(received);
        return finishInstalled(params.directory)(received);
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cwd).toBe(params.directory);
    expect(calls[0]).not.toHaveProperty('passEnv');
    expect(calls[0]?.args.slice(-12)).toEqual([
      'pnpm',
      'install',
      '--frozen-lockfile',
      '--offline',
      '--trust-lockfile',
      '--frozen-store',
      '--config.modules-dir=node_modules',
      '--config.virtual-store-dir=node_modules/.pnpm',
      '--config.enable-global-virtual-store=false',
      '--config.package-import-method=clone-or-copy',
      '--store-dir',
      params.storeDir,
    ]);
  });

  it('実行の口が余分な環境変数を通しても、PATH・HOME・TMPDIR・CI だけを渡す', async () => {
    const params = newParams(createTempDir());
    const bin = createTempDir();
    chmodSync(
      place(
        join(bin, 'pnpm'),
        '#!/bin/sh\n/usr/bin/env >"$HOME/env"\necho "$@" >"$HOME/args"\nmkdir node_modules\necho "{\\"projects\\":{}}" >node_modules/.pnpm-workspace-state-v1.json\n',
      ),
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
      `install --frozen-lockfile --offline --trust-lockfile --frozen-store --config.modules-dir=node_modules --config.virtual-store-dir=node_modules/.pnpm --config.enable-global-virtual-store=false --config.package-import-method=clone-or-copy --store-dir ${params.storeDir}\n`,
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

  it.each([
    { name: '先頭が空', path: ':/usr/bin' },
    { name: '末尾が空', path: '/usr/bin:' },
    { name: '途中が空', path: '/usr/bin::/bin' },
    { name: '今の場所', path: '.:/usr/bin' },
    { name: '相対パス', path: '/usr/bin:node_modules/.bin' },
  ])('PATH に$nameの区切りがあれば、何も動かさずに PnpmUnavailable で止める', async ({ path }) => {
    const directory = createTempDir();
    const marker = join(createTempDir(), 'executed');
    ['pnpm', 'node_modules/.bin/pnpm'].forEach((name) => {
      chmodSync(place(join(directory, name), `#!/bin/sh\ntouch '${marker}'\n`), 0o755);
    });
    vi.stubEnv('PATH', path);
    const error = await expectFailure(directory, runExec, 'PnpmUnavailable');
    expect(error.unredactedOutput).toContain('empty or relative entry');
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
    expectTypeOf<AbsoluteDirectoryPath>().not.toExtend<PnpmStoreDir>();
    expectTypeOf<OfflineInstallParams>().toHaveProperty('storeDir').toEqualTypeOf<PnpmStoreDir>();
  });

  it('書き出した場所とホームは、絶対パスだと確かめた値だけを受け取る', () => {
    expect(AbsoluteDirectoryPathSchema.safeParse('.').success).toBe(false);
    expect(AbsoluteDirectoryPathSchema.safeParse('').success).toBe(false);
    expect(AbsoluteDirectoryPathSchema.safeParse('/home').success).toBe(true);
    expectTypeOf<DirectoryPath>().not.toExtend<OfflineInstallParams['homeDir']>();
    expectTypeOf<DirectoryPath>().not.toExtend<OfflineInstallParams['directory']>();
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

  it.each([124, 127, 130, 137, 143])(
    '終了コード %d は、リンクの先が無くても、出力に別のコードがあっても PnpmUnavailable にする',
    async (exitCode) => {
      const directory = createTempDir();
      placeJson(join(directory, 'package.json'), { dependencies: { x: 'link:./missing' } });
      const exec = finishWith(exitCode, { stderr: 'Error: ERR_PNPM_NO_LOCKFILE' });
      const error = await expectFailure(directory, exec, 'PnpmUnavailable');
      expect(error.message).toContain(`exit ${exitCode}`);
    },
  );

  it.each([1, 2, 125, 126, 128])(
    '終了コード %d は、起動できなかったことにしない',
    async (exitCode) => {
      await expectFailure(createTempDir(), finishWith(exitCode), 'InstallFailed');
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
      expect(message).toContain('`"package.json の one"`, `"package.json の two"`');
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
    expect(message).toContain('"node_modules/@x/y"');
  });

  it('先がリンクでも、たどった先があれば通す', async () => {
    const root = createTempDir();
    mkdirSync(join(root, 'real/linked'), { recursive: true });
    symlinkSync('real', join(root, 'shared'));
    const directory = join(root, 'app');
    placeJson(join(directory, 'package.json'), {
      dependencies: { linked: 'link:../shared/linked', absolute: `link:${root}/real/linked` },
    });
    expect(
      (await installWith(directory, finishInstalled(directory)))._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it('依存の中の package.json と、依存の無い package.json は、失敗にしない', async () => {
    const directory = createTempDir();
    const broken = { dependencies: { x: 'link:./missing' } };
    placeJson(join(directory, 'node_modules/dep/package.json'), broken);
    placeJson(join(directory, 'node_modules/@scope/dep/package.json'), broken);
    placeJson(join(directory, 'packages/a/node_modules/dep/package.json'), broken);
    place(join(directory, 'node_modules/.pnpm/dep/package.json'), '{ broken');
    symlinkSync('missing', join(directory, 'node_modules/dep/inner'));
    symlinkSync('missing', join(directory, 'unrelated'));
    placeJson(join(directory, 'package.json'), { name: 'root' });
    expect(
      (await installWith(directory, finishInstalled(directory)))._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it.each([
    { name: 'JSON ではない', content: '{ broken' },
    { name: '依存の一覧が表ではない', content: '{"dependencies":["x"]}' },
    { name: '中身が表ではない', content: '[]' },
  ])('package.json が$nameなら、飛ばさずに、確かめられないと伝える', async ({ content }) => {
    const directory = createTempDir();
    place(join(directory, 'fixtures/package.json'), content);
    const { message } = await expectFailure(directory, finishInstalled(directory), 'Unverifiable');
    expect(message).toContain('"fixtures/package.json"');
    await expectFailure(directory, finishWith(1), 'InstallFailed');
  });

  it('package.json が行き先の無いリンクなら、確かめられないと伝える', async () => {
    const directory = createTempDir();
    symlinkSync('missing', join(directory, 'package.json'));
    await expectFailure(directory, finishInstalled(directory), 'Unverifiable');
  });

  it('文字列でない値が混ざっていても、ほかの参照は見る', async () => {
    const directory = createTempDir();
    placeJson(join(directory, 'package.json'), {
      optionalDependencies: { broken: 1, listed: ['link:./missing'] },
      dependencies: { broken: null, x: 'link:./missing' },
    });
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain('"package.json の x"');
    expect(message).not.toContain('broken');
    expect(message).not.toContain('listed');
  });

  it('. や @ で始まるディレクトリの下と、リンクになった package.json も見る', async () => {
    const directory = createTempDir();
    placeJson(join(directory, '.tools/a/package.json'), { dependencies: { x: 'link:./missing' } });
    placeJson(join(directory, '@b/package.json'), { dependencies: { z: 'link:./missing' } });
    placeJson(join(directory, 'real.json'), { dependencies: { y: 'link:./missing' } });
    symlinkSync('real.json', join(directory, 'package.json'));
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain('".tools/a/package.json の x"');
    expect(message).toContain('"package.json の y"');
    expect(message).toContain('"@b/package.json の z"');
    expect(message).not.toContain('real.json');
  });

  it.each([
    '.pnpm/one@1.0.0/node_modules/two',
    '.pnpm/one@1.0.0/node_modules/@x/two',
    'one/node_modules/two',
  ])('依存の依存（%s）が行き先の無いリンクなら止める', async (path) => {
    const directory = createTempDir();
    const link = join(directory, 'node_modules', path);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync('missing', link);
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain(`"node_modules/${path}"`);
  });

  it('輪になったリンクがあっても、中に入らずに終わる', async () => {
    const directory = createTempDir();
    ['one', 'two', 'three'].forEach((name) => {
      mkdirSync(join(directory, 'node_modules'), { recursive: true });
      symlinkSync('..', join(directory, 'node_modules', name));
    });
    expect(
      (await installWith(directory, finishInstalled(directory)))._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it('参照が多くても、文面を短く収める', async () => {
    const directory = createTempDir();
    const names = Array.from({ length: 300 }, (_, index) => `d${index}`);
    placeJson(join(directory, 'package.json'), {
      dependencies: Object.fromEntries(names.map((name) => [name, 'link:./missing'])),
    });
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain('ほか 280 件');
  });

  it('ワークスペースの外のパッケージに書いたという記録があれば、名前を示して止める', async () => {
    const directory = createTempDir();
    const exec = finishInstalled(directory, [
      directory,
      join(directory, 'packages/a'),
      `${directory}-2`,
      dirname(directory),
    ]);
    const { message } = await expectFailure(directory, exec, 'ProjectOutside');
    expect(message).toContain(`\`"../${basename(directory)}-2"\`, \`".."\``);
    expect(message).not.toContain('packages/a');
  });

  it('書き出した場所を読めないなら、確かめられないと伝える', async () => {
    const directory = join(createTempDir(), 'gone');
    const error = await expectFailure(directory, finishWith(0), 'Unverifiable');
    expect(error.unredactedOutput).toContain('ENOENT');
  });

  it.each([
    { name: '無い', content: null },
    { name: 'JSON ではない', content: '{' },
    { name: '形が違う', content: '{}' },
  ])('pnpm の記録が$nameなら、確かめられないと伝える', async ({ content }) => {
    const directory = createTempDir();
    if (content !== null) {
      place(join(directory, STATE_FILE), content);
    }
    await expectFailure(directory, finishWith(0), 'Unverifiable');
  });
});
