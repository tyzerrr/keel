import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import {
  afterAll,
  afterEach,
  describe,
  expect,
  expectTypeOf,
  it,
  onTestFinished,
  vi,
} from 'vitest';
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

const isListing = (params: ExecParams): boolean => params.args.some((arg) => arg === 'list');

const answerListing =
  (listed: string, exec: ExecRunner): ExecRunner =>
  (params) =>
    isListing(params) ? okAsync(newExecResult(0, { stdout: listed })) : exec(params);

const installWith = (directory: string, exec: ExecRunner) =>
  installOffline(newParams(directory), {
    exec: exec === runExec ? exec : answerListing('[]', exec),
  });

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
    const error = (await installOffline(newParams(directory), { exec }))._unsafeUnwrapErr();
    expect(error.kind).toBe('LinkTargetMissing');
    expect(results).toEqual([0, 0]);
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

  const pack = (name: string, tarball: string): Buffer => {
    const source = createTempDir();
    placeJson(join(source, 'package/package.json'), { name, version: '1.0.0' });
    place(join(source, 'package/index.js'), 'export {};\n');
    place(
      join(source, 'package/pnpmfile.cjs'),
      `require('node:fs').writeFileSync(${JSON.stringify(`${tarball}.executed`)}, '');`,
    );
    mkdirSync(dirname(tarball), { recursive: true });
    execFileSync('tar', ['-czf', tarball, '-C', source, 'package']);
    return readFileSync(tarball);
  };

  const integrityOf = (content: Buffer): string =>
    `sha512-${createHash('sha512').update(content).digest('base64')}`;

  const servePackage = async (name: string) => {
    const content = pack(name, join(createTempDir(), `${name}.tgz`));
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      const origin = `http://${request.headers.host}`;
      response.end(
        request.url?.endsWith('.tgz') === true
          ? content
          : JSON.stringify({
              name,
              'dist-tags': { latest: '1.0.0' },
              time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
              versions: {
                '1.0.0': {
                  name,
                  version: '1.0.0',
                  dist: {
                    integrity: integrityOf(content),
                    tarball: `${origin}/${name}/-/${name}-1.0.0.tgz`,
                  },
                },
              },
            }),
      );
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    onTestFinished(() => {
      server.close();
      server.closeAllConnections();
    });
    const address = server.address();
    const registry = `http://127.0.0.1:${typeof address === 'object' ? address?.port : ''}`;
    return { registry, requests };
  };

  const prepareInstalled = async (
    params: OfflineInstallParams,
    registry: string,
    homeDir: AbsoluteDirectoryPath = createTempDir(),
  ): Promise<void> => {
    await promisify(execFile)(
      '/usr/bin/env',
      [
        '-i',
        `PATH=${process.env['PATH'] ?? ''}`,
        `HOME=${homeDir}`,
        'CI=1',
        'pnpm',
        'install',
        '--no-frozen-lockfile',
        '--ignore-pnpmfile',
        `--config.registry=${registry}`,
        '--store-dir',
        params.storeDir,
      ],
      { cwd: params.directory },
    );
  };

  const prepareWithoutRequests = async (
    params: OfflineInstallParams,
    homeDir?: AbsoluteDirectoryPath,
  ): Promise<void> => {
    const { registry, requests } = await servePackage('unused');
    await prepareInstalled(params, registry, homeDir);
    expect(requests).toEqual([]);
  };

  const listFiles = (directory: string): readonly string[] =>
    execFileSync('find', [directory], { encoding: 'utf8' }).split('\n').toSorted();

  const recordCommands = () => {
    const commands: string[] = [];
    const exec: ExecRunner = (params) => {
      commands.push(isListing(params) ? 'list' : 'install');
      return runExec(params);
    };
    return { commands, exec };
  };

  it('ツリーの設定が、置き場・保存先の共有・ハードリンクを指定していても、外と保存先に書かず、取りにも行かない', async () => {
    const { registry, requests } = await servePackage('stocked');
    const directory = join(createTempDir(), 'app');
    placeJson(join(directory, 'package.json'), {
      name: 'root',
      private: true,
      dependencies: { stocked: '1.0.0' },
    });
    place(join(directory, '.npmrc'), `registry=${registry}\n`);
    const workspace = place(join(directory, 'pnpm-workspace.yaml'), 'packages: []\n');
    const params = newParams(directory);
    await prepareInstalled(params, registry);
    rmSync(join(directory, 'node_modules'), { recursive: true });
    place(
      workspace,
      'packages: []\nmodulesDir: ../modules\nvirtualStoreDir: ../virtual\nenableGlobalVirtualStore: true\npackageImportMethod: hardlink\n',
    );
    const stored = listFiles(params.storeDir);
    const requested = requests.length;
    expect(requested).toBeGreaterThan(0);

    (await installOffline(params, { exec: runExec }))._unsafeUnwrap();
    expect(requests).toHaveLength(requested);
    expect(readdirSync(dirname(directory))).toEqual(['app']);
    expect(listFiles(params.storeDir)).toEqual(stored);
    const installed = realpathSync(join(directory, 'node_modules/stocked/index.js'));
    expect(installed.startsWith(`${directory}/node_modules/.pnpm/`)).toBe(true);
    expect(statSync(installed).nlink).toBe(1);
  });

  it.each([
    { name: 'LF', newline: '\n' },
    { name: 'CRLF', newline: '\r\n' },
    { name: 'CR', newline: '\r' },
  ])(
    '保存先に無い手元の tarball に依存していたら、lockfile の改行が $name でも、install を始めず、保存先に書かない',
    async ({ newline }) => {
      const directory = createTempDir();
      pack('fresh', join(directory, 'fresh.tgz'));
      placeJson(join(directory, 'package.json'), {
        name: 'root',
        private: true,
        dependencies: { fresh: 'file:fresh.tgz' },
      });
      place(join(directory, 'pnpm-workspace.yaml'), 'packages: []\n');
      await prepareWithoutRequests(newParams(directory));
      rmSync(join(directory, 'node_modules'), { recursive: true });
      const lockfile = join(directory, 'pnpm-lock.yaml');
      place(lockfile, readFileSync(lockfile, 'utf8').replaceAll('\n', newline));

      const { commands, exec } = recordCommands();
      const params = newParams(directory);
      const error = (await installOffline(params, { exec }))._unsafeUnwrapErr();
      expect(error.kind).toBe('UnsupportedSource');
      expect(error.message).toContain('`"fresh"`');
      expect(commands).toEqual([]);
      expect(existsSync(params.storeDir)).toBe(false);
    },
  );

  const TARBALL_MANIFEST = {
    name: 'root',
    private: true,
    dependencies: { fresh: 'file:fresh.tgz' },
  };

  it.each([
    { file: 'pnpm-workspace.yaml', content: 'packages: []\nlockfileDir: ../locks\n' },
    { file: '.npmrc', content: 'lockfile-dir=../locks\n' },
    {
      file: 'package.json',
      content: JSON.stringify({ ...TARBALL_MANIFEST, pnpm: { lockfileDir: '../locks' } }),
    },
  ])(
    '$file が lockfile の置き場を外に指定していても、外の lockfile を使わず、外にも保存先にも書かない',
    async ({ file, content }) => {
      const parent = createTempDir();
      const directory = join(parent, 'app');
      pack('fresh', join(directory, 'fresh.tgz'));
      placeJson(join(directory, 'package.json'), TARBALL_MANIFEST);
      const workspace = join(directory, 'pnpm-workspace.yaml');
      place(workspace, 'packages: []\nlockfileDir: ../locks\n');
      await prepareWithoutRequests(newParams(directory));
      expect(existsSync(join(directory, 'pnpm-lock.yaml'))).toBe(false);
      rmSync(join(directory, 'node_modules'), { recursive: true });
      rmSync(join(parent, 'locks/node_modules'), { recursive: true });
      place(workspace, 'packages: []\n');
      place(join(directory, file), content);
      const before = listFiles(parent);

      const { commands, exec } = recordCommands();
      const params = newParams(directory);
      const error = (await installOffline(params, { exec }))._unsafeUnwrapErr();
      expect(error.kind).toBe('LockfileMismatch');
      expect(commands).toEqual(['list', 'install']);
      expect(listFiles(parent)).toEqual(before);
      expect(existsSync(params.storeDir)).toBe(false);
    },
  );

  it('渡された場所の途中がリンクでも、ワークスペースの install が通る', async () => {
    const root = createTempDir();
    const directory = createWorkspace(root, LINKED, LINKED_LOCK);
    placeJson(join(root, 'shared/linked/package.json'), { name: 'linked', version: '1.0.0' });
    const alias = join(createTempDir(), 'alias');
    symlinkSync(root, alias);
    const params = newParams(join(alias, 'app'));
    expect((await installOffline(params, { exec: runExec }))._unsafeUnwrap()).toBeUndefined();
    expect(existsSync(join(directory, 'packages/a/node_modules/linked'))).toBe(true);
  });

  it('パッケージごとに lockfile を分けた案件は、何も入れずに LockfileMismatch で止める', async () => {
    const root = createTempDir();
    const directory = createWorkspace(root, LINKED, LINKED_LOCK);
    placeJson(join(root, 'shared/linked/package.json'), { name: 'linked', version: '1.0.0' });
    rmSync(join(directory, 'pnpm-lock.yaml'));
    place(
      join(directory, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\nsharedWorkspaceLockfile: false\n',
    );
    await prepareWithoutRequests(newParams(directory));
    expect(existsSync(join(directory, 'packages/a/pnpm-lock.yaml'))).toBe(true);
    rmSync(join(directory, 'node_modules'), { recursive: true });
    rmSync(join(directory, 'packages/a/node_modules'), { recursive: true });
    const before = listFiles(root);
    const error = await expectFailure(directory, runExec, 'LockfileMismatch');
    expect(error.message).toContain('ERR_PNPM_PACKAGE_MANAGER_NO_IMPORTER');
    expect(listFiles(root)).toEqual(before);
  });

  const prepareHomeReference = async (specifier: string) => {
    const directory = AbsoluteDirectoryPathSchema.parse(join(createTempDir(), 'app'));
    const params = newParams(directory);
    const target = join(params.homeDir, 'dep');
    placeJson(join(target, 'package.json'), { name: 'dep', version: '1.0.0' });
    placeJson(join(directory, 'package.json'), {
      name: 'root',
      private: true,
      dependencies: { dep: specifier },
    });
    place(join(directory, 'pnpm-workspace.yaml'), 'packages: []\n');
    await prepareWithoutRequests(params, params.homeDir);
    rmSync(join(directory, 'node_modules'), { recursive: true });
    return { directory, params, target };
  };

  it.each(['link:~/dep', 'file:~/dep'])(
    '%s は、渡されたホームの中を指すものとして確かめる',
    async (specifier) => {
      const { directory, params, target } = await prepareHomeReference(specifier);
      (await installOffline(params, { exec: runExec }))._unsafeUnwrap();
      expect(existsSync(join(directory, 'node_modules/dep/package.json'))).toBe(true);

      rmSync(target, { recursive: true });
      rmSync(join(directory, 'node_modules'), { recursive: true });
      const home = createTempDir();
      vi.stubEnv('HOME', home);
      [home, join(directory, '~')].forEach((decoy) => {
        placeJson(join(decoy, 'dep/package.json'), { name: 'dep', version: '1.0.0' });
      });
      const error = (await installOffline(params, { exec: runExec }))._unsafeUnwrapErr();
      expect(error.kind).toBe('LinkTargetMissing');
      expect(error.message).toContain('"package.json の dep"');
      expect(error.message).not.toContain(params.homeDir);
    },
  );

  const prepareOverridden = async ({
    declared,
    overrides,
    root = {},
  }: {
    readonly declared: Readonly<Record<string, string>>;
    readonly overrides: string;
    readonly root?: object;
  }) => {
    const directory = AbsoluteDirectoryPathSchema.parse(join(createTempDir(), 'app'));
    const params = newParams(directory);
    [join(directory, 'good'), join(directory, 'gone'), join(params.homeDir, 'dep')].forEach(
      (path) => {
        placeJson(join(path, 'package.json'), { name: 'dep', version: '1.0.0' });
      },
    );
    placeJson(join(directory, 'parent/package.json'), {
      name: 'parent',
      version: '1.0.0',
      dependencies: { dep: '1.0.0' },
    });
    placeJson(join(directory, 'package.json'), { name: 'root', private: true, ...root });
    placeJson(join(directory, 'packages/a/package.json'), { name: 'a', dependencies: declared });
    place(
      join(directory, 'pnpm-workspace.yaml'),
      `packages:\n  - packages/*\noverrides:\n  ${overrides}\n`,
    );
    await prepareWithoutRequests(params, params.homeDir);
    [directory, join(directory, 'packages/a')].forEach((path) => {
      rmSync(join(path, 'node_modules'), { recursive: true, force: true });
    });
    rmSync(join(directory, 'gone'), { recursive: true });
    return { directory, params };
  };

  const LINK_MISSING = { dep: 'link:./missing' };
  const FILE_MISSING = { dep: 'file:./missing' };

  it.each([
    { declared: LINK_MISSING, overrides: 'dep: link:./good' },
    { declared: FILE_MISSING, overrides: 'dep: file:./good' },
    { declared: LINK_MISSING, overrides: 'dep: link:~/dep' },
    { declared: FILE_MISSING, overrides: 'dep: file:~/dep' },
    { declared: LINK_MISSING, overrides: 'a>dep: link:./good' },
    { declared: LINK_MISSING, overrides: "'dep@link:./missing': link:./good" },
    {
      declared: LINK_MISSING,
      overrides: 'dep: $dep',
      root: { dependencies: { dep: 'link:./good' } },
    },
    { declared: { '@s/dep': 'link:./missing' }, overrides: "'@s/dep': link:./good" },
  ])(
    '$declared と書いてあっても、$overrides の置き換えた先があれば通す',
    async ({ declared, overrides, root }) => {
      const { directory, params } = await prepareOverridden({
        declared,
        overrides,
        ...(root === undefined ? {} : { root }),
      });
      (await installOffline(params, { exec: runExec }))._unsafeUnwrap();
      const [name = ''] = Object.keys(declared);
      expect(existsSync(join(directory, 'packages/a/node_modules', name, 'package.json'))).toBe(
        true,
      );
    },
  );

  it('先の無い file: を、置き換えで依存から外していれば通す', async () => {
    const { params } = await prepareOverridden({ declared: FILE_MISSING, overrides: "dep: '-'" });
    (await installOffline(params, { exec: runExec }))._unsafeUnwrap();
  });

  it('先の無い link: を、置き換えでレジストリの版にしていれば通す', async () => {
    const { registry } = await servePackage('stocked');
    const directory = createTempDir();
    const params = newParams(directory);
    placeJson(join(directory, 'package.json'), {
      name: 'root',
      private: true,
      dependencies: { stocked: 'link:./missing' },
    });
    place(join(directory, '.npmrc'), `registry=${registry}\n`);
    place(join(directory, 'pnpm-workspace.yaml'), 'packages: []\noverrides:\n  stocked: 1.0.0\n');
    await prepareInstalled(params, registry);
    rmSync(join(directory, 'node_modules'), { recursive: true });
    (await installOffline(params, { exec: runExec }))._unsafeUnwrap();
    expect(existsSync(join(directory, 'node_modules/stocked/index.js'))).toBe(true);
  });

  it.each([
    { overrides: 'dep: link:./gone', exitCode: 0 },
    { overrides: 'dep: file:./gone', exitCode: 1 },
    { overrides: 'a>dep: file:./gone', exitCode: 1 },
  ])(
    'レジストリの版と書いてあっても、$overrides の置き換えた先が無ければ、どの依存かを示して止める',
    async ({ overrides, exitCode }) => {
      const { directory, params } = await prepareOverridden({
        declared: { dep: '1.0.0' },
        overrides,
      });
      const results: number[] = [];
      const exec: ExecRunner = (received) =>
        runExec(received).map((result) => {
          results.push(result.exitCode);
          return result;
        });
      const error = (await installOffline(params, { exec }))._unsafeUnwrapErr();
      expect(results).toEqual([0, exitCode]);
      expect(error.kind).toBe('LinkTargetMissing');
      expect(error.message).toContain('"packages/a/package.json の dep"');
      expect(existsSync(join(directory, 'packages/a/node_modules/dep'))).toBe(false);
    },
  );

  it.each(['dep: file:./gone', 'parent>dep: file:./gone'])(
    '依存の依存を %s で置き換えた先が無いときも、参照の先が無いと伝える',
    async (overrides) => {
      const { params } = await prepareOverridden({
        declared: { parent: 'file:../../parent' },
        overrides,
      });
      const error = (await installOffline(params, { exec: runExec }))._unsafeUnwrapErr();
      expect(error.kind).toBe('LinkTargetMissing');
      expect(error.message).toContain('"pnpm-lock.yaml の dep"');
    },
  );

  it.each([
    { name: 'pnpm.overrides', root: { pnpm: { overrides: { dep: 'link:./good' } } } },
    { name: 'resolutions', root: { resolutions: { dep: 'link:./good' } } },
    { name: 'overrides', root: { overrides: { dep: 'link:./good' } } },
  ])(
    'package.json の $name は pnpm が使わないので、書いてあるとおりの先が無ければ止める',
    async ({ root }) => {
      const { params } = await prepareOverridden({
        declared: LINK_MISSING,
        overrides: 'unrelated: 1.0.0',
        root,
      });
      const error = (await installOffline(params, { exec: runExec }))._unsafeUnwrapErr();
      expect(error.kind).toBe('LinkTargetMissing');
      expect(error.message).toContain('"packages/a/package.json の dep"');
    },
  );

  it('pnpm の設定用の依存が手元の tarball で、lockfile に無くても、保存先に書かず、lockfile も直さない', async () => {
    const directory = createTempDir();
    const integrity = integrityOf(pack('config', join(directory, 'config.tgz')));
    placeJson(join(directory, 'package.json'), { name: 'root', private: true });
    place(
      join(directory, 'pnpm-workspace.yaml'),
      `packages: []\nconfigDependencies:\n  config:\n    integrity: 1.0.0+${integrity}\n    tarball: file:config.tgz\n`,
    );
    const params = newParams(directory);
    const before = listFiles(directory);

    const { commands, exec } = recordCommands();
    const error = (await installOffline(params, { exec }))._unsafeUnwrapErr();
    expect(error.kind).toBe('LockfileMismatch');
    expect(commands).toEqual(['list']);
    expect(listFiles(directory)).toEqual(before);
    expect(existsSync(params.storeDir)).toBe(false);
  });

  it.each([
    { name: '1 つの lockfile', workspace: '' },
    { name: 'パッケージごとの lockfile', workspace: 'sharedWorkspaceLockfile: false\n' },
  ])(
    '$name のワークスペースが外のパッケージを含むなら、案件のコードを動かさず、外に何も書かずに止める',
    async ({ workspace }) => {
      const parent = createTempDir();
      const directory = join(parent, 'app');
      const other = join(parent, 'other');
      const marker = join(createTempDir(), 'executed');
      const mark = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');`;
      placeJson(join(directory, 'package.json'), {
        name: 'root',
        private: true,
        scripts: Object.fromEntries(
          ['preinstall', 'prepare', 'pnpm:devPreinstall', 'prelist', 'list'].map((script) => [
            script,
            `touch '${marker}'`,
          ]),
        ),
      });
      placeJson(join(other, 'package.json'), {
        name: 'other',
        dependencies: { linked: 'link:../linked' },
      });
      placeJson(join(parent, 'linked/package.json'), { name: 'linked', version: '1.0.0' });
      place(join(directory, 'pnpm-workspace.yaml'), `packages:\n  - ../other\n${workspace}`);
      await prepareWithoutRequests(newParams(directory));
      expect(existsSync(join(other, 'node_modules/linked'))).toBe(true);
      rmSync(join(directory, 'node_modules'), { recursive: true });
      rmSync(join(other, 'node_modules'), { recursive: true });
      rmSync(marker);
      place(join(directory, '.pnpmfile.cjs'), mark);
      const before = listFiles(parent);

      const { commands, exec } = recordCommands();
      const params = newParams(directory);
      const error = (await installOffline(params, { exec }))._unsafeUnwrapErr();
      expect(error.kind).toBe('ProjectOutside');
      expect(error.message).toContain('"../other"');
      expect(error.message).toContain('install を始めていません');
      expect(error.message).not.toContain(directory);
      expect(commands).toEqual(['list']);
      expect(listFiles(parent)).toEqual(before);
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(params.storeDir)).toBe(false);
    },
  );
});

