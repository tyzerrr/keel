import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { errAsync, ResultAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runExec } from './runner.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';
import { PackageJsonVersionSchema, VerifyCheckResultSchema } from './verify.type.ts';
import { runKeelTypecheck } from './verify-keel-typecheck.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keelRootDir = resolve(cliPackageDir, '../..');
const keelTsc = join(cliPackageDir, 'node_modules', '.bin', 'tsc');
const keelTypeScriptVersion = PackageJsonVersionSchema.parse(
  JSON.parse(
    readFileSync(join(cliPackageDir, 'node_modules', 'typescript', 'package.json'), 'utf8'),
  ),
).version;

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-typecheck-'));
  tempDirs.push(dir);
  return dir;
};

const writeProjectFile = (cwd: string, path: string, content: string): void => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

const createProject = (files: Readonly<Record<string, string>>): string => {
  const cwd = createTempDir();
  Object.entries(files).forEach(([path, content]) => {
    writeProjectFile(cwd, path, content);
  });
  return cwd;
};

const listTree = (cwd: string): readonly string[] =>
  readdirSync(cwd, { recursive: true, encoding: 'utf8' }).toSorted();

const typecheck = async (cwd: string, exec: ExecRunner) =>
  (await runKeelTypecheck(exec, DirectoryPathSchema.parse(cwd)))._unsafeUnwrap();

type FakeExit = { readonly exitCode: number; readonly stdout?: string; readonly stderr?: string };

const newTsconfigExec = (
  exits: Readonly<Record<string, FakeExit>> = {},
): {
  readonly calls: ExecParams[];
  readonly events: string[];
  readonly exec: ExecRunner;
} => {
  const calls: ExecParams[] = [];
  const events: string[] = [];
  const exec: ExecRunner = (params) => {
    const tsconfig = params.args[1] ?? '';
    calls.push(params);
    events.push(`start ${tsconfig}`);
    const { exitCode, stdout = '', stderr = '' } = exits[tsconfig] ?? { exitCode: 0 };
    return ResultAsync.fromSafePromise(
      new Promise<void>((done) => {
        setImmediate(() => {
          events.push(`end ${tsconfig}`);
          done();
        });
      }),
    ).andThen(() =>
      validateZodSchema(CheckResultSchema, {
        status: exitCode === 0 ? 'passed' : 'failed',
        ok: exitCode === 0,
        name: params.name,
        durationMs: 7,
        exitCode,
        stdout,
        stderr,
      }).mapErr(newInternalError),
    );
  };
  return { calls, events, exec };
};

const FOUR_TSCONFIGS = {
  'packages/shared/tsconfig.json': '{}',
  'e2e/tsconfig.json': '{}',
  'apps/web/tsconfig.json': '{}',
  'apps/api/tsconfig.json': '{}',
};
const FOUR_PATHS = [
  'apps/api/tsconfig.json',
  'apps/web/tsconfig.json',
  'e2e/tsconfig.json',
  'packages/shared/tsconfig.json',
];

const BASE_TSCONFIG_JSON = JSON.stringify({
  compilerOptions: {
    target: 'ES2024',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
  },
});
const WORKSPACE_TSCONFIG_JSON = JSON.stringify({
  extends: '../../tsconfig.base.json',
  include: ['src'],
});
const SOUND_PROJECT = {
  'tsconfig.base.json': BASE_TSCONFIG_JSON,
  'apps/api/tsconfig.json': WORKSPACE_TSCONFIG_JSON,
  'apps/api/src/amount.ts': 'export const amount: number = 1;\n',
};
const BROKEN_PROJECT = {
  ...SOUND_PROJECT,
  'apps/api/src/amount.ts': "export const amount: number = '1';\n",
};

const copyCliWithout = (missing: readonly string[]): string => {
  const cliDir = join(createTempDir(), 'keel', 'packages', 'cli');
  cpSync(join(cliPackageDir, 'src'), join(cliDir, 'src'), {
    recursive: true,
    filter: (path) => !path.endsWith('.test.ts'),
  });
  writeFileSync(join(cliDir, 'package.json'), '{ "type": "module" }');
  mkdirSync(join(cliDir, 'node_modules'));
  readdirSync(join(cliPackageDir, 'node_modules'))
    .filter((name) => !missing.includes(name))
    .forEach((name) => {
      symlinkSync(join(cliPackageDir, 'node_modules', name), join(cliDir, 'node_modules', name));
    });
  return cliDir;
};

const writePassingTsc = (binDir: string): void => {
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, 'tsc'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(binDir, 'tsc'), 0o755);
};

const typecheckWithCopiedCli = (params: {
  readonly cliDir: string;
  readonly cwd: string;
  readonly pathDir: string;
}) => {
  const urlOf = (name: string): string =>
    JSON.stringify(pathToFileURL(join(params.cliDir, 'src', name)).href);
  const script = [
    `import { runKeelTypecheck } from ${urlOf('verify-keel-typecheck.ts')};`,
    `import { runExec } from ${urlOf('runner.ts')};`,
    'const result = await runKeelTypecheck(runExec, process.argv[1]);',
    'console.log(JSON.stringify(result.match((check) => check, (error) => error)));',
  ].join('\n');
  const { stdout } = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, params.cwd],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${params.pathDir}${delimiter}${process.env.PATH ?? ''}` },
    },
  );
  return VerifyCheckResultSchema.parse(JSON.parse(stdout));
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('型チェックする tsconfig', () => {
  it('apps/*・packages/*・e2e の直下の tsconfig を、パスの順に 1 回ずつ渡す', async () => {
    const { calls, exec } = newTsconfigExec();

    await typecheck(createProject(FOUR_TSCONFIGS), exec);

    expect(calls.map(({ args }) => args[1])).toEqual(FOUR_PATHS);
  });

  it('同じ場所に在る tsconfig.json 以外の名前の tsconfig も渡す', async () => {
    const { calls, exec } = newTsconfigExec();

    await typecheck(
      createProject({ 'apps/api/tsconfig.json': '{}', 'apps/api/tsconfig.build.json': '{}' }),
      exec,
    );

    expect(calls.map(({ args }) => args[1])).toEqual([
      'apps/api/tsconfig.build.json',
      'apps/api/tsconfig.json',
    ]);
  });

  it.each([
    ['tsconfig.base.json'],
    ['node_modules/some-package/tsconfig.json'],
    ['apps/node_modules/tsconfig.json'],
    ['packages/shared/node_modules/tsconfig.json'],
    ['packages/shared/dist/tsconfig.json'],
    ['apps/api/src/tsconfig.json'],
  ])('%s は渡さない', async (path) => {
    const { calls, exec } = newTsconfigExec();

    await typecheck(createProject({ 'apps/api/tsconfig.json': '{}', [path]: '{}' }), exec);

    expect(calls.map(({ args }) => args[1])).toEqual(['apps/api/tsconfig.json']);
  });
});

describe('起動するコマンド', () => {
  it('動いている CLI 自身の node_modules/.bin の tsc を、案件のルートで起動する', async () => {
    const cwd = createProject({ 'apps/api/tsconfig.json': '{}' });
    writePassingTsc(join(cwd, 'node_modules', '.bin'));
    const { calls, exec } = newTsconfigExec();

    await typecheck(cwd, exec);

    expect(calls.map((call) => ({ command: call.command, cwd: call.cwd }))).toEqual([
      { command: keelTsc, cwd },
    ]);
  });

  it('ファイルを書き出さない引数と、読みやすい出力の引数で起動する', async () => {
    const { calls, exec } = newTsconfigExec();

    await typecheck(createProject({ 'apps/api/tsconfig.json': '{}' }), exec);

    expect(calls[0]?.args).toEqual([
      '-p',
      'apps/api/tsconfig.json',
      '--noEmit',
      '--composite',
      'false',
      '--incremental',
      'false',
      '--pretty',
      'false',
    ]);
  });

  it('渡す環境変数を増やさず、時間切れも既定のままにする', async () => {
    const { calls, exec } = newTsconfigExec();

    await typecheck(createProject({ 'apps/api/tsconfig.json': '{}' }), exec);

    expect(calls[0]).toMatchObject({ timeoutMs: 300_000 });
    expect(calls[0]?.passEnv).toBeUndefined();
  });

  it('前の tsconfig が終わってから次を始める', async () => {
    const { events, exec } = newTsconfigExec();

    await typecheck(createProject(FOUR_TSCONFIGS), exec);

    expect(events).toEqual(FOUR_PATHS.flatMap((path) => [`start ${path}`, `end ${path}`]));
  });
});

describe('結果のまとめ方', () => {
  it('全部の tsconfig が通れば passed にし、tsconfig ごとの行と TypeScript の版を出す', async () => {
    const { exec } = newTsconfigExec();

    const check = await typecheck(createProject(FOUR_TSCONFIGS), exec);

    expect(check).toMatchObject({
      status: 'passed',
      ok: true,
      name: 'typecheck:keel',
      exitCode: 0,
      durationMs: 28,
      stderr: '',
    });
    expect(check.stdout.split('\n')).toEqual([
      ...FOUR_PATHS.map((path) => `[${path}] 終了コード 0`),
      `keel が持っている TypeScript ${keelTypeScriptVersion} で 4 件の tsconfig を型チェックしました`,
    ]);
  });

  it('途中の tsconfig が落ちても残りを流し、failed と最初の 0 でない終了コードを返す', async () => {
    const { calls, exec } = newTsconfigExec({
      'apps/web/tsconfig.json': { exitCode: 2 },
      'e2e/tsconfig.json': { exitCode: 1 },
    });

    const check = await typecheck(createProject(FOUR_TSCONFIGS), exec);

    expect(calls).toHaveLength(4);
    expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
  });

  it('落ちた tsconfig だけを、終了コードと TypeScript の版と一緒に stderr へ並べる', async () => {
    const { exec } = newTsconfigExec({
      'apps/web/tsconfig.json': { exitCode: 2 },
      'packages/shared/tsconfig.json': { exitCode: 1 },
    });

    const check = await typecheck(createProject(FOUR_TSCONFIGS), exec);

    expect(check.stderr).toContain(`TypeScript ${keelTypeScriptVersion}`);
    expect(check.stderr.split('\n').slice(1)).toEqual([
      '- apps/web/tsconfig.json（終了コード 2）',
      '- packages/shared/tsconfig.json（終了コード 1）',
    ]);
  });

  it('tsc の標準出力と標準エラーを、その tsconfig の行のすぐ後に置く', async () => {
    const { exec } = newTsconfigExec({
      'apps/api/tsconfig.json': { exitCode: 2, stdout: 'error TS2322', stderr: 'out of memory' },
    });

    const check = await typecheck(createProject(FOUR_TSCONFIGS), exec);

    expect(check.stdout.split('\n').slice(0, 4)).toEqual([
      '[apps/api/tsconfig.json] 終了コード 2',
      'error TS2322',
      'out of memory',
      '[apps/web/tsconfig.json] 終了コード 0',
    ]);
  });

  it('exec が失敗を返したら、その失敗をそのまま返す', async () => {
    const cause = newInternalError('spawn に失敗');

    const result = await runKeelTypecheck(
      () => errAsync(cause),
      DirectoryPathSchema.parse(createProject(FOUR_TSCONFIGS)),
    );

    expect(result._unsafeUnwrapErr()).toEqual(cause);
  });
});

describe('対象外と準備の失敗', () => {
  it('keel 自身では、理由と根拠つきで省く', async () => {
    const { calls, exec } = newTsconfigExec();

    const check = await typecheck(keelRootDir, exec);

    expect(check).toMatchObject({
      status: 'skipped',
      name: 'typecheck:keel',
      reason: 'keel 自身は案件の形ではないため対象外です',
      basis: 'keel-itself',
    });
    expect(calls).toEqual([]);
  });

  it('決まった場所に tsconfig が 1 つも無ければ、理由つきで省く', async () => {
    const { calls, exec } = newTsconfigExec();

    const check = await typecheck(createProject({ 'tsconfig.base.json': '{}' }), exec);

    expect(check).toMatchObject({
      status: 'skipped',
      reason: 'apps/*・packages/*・e2e の直下に tsconfig*.json が 1 つも無いため対象外です',
    });
    expect(calls).toEqual([]);
  });

  it('案件のファイルを一覧できなければ、省かずに準備の失敗にする', async () => {
    const { exec } = newTsconfigExec();

    const check = await typecheck(join(createTempDir(), 'missing'), exec);

    expect(check).toMatchObject({
      status: 'failed',
      exitCode: 2,
      stderr: expect.stringContaining('読み込めません'),
    });
  });

  it('keel の側に tsc が無ければ、案件や PATH の tsc を使わずに準備の失敗にする', () => {
    const cwd = createProject(BROKEN_PROJECT);
    const pathDir = createTempDir();
    writePassingTsc(join(cwd, 'node_modules', '.bin'));
    writePassingTsc(pathDir);

    const check = typecheckWithCopiedCli({ cliDir: copyCliWithout(['.bin']), cwd, pathDir });

    expect(check).toMatchObject({
      status: 'failed',
      exitCode: 2,
      stderr: expect.stringContaining('keel の側に tsc が見つかりません'),
    });
  });

  it('keel の側の TypeScript の版を読めなければ、準備の失敗にする', () => {
    const check = typecheckWithCopiedCli({
      cliDir: copyCliWithout(['typescript']),
      cwd: createProject(SOUND_PROJECT),
      pathDir: createTempDir(),
    });

    expect(check).toMatchObject({
      status: 'failed',
      exitCode: 2,
      stderr: expect.stringContaining('keel の側の TypeScript の版を読めません'),
    });
  });
});

describe('本物の tsc', () => {
  it('型エラーが在れば、TS のコードとファイル名を出して失敗する', async () => {
    const check = await typecheck(createProject(BROKEN_PROJECT), runExec);

    expect(check).toMatchObject({ status: 'failed', ok: false });
    expect(check.stdout).toContain('apps/api/src/amount.ts(1,14): error TS2322');
  });

  it('型エラーが無ければ通る', async () => {
    const check = await typecheck(createProject(SOUND_PROJECT), runExec);

    expect(check).toMatchObject({ status: 'passed', exitCode: 0 });
  });

  it('案件の node_modules の tsc と typescript を差し替えても、keel の側の版で型エラーを報告する', async () => {
    const cwd = createProject({
      ...BROKEN_PROJECT,
      'node_modules/typescript/package.json': '{ "name": "typescript", "version": "0.0.1" }',
    });
    writePassingTsc(join(cwd, 'node_modules', '.bin'));

    const check = await typecheck(cwd, runExec);

    expect(check.status).toBe('failed');
    expect(check.stdout).toContain('error TS2322');
    expect(check.stdout).toContain(`TypeScript ${keelTypeScriptVersion} で`);
  });

  it.each([
    ['書き出す設定', { outDir: 'out', declaration: true }],
    ['incremental', { incremental: true }],
    ['composite', { composite: true }],
  ])('tsconfig が%sでも、案件の中にファイルを作らない', async (_label, compilerOptions) => {
    const cwd = createProject({
      ...SOUND_PROJECT,
      'apps/api/tsconfig.json': JSON.stringify({
        extends: '../../tsconfig.base.json',
        include: ['src'],
        compilerOptions,
      }),
    });
    const before = listTree(cwd);

    const check = await typecheck(cwd, runExec);

    expect(check.status).toBe('passed');
    expect(listTree(cwd)).toEqual(before);
  });
});