describe('installOffline (起動のしかた)', () => {
  const CONTAINED_SETTINGS = [
    '--offline',
    '--frozen-store',
    '--config.modules-dir=node_modules',
    '--config.virtual-store-dir=node_modules/.pnpm',
    '--config.enable-global-virtual-store=false',
    '--config.package-import-method=clone-or-copy',
    '--config.lockfile-dir=.',
  ];
  const LIST_ARGS = [
    'list',
    '--recursive',
    '--depth=-1',
    '--json',
    '--silent',
    '--ignore-pnpmfile',
    '--config.frozen-lockfile=true',
    ...CONTAINED_SETTINGS,
  ];
  const INSTALL_ARGS = ['install', '--frozen-lockfile', '--trust-lockfile', ...CONTAINED_SETTINGS];

  it('決めた引数と、書き出した場所で、一覧と install を 1 回ずつ起動する', async () => {
    const calls: ExecParams[] = [];
    const params = newParams(createTempDir());
    const exec = answerListing('[]', finishInstalled(params.directory));
    await installOffline(params, {
      exec: (received) => {
        calls.push(received);
        return exec(received);
      },
    });
    expect(calls.map(({ args }) => args.slice(args.findIndex((arg) => arg === 'pnpm')))).toEqual(
      [LIST_ARGS, INSTALL_ARGS].map((args) => ['pnpm', ...args, '--store-dir', params.storeDir]),
    );
    calls.forEach((call) => {
      expect(call.cwd).toBe(params.directory);
      expect(call).not.toHaveProperty('passEnv');
    });
  });

  it('実行の口が余分な環境変数を通しても、PATH・HOME・TMPDIR・CI だけを渡す', async () => {
    const params = newParams(createTempDir());
    const bin = createTempDir();
    const script = [
      '#!/bin/sh',
      '/usr/bin/env >"$HOME/env-$1"',
      'echo "$@" >"$HOME/args-$1"',
      '[ "$1" = list ] && echo "[]" && exit 0',
      'mkdir node_modules',
      `echo '{"projects":{}}' >${STATE_FILE}`,
      '',
    ].join('\n');
    chmodSync(place(join(bin, 'pnpm'), script), 0o755);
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
    [LIST_ARGS, INSTALL_ARGS].forEach((args) => {
      expect(
        readFileSync(join(params.homeDir, `env-${args[0]}`), 'utf8')
          .trim()
          .split('\n')
          .filter((line) => !addedByShell.test(line))
          .toSorted(),
      ).toEqual(['CI=1', `HOME=${params.homeDir}`, `PATH=${path}`, `TMPDIR=${params.homeDir}`]);
      expect(readFileSync(join(params.homeDir, `args-${args[0]}`), 'utf8')).toBe(
        `${args.join(' ')} --store-dir ${params.storeDir}\n`,
      );
    });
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
    { code: 'FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE', kind: 'LockfileMismatch' as const },
    { code: 'NO_LOCKFILE', kind: 'LockfileMismatch' as const },
    { code: 'LOCKFILE_CONFIG_MISMATCH', kind: 'LockfileMismatch' as const },
    { code: 'BROKEN_LOCKFILE', kind: 'LockfileMismatch' as const },
    { code: 'LOCKFILE_MISSING_DEPENDENCY', kind: 'LockfileMismatch' as const },
    { code: 'PACKAGE_MANAGER_NO_IMPORTER', kind: 'LockfileMismatch' as const },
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
    expect(error.message).toContain('pnpm install が失敗しました');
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

describe('installOffline (始める前の確かめ)', () => {
  const lockWith = (key: string, resolution: string): string =>
    `lockfileVersion: '9.0'\n\npackages:\n\n  first@1.0.0:\n    resolution: {integrity: sha512-x}\n\n  ${key}:\n    resolution: ${resolution}\n    version: 1.0.0\n\nsnapshots:\n\n  first@1.0.0:\n    dependencies:\n      tarball: 1.0.0\n`;

  const expectNotStarted = async (
    directory: string,
    listed: string,
    kind: OfflineInstallError['kind'],
  ): Promise<OfflineInstallError> => {
    const installs: ExecParams[] = [];
    const exec = answerListing(listed, (params) => {
      installs.push(params);
      return finishInstalled(directory)(params);
    });
    const error = (await installOffline(newParams(directory), { exec }))._unsafeUnwrapErr();
    expect(error.kind).toBe(kind);
    expect(error.message).toContain('install を始めていません');
    expect(error.message).not.toContain(directory);
    expect(installs).toEqual([]);
    return error;
  };

  it.each([
    {
      name: '手元の tarball',
      key: 'one@file:one.tgz',
      resolution: '{integrity: sha512-x, tarball: file:one.tgz}',
    },
    {
      name: '引用符の付いた tarball',
      key: "'one@file:a: b.tgz'",
      resolution: "{integrity: sha512-x, tarball: 'file:a: b.tgz'}",
    },
    {
      name: '先に書かれた tarball',
      key: 'one@file:one.tgz',
      resolution: '{tarball: file:one.tgz}',
    },
    {
      name: 'Git',
      key: 'one@git+https://x.invalid/one.git#abc',
      resolution: '{commit: abc, repo: https://x.invalid/one.git, type: git}',
    },
    {
      name: '一部だけを使う Git',
      key: 'one@git+https://x.invalid/one.git#abc&path:/p',
      resolution: '{commit: abc, path: /p, repo: https://x.invalid/one.git, type: git, x: y}',
    },
  ])(
    'lockfile に$nameの依存があれば、名前だけを示して、始めずに止める',
    async ({ key, resolution }) => {
      const directory = createTempDir();
      place(join(directory, 'pnpm-lock.yaml'), lockWith(key, resolution));
      const { message } = await expectNotStarted(directory, '[]', 'UnsupportedSource');
      expect(message).toContain('始めていません: `"one"`。');
    },
  );

  it.each([
    { name: '改行が CRLF', rewrite: (text: string) => text.replaceAll('\n', '\r\n') },
    { name: '改行が CR', rewrite: (text: string) => text.replaceAll('\n', '\r') },
    { name: '先頭に BOM がある', rewrite: (text: string) => `\ufeff${text}` },
    {
      name: '末尾に改行が無い',
      rewrite: (text: string) => text.slice(0, text.indexOf('}\n    version') + 1),
    },
    {
      name: '名前の次に空行がある',
      rewrite: (text: string) => text.replace('.tgz:\n', '.tgz:\n\n'),
    },
    {
      name: 'パスに行を分ける文字がある',
      rewrite: (text: string) =>
        text
          .replaceAll('one.tgz', 'o\u2028ne.tgz')
          .replace('{integrity: sha512-x, tar', '{x: "\u2029", tar'),
    },
  ])('lockfile の$nameときも、手元の tarball を見つける', async ({ rewrite }) => {
    const directory = createTempDir();
    const lockfile = lockWith('one@file:one.tgz', '{integrity: sha512-x, tarball: file:one.tgz}');
    place(join(directory, 'pnpm-lock.yaml'), rewrite(lockfile));
    const { message } = await expectNotStarted(directory, '[]', 'UnsupportedSource');
    expect(message).toContain('始めていません: `"one"`。');
  });

  it('スコープ付きの名前と、重ねた文書と、下の階層や枝ごとの lockfile も見る', async () => {
    const directory = createTempDir();
    const local = '{integrity: sha512-x, tarball: file:x.tgz}';
    place(
      join(directory, 'pnpm-lock.yaml'),
      `---\n${lockWith("'@s/one@1.0.0'", local)}\n---\n${lockWith('two@file:x.tgz', local)}`,
    );
    place(join(directory, 'pnpm-lock.topic.yaml'), lockWith('three@file:x.tgz', local));
    place(join(directory, 'packages/a/pnpm-lock.yaml'), lockWith('four@file:x.tgz', local));
    const { message } = await expectNotStarted(directory, '[]', 'UnsupportedSource');
    ['@s/one', 'two', 'three', 'four'].forEach((name) => {
      expect(message).toContain(`\`"${name}"\``);
    });
    expect(message).not.toContain('first');
  });

  it.each([
    { name: 'レジストリの版', resolution: '{integrity: sha512-x}' },
    {
      name: '取り寄せ済みの tarball',
      resolution: '{integrity: sha512-x, tarball: https://x.invalid/one.tgz}',
    },
    {
      name: '引用符の付いた取り寄せ済みの tarball',
      resolution: "{tarball: 'http://x.invalid/one.tgz'}",
    },
    { name: 'ディレクトリ', resolution: '{directory: ../one, type: directory}' },
    {
      name: '説明の中の同じ言葉',
      resolution: "{integrity: sha512-x}\n    deprecated: 'x, tarball: file:x, type: git}'",
    },
  ])('$nameの依存は通す', async ({ resolution }) => {
    const directory = createTempDir();
    place(join(directory, 'pnpm-lock.yaml'), lockWith('one@1.0.0', resolution));
    place(
      join(directory, 'pnpm-lockfile.yaml'),
      lockWith('two@file:x.tgz', '{tarball: file:x.tgz}'),
    );
    place(
      join(directory, 'my-pnpm-lock.yaml'),
      lockWith('two@file:x.tgz', '{tarball: file:x.tgz}'),
    );
    place(
      join(directory, 'pnpm-lock.yaml.bak'),
      lockWith('two@file:x.tgz', '{tarball: file:x.tgz}'),
    );
    place(
      join(directory, 'node_modules/dep/pnpm-lock.yaml'),
      lockWith('two@file:x.tgz', '{tarball: file:x.tgz}'),
    );
    expect(
      (await installWith(directory, finishInstalled(directory)))._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it('lockfile か場所を読めないなら、始めずに、確かめられないと伝える', async () => {
    const directory = createTempDir();
    symlinkSync('missing', join(directory, 'pnpm-lock.yaml'));
    const error = await expectNotStarted(directory, '[]', 'Unverifiable');
    expect(error.unredactedOutput).toContain('ENOENT');
    await expectNotStarted(join(directory, 'gone'), '[]', 'Unverifiable');
  });

  it('一覧に外の場所があれば、途中のリンクをたどって見分け、始めずに止める', async () => {
    const parent = createTempDir();
    const directory = join(parent, 'app');
    ['app/packages/a', 'app-2', 'linked'].forEach((path) => {
      mkdirSync(join(parent, path), { recursive: true });
    });
    symlinkSync('../../linked', join(directory, 'packages/b'));
    const listed = JSON.stringify(
      [
        directory,
        join(directory, 'packages/a'),
        join(directory, 'packages/b'),
        `${directory}-2`,
      ].map((path) => ({ name: 'x', path })),
    );
    const { message } = await expectNotStarted(directory, listed, 'ProjectOutside');
    expect(message).toContain('始めていません: `"../linked"`, `"../app-2"`');
    expect(message).not.toContain('packages');
  });

  it('渡された場所の途中がリンクでも、一覧が書き出した場所の中だけなら、install へ進む', async () => {
    const directory = createTempDir();
    const linked = join(createTempDir(), 'linked');
    symlinkSync(directory, linked);
    const exec = answerListing(
      JSON.stringify([{ name: 'root', path: directory }]),
      finishInstalled(directory),
    );
    expect((await installOffline(newParams(linked), { exec }))._unsafeUnwrap()).toBeUndefined();
  });

  it.each([
    { name: '空', listed: '' },
    { name: 'JSON ではない', listed: 'Installing' },
    { name: '形が違う', listed: '[{"name":"x"}]' },
    { name: '無い場所を指す', listed: '[{"path":"/missing/project"}]' },
  ])('一覧が$nameなら、始めずに、確かめられないと伝える', async ({ listed }) => {
    const error = await expectNotStarted(createTempDir(), listed, 'Unverifiable');
    expect(error.unredactedOutput).toContain(listed);
  });

  it.each([
    {
      exitCode: 1,
      stderr: 'Error: ERR_PNPM_X',
      text: 'pnpm list が失敗しました',
      kind: 'InstallFailed' as const,
    },
    {
      exitCode: 1,
      stderr: 'Error: ERR_PNPM_NO_OFFLINE_TARBALL',
      text: 'pnpm の保存先に',
      kind: 'StoreIncomplete' as const,
    },
    { exitCode: 124, stderr: '', text: 'exit 124', kind: 'PnpmUnavailable' as const },
  ])(
    '一覧が終了コード $exitCode（$stderr）で失敗したら、$kind で止め、install を始めない',
    async ({ exitCode, stderr, text, kind }) => {
      const calls: ExecParams[] = [];
      const exec: ExecRunner = (params) => {
        calls.push(params);
        return finishWith(exitCode, { stdout: '[]', stderr })(params);
      };
      const error = (await installOffline(newParams(createTempDir()), { exec }))._unsafeUnwrapErr();
      expect(error.kind).toBe(kind);
      expect(calls.map(isListing)).toEqual([true]);
      expect(error.message).toContain(text);
    },
  );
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

  it.each([
    { name: 'link:~/', specifier: 'link:~/dep', missing: false },
    { name: 'file:~/', specifier: 'file:~/dep', missing: false },
    { name: '余分な区切り', specifier: 'link:~//dep', missing: false },
    { name: 'ホームの中に無い名前', specifier: 'link:~/gone', missing: true },
    { name: '~ だけ', specifier: 'link:~', missing: true },
    { name: '~ で始まる名前', specifier: 'link:~dep', missing: true },
    { name: '途中の ~', specifier: 'link:./~/dep', missing: true },
  ])(
    '$name（$specifier）の先は、渡されたホームだけを見て決める',
    async ({ specifier, missing }) => {
      const params = newParams(createTempDir());
      mkdirSync(join(params.homeDir, 'dep'));
      const home = createTempDir();
      mkdirSync(join(home, 'gone'));
      vi.stubEnv('HOME', home);
      placeJson(join(params.directory, 'package.json'), { dependencies: { dep: specifier } });
      const exec = answerListing('[]', finishInstalled(params.directory));
      const installed = await installOffline(params, { exec });
      expect(installed.isErr() && installed.error.kind).toBe(missing && 'LinkTargetMissing');
    },
  );

  it('パッケージの中に ~ という名前の場所があっても、ホームの代わりに使わない', async () => {
    const directory = createTempDir();
    mkdirSync(join(directory, '~/dep'), { recursive: true });
    placeJson(join(directory, 'package.json'), { dependencies: { dep: 'link:~/dep' } });
    await expectFailure(directory, finishInstalled(directory), 'LinkTargetMissing');
    placeJson(join(directory, 'package.json'), { dependencies: { dep: 'link:./~/dep' } });
    expect(
      (await installWith(directory, finishInstalled(directory)))._unsafeUnwrap(),
    ).toBeUndefined();
  });

  const lockImporters = (importers: string, packages = ''): string =>
    `lockfileVersion: '9.0'\n\nimporters:\n\n${importers}\npackages:\n\n${packages}\nsnapshots: {}\n`;

  const lockDependency = (specifier: string, name = 'dep'): string =>
    `    dependencies:\n      ${name}:\n        specifier: ${specifier}\n        version: 1.0.0\n`;

  const placeLocked = (
    manifest: string,
    lockfile: string,
    rewrite: (text: string) => string = (text) => text,
  ): AbsoluteDirectoryPath => {
    const directory = createTempDir();
    mkdirSync(join(directory, 'good'));
    mkdirSync(join(directory, "it's: here"));
    placeJson(join(directory, 'package.json'), {
      dependencies: { dep: manifest, '@s/d': '1.0.0' },
    });
    place(join(directory, 'pnpm-lock.yaml'), rewrite(lockfile));
    return directory;
  };

  const expectPassed = async (directory: string): Promise<void> => {
    expect(
      (await installWith(directory, finishInstalled(directory)))._unsafeUnwrap(),
    ).toBeUndefined();
  };

  it.each([
    { name: 'LF', rewrite: (text: string) => text },
    { name: 'CRLF', rewrite: (text: string) => text.replaceAll('\n', '\r\n') },
    { name: 'CR', rewrite: (text: string) => text.replaceAll('\n', '\r') },
    {
      name: '末尾の改行なし',
      rewrite: (text: string) => text.slice(0, text.indexOf('\n\npackages')),
    },
    {
      name: '設定用の文書が前にある',
      rewrite: (text: string) =>
        `---\n${lockImporters(`  .:\n${lockDependency('link:./missing', "'@s/d'")}${lockDependency('link:./other')}`)}\n---\n${text}`,
    },
  ])(
    'lockfile（$name）に適用後の指定があれば、package.json の指定の代わりに確かめる',
    async ({ rewrite }) => {
      const good = lockImporters(`  .:\n${lockDependency('link:./good')}        x: y\n`);
      await expectPassed(placeLocked('link:./missing', good, rewrite));
      const missing = lockImporters(`  .:\n${lockDependency('file:./missing')}        x: y\n`);
      const { message } = await expectFailure(
        placeLocked('1.0.0', missing, rewrite),
        finishWith(1),
        'LinkTargetMissing',
      );
      expect(message).toContain('ありません: `"package.json の dep"`。');
    },
  );

  it('lockfile の引用符の付いた名前・場所・指定も読む', async () => {
    const quoted = lockImporters(`  .:\n${lockDependency("'link:./it''s: here'")}`);
    await expectPassed(placeLocked('link:./missing', quoted));
    const quotedMissing = lockImporters(`  .:\n${lockDependency("'link:./it''s: gone'")}`);
    await expectFailure(placeLocked('1.0.0', quotedMissing), finishWith(0), 'LinkTargetMissing');
    const scoped = lockImporters(`  .:\n${lockDependency('link:./missing', "'@s/d'")}`);
    const { message } = await expectFailure(
      placeLocked('1.0.0', scoped),
      finishWith(0),
      'LinkTargetMissing',
    );
    expect(message).toContain('"package.json の @s/d"');

    const directory = placeLocked(
      '1.0.0',
      lockImporters(`  .: {}\n\n  'it''s: here':\n${lockDependency('link:../good')}`),
    );
    placeJson(join(directory, "it's: here/package.json"), { dependencies: { dep: 'link:./no' } });
    await expectPassed(directory);
  });

  it('適用後の指定は、パッケージごとに分けて使う', async () => {
    const directory = placeLocked(
      'link:./good',
      lockImporters(
        `  .:\n${lockDependency('link:./good')}\n  packages/a:\n${lockDependency('link:./good')}\n  packages/b: {}\n`,
      ),
    );
    ['a', 'b', 'c'].forEach((name) => {
      placeJson(join(directory, `packages/${name}/package.json`), {
        dependencies: { dep: 'link:./missing' },
      });
    });
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain(
      'ありません: `"packages/a/package.json の dep"`, `"packages/c/package.json の dep"`。',
    );
  });

  it('lockfile のほかの節の名前と同じ場所にある見本は、package.json のとおりに確かめる', async () => {
    const importers = lockImporters(`  .:\n${lockDependency('link:./good')}`);
    const directory = placeLocked(
      'link:./good',
      `catalogs:\n  default:\n    dep:\n      specifier: 1.0.0\n      version: 1.0.0\n\n${importers}`,
    );
    ['default', 'importers'].forEach((name) => {
      placeJson(join(directory, name, 'package.json'), { dependencies: { dep: 'link:./missing' } });
    });
    const { message } = await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
    expect(message).toContain(
      'ありません: `"default/package.json の dep"`, `"importers/package.json の dep"`。',
    );
  });

  it('下の階層の lockfile は、適用後の指定として使わない', async () => {
    const directory = createTempDir();
    placeJson(join(directory, 'package.json'), { dependencies: { dep: 'link:./missing' } });
    mkdirSync(join(directory, 'good'));
    place(
      join(directory, 'fixtures/pnpm-lock.yaml'),
      lockImporters(`  .:\n${lockDependency('link:./good')}`),
    );
    await expectFailure(directory, finishWith(0), 'LinkTargetMissing');
  });

  it('lockfile のディレクトリの依存は、置き換えで入ったものも、lockfile の場所から先を確かめる', async () => {
    const entry = (key: string, directory: string): string =>
      `  ${key}:\n    resolution: {directory: ${directory}, type: directory}\n\n`;
    const importers = `  .:\n${lockDependency('1.0.0')}`;
    const existing = [
      entry('dep@file:good', 'good'),
      entry("'quoted@file:it''s: here'", "'it''s: here'"),
    ].join('');
    await expectPassed(placeLocked('1.0.0', lockImporters(importers, existing)));
    const gone = [
      existing,
      entry('dep@file:go@ne', 'go@ne'),
      entry("'@s/other@file:no: where'", "'no: where'"),
    ].join('');
    const { message } = await expectFailure(
      placeLocked('1.0.0', lockImporters(importers, gone)),
      finishWith(1, { stderr: 'Error: ERR_PNPM_FS_PACKLIST_IO' }),
      'LinkTargetMissing',
    );
    expect(message).toContain(
      'ありません: `"pnpm-lock.yaml の dep"`, `"pnpm-lock.yaml の @s/other"`。',
    );
  });

  it('install の間に lockfile を読めなくなったら、確かめられないと伝える', async () => {
    const directory = placeLocked('1.0.0', lockImporters('  .: {}\n'));
    const exec: ExecRunner = (params) => {
      rmSync(join(directory, 'pnpm-lock.yaml'));
      symlinkSync('missing', join(directory, 'pnpm-lock.yaml'));
      return finishInstalled(directory)(params);
    };
    const error = await expectFailure(directory, exec, 'Unverifiable');
    expect(error.unredactedOutput).toContain('ENOENT');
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
    const projects = [
      directory,
      join(directory, 'packages/a'),
      `${directory}-2`,
      dirname(directory),
    ];
    projects.forEach((project) => {
      mkdirSync(project, { recursive: true });
    });
    const exec = finishInstalled(directory, projects);
    const { message } = await expectFailure(directory, exec, 'ProjectOutside');
    expect(message).toContain('そこにも書き込みました');
    expect(message).toContain(`\`"../${basename(directory)}-2"\`, \`".."\``);
    expect(message).not.toContain('packages/a');
  });

  it('install の間に場所が消えたら、確かめられないと伝える', async () => {
    const directory = createTempDir();
    const exec: ExecRunner = (params) => {
      rmSync(directory, { recursive: true });
      return finishWith(0)(params);
    };
    const error = await expectFailure(directory, exec, 'Unverifiable');
    expect(error.message).toContain('install は終わりましたが');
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
