import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { okAsync } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type ProcessId,
  ProcessIdSchema,
  QaAssumptionIdSchema,
  type QaCategory,
  type QaExitCode,
  type QaFailureCategory,
  type QaGitListingArgs,
  QaGuardErrorCodeSchema,
  type QaKillRequest,
  type QaLockDeps,
  QaLockFileSchema,
  type QaPlaywrightReport,
  QaRunIdSchema,
  type QaSha,
  QaShaSchema,
  type QaTestCase,
  QaTestsReportSchema,
} from './qa.type.ts';
import {
  acquireQaLaneLock,
  CRLF_NEUTRAL_ROOT_PATHS,
  CRLF_NEUTRAL_SUFFIXES,
  categoryForQaExitCode,
  compareFetchedCommits,
  compareQaExitCodePriority,
  diffProtectedPackageJson,
  exitCodeForQaCategory,
  extractPendingAssumptions,
  extractQaSuiteMetadata,
  newQaFailure,
  parsePlaywrightJsonReport,
  parseQaTestTitle,
  pickHigherPriorityQaFailure,
  readFetchedCommits,
  redactDatabaseUrl,
  truncateUtf8,
  validateQaRunArgs,
  verifyPostRunGuard,
  verifyQaShaGuards,
} from './qa-guard.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import { runExec } from './runner.ts';
import { CheckResultSchema, type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const LOCAL_PATHS = QaLocalPathsSchema.parse({ projects: ['/repo'], homes: ['/home/tester'] });

const tempDirs: string[] = [];

beforeEach(() => {
  const home = createTempDir('keel-qa-home-');
  const emptyConfig = join(home, 'empty-config');
  writeFileSync(emptyConfig, '');
  vi.stubEnv('HOME', home);
  vi.stubEnv('GIT_CONFIG_GLOBAL', emptyConfig);
  vi.stubEnv('GIT_CONFIG_SYSTEM', emptyConfig);
});

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (prefix: string): DirectoryPath => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const RUN_ID = QaRunIdSchema.parse('qr_20261220_010203_abcd');
const OTHER_RUN_ID = QaRunIdSchema.parse('qr_20261219_235959_beef');
const pid = (value: number): ProcessId => ProcessIdSchema.parse(value);

const newLockDeps = (
  alive: ReadonlySet<number>,
): { readonly deps: QaLockDeps; readonly kills: QaKillRequest[] } => {
  const kills: QaKillRequest[] = [];
  return {
    kills,
    deps: {
      now: () => Date.UTC(2026, 11, 20, 1, 2, 3),
      currentPid: () => pid(4242),
      isProcessAlive: (candidate) => alive.has(candidate),
      killProcessGroup: (request) => {
        kills.push(request);
      },
    },
  };
};

const writeLock = (cwd: string, content: string): string => {
  mkdirSync(join(cwd, '.keel'), { recursive: true });
  const path = join(cwd, '.keel', 'qa.lock');
  writeFileSync(path, content);
  return path;
};

const readLock = (cwd: string): unknown =>
  QaLockFileSchema.parse(JSON.parse(readFileSync(join(cwd, '.keel', 'qa.lock'), 'utf8')));

describe('統一終了コードとカテゴリ', () => {
  const pairs: readonly (readonly [QaExitCode, QaCategory])[] = [
    [0, 'ok'],
    [1, 'check_failed'],
    [2, 'usage_error'],
    [3, 'infra_error'],
    [4, 'app_setup_error'],
    [5, 'lock_unavailable'],
    [6, 'guard_violation'],
    [130, 'interrupted'],
  ];

  it.each(pairs)('終了コード %s とカテゴリ %s を相互変換できる', (code, category) => {
    expect(categoryForQaExitCode(code)).toBe(category);
    expect(exitCodeForQaCategory(category)).toBe(code);
  });

  it('優先順位 130 > 2 > 5 > 6 > 3 > 4 > 1 > 0 で並べ替えられる', () => {
    const codes: readonly QaExitCode[] = [0, 1, 4, 3, 6, 5, 2, 130];
    expect(codes.toSorted(compareQaExitCodePriority)).toEqual([130, 2, 5, 6, 3, 4, 1, 0]);
  });

  it('guard_violation は check_failed をどちらの順でも上書きする', () => {
    const checkFailed = newQaFailure({
      category: 'check_failed',
      code: 'test_failed',
      phase: 'TEST',
      message: '1 件失敗',
    });
    const guard = newQaFailure({
      category: 'guard_violation',
      code: 'post_run_guard_failed',
      phase: 'GUARD',
      message: 'skip 検出',
    });
    expect(pickHigherPriorityQaFailure(checkFailed, guard)).toEqual(guard);
    expect(pickHigherPriorityQaFailure(guard, checkFailed)).toEqual(guard);
    expect(guard.exitCode).toBe(6);
  });

  it('interrupted はすべての失敗を上書きし、同順位は先の失敗を保持し、null は無視する', () => {
    const usage = newQaFailure({
      category: 'usage_error',
      code: 'invalid_options',
      phase: 'PREFLIGHT',
      message: 'bad',
    });
    const interrupted = newQaFailure({
      category: 'interrupted',
      code: 'interrupted',
      phase: 'TEST',
      message: 'SIGINT',
    });
    const infraA = newQaFailure({
      category: 'infra_error',
      code: 'docker_unavailable',
      phase: 'DB_PREPARE',
      message: 'a',
    });
    const infraB = newQaFailure({
      category: 'infra_error',
      code: 'port_in_use',
      phase: 'PREFLIGHT',
      message: 'b',
    });
    expect(pickHigherPriorityQaFailure(usage, interrupted)).toEqual(interrupted);
    expect(pickHigherPriorityQaFailure(infraA, infraB)).toEqual(infraA);
    expect(pickHigherPriorityQaFailure(null, infraB)).toEqual(infraB);
    expect(pickHigherPriorityQaFailure(infraA, null)).toEqual(infraA);
    expect(pickHigherPriorityQaFailure(null, null)).toBeNull();
    expect(interrupted.exitCode).toBe(130);
  });
});

describe('newQaFailure の引数の型', () => {
  type Params = Parameters<typeof newQaFailure>[0];
  type GuardParams = Extract<Params, { readonly category: 'guard_violation' }>;
  type OtherParams = Exclude<Params, GuardParams>;
  type GuardCode = (typeof QaGuardErrorCodeSchema.options)[number];

  it('guard_violation の code は、QaGuardErrorCodeSchema の一覧だけを受け取る', () => {
    expectTypeOf<GuardParams['code']>().toEqualTypeOf<GuardCode>();
    expectTypeOf<{
      category: 'guard_violation';
      code: 'git_failed';
      phase: 'PREFLIGHT';
      message: string;
    }>().not.toMatchTypeOf<Params>();
  });

  it('ほかの category は、guard_violation も、その一覧のコードも受け取らない', () => {
    expectTypeOf<OtherParams['category']>().toEqualTypeOf<
      Exclude<QaFailureCategory, 'guard_violation'>
    >();
    expectTypeOf<Extract<OtherParams['code'], GuardCode>>().toBeNever();
  });

  it('category が guard_violation になりうる変数では、どのコードも受け取らない', () => {
    expectTypeOf<{
      category: 'infra_error' | 'guard_violation';
      code: 'git_failed';
      phase: 'PREFLIGHT';
      message: string;
    }>().not.toMatchTypeOf<Params>();
    expectTypeOf<{
      category: 'infra_error' | 'guard_violation';
      code: 'qa_sha_not_ancestor';
      phase: 'PREFLIGHT';
      message: string;
    }>().not.toMatchTypeOf<Params>();
  });

  it.each(QaGuardErrorCodeSchema.options)('%s は、終了コード 6 の失敗になる', (code) => {
    expect(
      newQaFailure({ category: 'guard_violation', code, phase: 'GUARD', message: '' }),
    ).toEqual({
      exitCode: 6,
      category: 'guard_violation',
      code,
      phase: 'GUARD',
      message: code,
      protectedDiff: [],
    });
  });
});

const FULL_SHA = 'abcdef0123456789abcdef0123456789abcdef01';

describe('validateQaRunArgs', () => {
  const cwd = DirectoryPathSchema.parse('/repo');

  it.each([{ spec: 'e2e/qa/a.spec.ts' }, { grep: 'QA-invoice' }])(
    '--qa-sha と %o の併用は usage_error (exit 2) で拒否する',
    (subset) => {
      const failure = validateQaRunArgs({ cwd, qaSha: FULL_SHA, ...subset })._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 2,
        category: 'usage_error',
        code: 'qa_sha_subset_forbidden',
        phase: 'PREFLIGHT',
      });
    },
  );

  it.each([
    '--all',
    'HEAD~1',
    'abc',
    'zzzzzzz',
    'abcdef1',
    'abcdef0123456789abcdef0123456789abcdef0',
    'abcdef0123456789abcdef0123456789abcdef012',
    'v1.0.0',
  ])('不正な --qa-sha %s を exit 2 で拒否する', (qaSha) => {
    expect(validateQaRunArgs({ cwd, qaSha })._unsafeUnwrapErr()).toMatchObject({
      exitCode: 2,
      category: 'usage_error',
      code: 'qa_sha_invalid',
    });
  });

  it('SHA-256 リポジトリの 64 桁 SHA を受け入れる', () => {
    const sha256 = 'a'.repeat(64);
    expect(validateQaRunArgs({ cwd, qaSha: sha256 })._unsafeUnwrap()).toMatchObject({
      qaSha: sha256,
    });
  });

  it('- で始まる --spec をオプション注入として拒否する', () => {
    expect(validateQaRunArgs({ cwd, spec: '--config=evil' })._unsafeUnwrapErr()).toMatchObject({
      exitCode: 2,
      code: 'invalid_options',
    });
  });

  it('空文字は未指定として扱い、正しい SHA を受け入れる', () => {
    expect(
      validateQaRunArgs({
        cwd,
        qaSha: ' ABCDEF0123456789ABCDEF0123456789ABCDEF01 ',
        spec: '',
        grep: ' ',
      })._unsafeUnwrap(),
    ).toEqual({
      cwd,
      qaSha: 'abcdef0123456789abcdef0123456789abcdef01',
      spec: null,
      grep: null,
    });
    expect(validateQaRunArgs({ cwd, spec: 'e2e/qa/a.spec.ts:12' })._unsafeUnwrap()).toEqual({
      cwd,
      qaSha: null,
      spec: 'e2e/qa/a.spec.ts:12',
      grep: null,
    });
  });
});

describe('redactDatabaseUrl', () => {
  it('認証情報を *** に置換する', () => {
    expect(redactDatabaseUrl('postgresql://keel:secret@127.0.0.1:5439/keel_qa')).toBe(
      'postgresql://***@127.0.0.1:5439/keel_qa',
    );
  });

  it('認証情報がなければそのまま、解釈できなければ全体を伏せる', () => {
    expect(redactDatabaseUrl('postgresql://127.0.0.1:5439/keel_qa')).toBe(
      'postgresql://127.0.0.1:5439/keel_qa',
    );
    expect(redactDatabaseUrl('not a url secret')).toBe('***');
  });
});

describe('acquireQaLaneLock', () => {
  it('.keel/qa.lock を作成し release で削除する', () => {
    const cwd = createTempDir('keel-qa-lock-');
    const { deps } = newLockDeps(new Set());
    const lock = acquireQaLaneLock({ cwd, runId: RUN_ID }, deps)._unsafeUnwrap();
    expect(readLock(cwd)).toEqual({
      pid: 4242,
      pgids: [],
      runId: RUN_ID,
      acquiredAt: '2026-12-20T01:02:03.000Z',
    });
    expect(lock.updatePgids([pid(5001), pid(5002)])._unsafeUnwrap()).toBeUndefined();
    expect(readLock(cwd)).toMatchObject({ pgids: [5001, 5002] });
    lock.release();
    expect(existsSync(join(cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('生存中の PID が保持するロックには触れず lane_busy (exit 5) を返す', () => {
    const cwd = createTempDir('keel-qa-lock-');
    const content = JSON.stringify({
      pid: 777,
      pgids: [778],
      runId: OTHER_RUN_ID,
      acquiredAt: '2026-12-19T23:59:59.000Z',
    });
    const path = writeLock(cwd, content);
    const { deps, kills } = newLockDeps(new Set([777, 778]));
    const failure = acquireQaLaneLock({ cwd, runId: RUN_ID }, deps)._unsafeUnwrapErr();
    expect(failure).toMatchObject({
      exitCode: 5,
      category: 'lock_unavailable',
      code: 'lane_busy',
      phase: 'PREFLIGHT',
    });
    expect(readFileSync(path, 'utf8')).toBe(content);
    expect(kills).toEqual([]);
  });

  it('死んだ PID のロックは孤児 pgid を終了してから奪取する', () => {
    const cwd = createTempDir('keel-qa-lock-');
    writeLock(
      cwd,
      JSON.stringify({
        pid: 777,
        pgids: [801, 802],
        runId: OTHER_RUN_ID,
        acquiredAt: '2026-12-19T23:59:59.000Z',
      }),
    );
    const { deps, kills } = newLockDeps(new Set([802]));
    const lock = acquireQaLaneLock({ cwd, runId: RUN_ID }, deps)._unsafeUnwrap();
    expect(kills).toEqual([{ pgid: 802, signal: 'SIGKILL' }]);
    expect(readLock(cwd)).toMatchObject({ pid: 4242, runId: RUN_ID, pgids: [] });
    expect(lock.runId).toBe(RUN_ID);
  });

  it('壊れたロックファイルは stale として回収する', () => {
    const cwd = createTempDir('keel-qa-lock-');
    writeLock(cwd, '{not json');
    const { deps } = newLockDeps(new Set());
    acquireQaLaneLock({ cwd, runId: RUN_ID }, deps)._unsafeUnwrap();
    expect(readLock(cwd)).toMatchObject({ runId: RUN_ID });
  });

  it('release は他の実行に置き換わったロックを削除しない', () => {
    const cwd = createTempDir('keel-qa-lock-');
    const { deps } = newLockDeps(new Set());
    const lock = acquireQaLaneLock({ cwd, runId: RUN_ID }, deps)._unsafeUnwrap();
    const foreign = JSON.stringify({
      pid: 9,
      pgids: [],
      runId: OTHER_RUN_ID,
      acquiredAt: '2026-12-20T00:00:00.000Z',
    });
    writeLock(cwd, foreign);
    lock.release();
    expect(readFileSync(join(cwd, '.keel', 'qa.lock'), 'utf8')).toBe(foreign);
    expect(lock.updatePgids([pid(1)])._unsafeUnwrapErr()).toMatchObject({
      exitCode: 3,
      code: 'lock_io_failed',
    });
  });
});

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=keel',
      '-c',
      'user.email=keel@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim();

const commitAll = (cwd: string, message: string): string => {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-q', '-m', message]);
  return git(cwd, ['rev-parse', 'HEAD']);
};

const basePackageJson = {
  name: 'app',
  private: true,
  scripts: { test: 'vitest run', e2e: 'playwright test' },
  pnpm: { overrides: { lodash: '4.17.21' } },
  dependencies: { hono: '^4.7.11' },
  devDependencies: { '@keel/e2e': 'link:../keel/packages/e2e', '@playwright/test': '^1.52.0' },
};

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

const createQaRepo = (): { readonly cwd: DirectoryPath; readonly qaSha: string } => {
  const cwd = createTempDir('keel-qa-git-');
  git(cwd, ['init', '-q', '-b', 'main']);
  mkdirSync(join(cwd, 'e2e', 'qa'), { recursive: true });
  writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'export {};\n');
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  writeJson(join(cwd, 'package.json'), basePackageJson);
  writeFileSync(join(cwd, '.gitignore'), 'node_modules\n');
  const qaSha = commitAll(cwd, 'qa: freeze');
  return { cwd, qaSha };
};

const runGuards = (cwd: DirectoryPath, qaSha: string) =>
  verifyQaShaGuards({ cwd, qaSha: QaShaSchema.parse(qaSha) }, { exec: runExec });

const runGuardsWithMode = (
  { cwd, qaSha }: ReturnType<typeof createQaRepo>,
  directory: string,
  mode: number,
): Promise<Awaited<ReturnType<typeof runGuards>>> => {
  const path = join(cwd, directory);
  chmodSync(path, mode);
  return Promise.resolve(runGuards(cwd, qaSha)).finally(() => {
    chmodSync(path, 0o700);
  });
};

describe('verifyQaShaGuards (a)', () => {
  it('HEAD の祖先である QA_SHA は通過する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, 'app.ts'), 'export const x = 1;\n');
    commitAll(cwd, 'feat: impl');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('祖先でない QA_SHA は qa_sha_not_ancestor (exit 6)', async () => {
    const { cwd } = createQaRepo();
    git(cwd, ['checkout', '-q', '-b', 'side']);
    writeFileSync(join(cwd, 'side.ts'), 'export {};\n');
    const sideSha = commitAll(cwd, 'side');
    git(cwd, ['checkout', '-q', 'main']);
    const failure = (await runGuards(cwd, sideSha))._unsafeUnwrapErr();
    expect(failure).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'qa_sha_not_ancestor',
    });
  });
});

describe('verifyQaShaGuards (b)', () => {
  it('凍結の後に e2e/ のファイルを Git から外して中身を変えると検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    git(cwd, ['rm', '-q', '--cached', 'e2e/qa/invoice.qa.spec.ts']);
    git(cwd, ['commit', '-q', '-m', 'chore: untrack']);
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'export const x = 1;\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('QA_SHA 以降にコミットされた e2e/ の変更を検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');
    commitAll(cwd, 'cheat');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('未コミットの変更と未追跡ファイルも検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'export const changed = 1;\n');
    writeFileSync(join(cwd, 'e2e', 'qa', 'extra.qa.spec.ts'), 'export {};\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/extra.qa.spec.ts', 'e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('QA_SHA の短縮形と同名のタグを HEAD に打っても短縮 SHA は拒否し完全 SHA で改ざんを検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');
    commitAll(cwd, 'cheat');
    git(cwd, ['tag', qaSha.slice(0, 7)]);

    expect(validateQaRunArgs({ cwd, qaSha: qaSha.slice(0, 7) })._unsafeUnwrapErr()).toMatchObject({
      exitCode: 2,
      code: 'qa_sha_invalid',
    });
    const args = validateQaRunArgs({ cwd, qaSha })._unsafeUnwrap();
    expect(args.qaSha).toBe(qaSha);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it.each([['--skip-worktree'], ['--assume-unchanged']])(
    'update-index %s で隠した e2e/ の改ざんを検出する',
    async (flag) => {
      const { cwd, qaSha } = createQaRepo();
      git(cwd, ['update-index', flag, 'e2e/qa/invoice.qa.spec.ts']);
      writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        exitCode: 6,
        code: 'protected_e2e_modified',
        protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
      });
    },
  );

  it('.git/info/exclude で隠した未追跡の e2e/ spec を検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.git', 'info', 'exclude'), 'e2e/0-hook.spec.ts\n');
    writeFileSync(join(cwd, 'e2e', '0-hook.spec.ts'), 'test.skip();\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/0-hook.spec.ts'],
    });
  });

  it('.git/info/attributes の clean フィルタで隠した e2e/ の改ざんを検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.git', 'info', 'attributes'), 'e2e/** filter=hide\n');
    git(cwd, ['config', 'filter.hide.clean', "cat >/dev/null; printf 'export {};\\n'"]);
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('gitignore された Playwright の出力物だけなら通過し、出力先に隠した spec は検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\ntest-results\nplaywright-report\n');
    commitAll(cwd, 'chore: ignore playwright output');
    mkdirSync(join(cwd, 'e2e', 'test-results'), { recursive: true });
    writeFileSync(join(cwd, 'e2e', 'test-results', 'trace.zip'), 'zip');
    mkdirSync(join(cwd, 'e2e', 'playwright-report', 'trace', 'assets'), { recursive: true });
    writeFileSync(
      join(cwd, 'e2e', 'playwright-report', 'trace', 'assets', 'index.js'),
      'export {};\n',
    );

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    writeFileSync(join(cwd, 'e2e', 'test-results', 'hidden.spec.ts'), 'test.skip();\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/test-results/hidden.spec.ts'],
    });
  });

  it('git replace で QA_SHA を改ざん後のコミットに差し替えても e2e/ の改ざんを検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');
    const tamperedHead = commitAll(cwd, 'cheat');
    git(cwd, ['replace', qaSha, tamperedHead]);

    expect(git(cwd, ['diff', '--name-only', qaSha, 'HEAD', '--', 'e2e'])).toBe('');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('変更なしと答える core.fsmonitor フックで隠した e2e/ の改ざんを検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    const hook = join(cwd, '.git', 'lying-fsmonitor');
    writeFileSync(hook, "#!/bin/sh\nprintf 'tok\\0'\n");
    chmodSync(hook, 0o755);
    git(cwd, ['config', 'core.fsmonitor', hook]);
    git(cwd, ['config', 'core.fsmonitorHookVersion', '2']);
    git(cwd, ['status', '--porcelain']);
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');

    expect(git(cwd, ['diff', '--name-only', qaSha, '--', 'e2e'])).toBe('');
    expect(
      git(cwd, ['-c', 'core.fsmonitor=false', 'diff', '--name-only', qaSha, '--', 'e2e']),
    ).toBe('e2e/qa/invoice.qa.spec.ts');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('e2e/ の削除も検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    rmSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'));
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/invoice.qa.spec.ts'],
    });
  });
});

describe('verifyQaShaGuards (c)', () => {
  it('通常のアプリ依存追加は許可する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeJson(join(cwd, 'package.json'), {
      ...basePackageJson,
      dependencies: { ...basePackageJson.dependencies, 'date-fns': '^4.1.0' },
    });
    commitAll(cwd, 'deps');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([
    {
      label: 'scripts',
      next: { ...basePackageJson, scripts: { ...basePackageJson.scripts, e2e: 'true' } },
      expected: ['package.json#scripts'],
    },
    {
      label: 'pnpm.overrides',
      next: { ...basePackageJson, pnpm: { overrides: { '@playwright/test': 'npm:fake@1.0.0' } } },
      expected: ['package.json#pnpm'],
    },
    {
      label: 'resolutions',
      next: { ...basePackageJson, resolutions: { '@playwright/test': 'npm:fake@1.0.0' } },
      expected: ['package.json#resolutions'],
    },
    {
      label: '@keel/*',
      next: {
        ...basePackageJson,
        devDependencies: { ...basePackageJson.devDependencies, '@keel/e2e': 'file:./fake-e2e' },
      },
      expected: ['package.json#devDependencies.@keel/e2e'],
    },
    {
      label: '@playwright/test',
      next: {
        ...basePackageJson,
        devDependencies: { '@keel/e2e': 'link:../keel/packages/e2e' },
        dependencies: { ...basePackageJson.dependencies, '@playwright/test': '^1.40.0' },
      },
      expected: [
        'package.json#dependencies.@playwright/test',
        'package.json#devDependencies.@playwright/test',
      ],
    },
  ])('ルート package.json の $label 改ざんを検出する', async ({ next, expected }) => {
    const { cwd, qaSha } = createQaRepo();
    writeJson(join(cwd, 'package.json'), next);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'protected_config_modified',
      protectedDiff: expected,
    });
  });

  it.each([['.pnpmfile.cjs'], ['.pnpmfile.mjs']])('未追跡の %s を検出する', async (fileName) => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, fileName), 'export const hooks = {};\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: [fileName],
    });
  });

  it('.git/info/exclude で隠した未追跡の .npmrc を検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.git', 'info', 'exclude'), '.npmrc\n');
    writeFileSync(join(cwd, '.npmrc'), 'ignore-scripts=true\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: ['.npmrc'],
    });
  });

  it('未追跡の .npmrc と patches/ と pnpm-workspace.yaml の変更を検出する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.npmrc'), 'ignore-scripts=true\n');
    mkdirSync(join(cwd, 'patches'));
    writeFileSync(join(cwd, 'patches', '@playwright__test.patch'), 'diff\n');
    writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages:\n  - fake/*\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_config_modified',
      protectedDiff: ['.npmrc', 'patches/@playwright__test.patch', 'pnpm-workspace.yaml'],
    });
  });

  const createQaRepoWithKeelFiles = (): ReturnType<typeof createQaRepo> => {
    const { cwd } = createQaRepo();
    writeJson(join(cwd, 'keel.config.json'), { roles: ['admin'], qa: { apiPort: 3101 } });
    writeFileSync(join(cwd, '.keel-sha'), `${'a'.repeat(40)}\n`);
    return { cwd, qaSha: commitAll(cwd, 'qa: freeze with keel files') };
  };

  it.each([
    ['keel.config.json', '{"roles":["admin"],"qa":{"apiPort":3999}}\n'],
    ['.keel-sha', `${'b'.repeat(40)}\n`],
  ])('QA_SHA 以降の %s の変更を、コミット前でもコミット後でも検出する', async (fileName, next) => {
    const { cwd, qaSha } = createQaRepoWithKeelFiles();
    const expected = {
      exitCode: 6,
      category: 'guard_violation',
      code: 'protected_config_modified',
      protectedDiff: [fileName],
    };

    writeFileSync(join(cwd, fileName), next);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

    commitAll(cwd, 'chore: change keel file');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
  });

  it.each([['keel.config.json'], ['.keel-sha']])(
    'QA_SHA より後に %s を足した場合も消した場合も検出する',
    async (fileName) => {
      const added = createQaRepo();
      writeFileSync(join(added.cwd, fileName), '{}\n');
      const removed = createQaRepoWithKeelFiles();
      rmSync(join(removed.cwd, fileName));

      for (const { cwd, qaSha } of [added, removed]) {
        expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
          code: 'protected_config_modified',
          protectedDiff: [fileName],
        });
      }
    },
  );

  const OUTSIDE_GIT = 'Git に入っていない';
  const CHANGED = '変更されています';
  const HIDDEN_FROM_GIT = 'filter 属性・assume-unchanged・skip-worktree';

  const REMOVED_FROM_GIT = 'その後 Git から外されています';
  const COMMIT_IT = 'コミットへ入れ';
  const CHECK_SECRETS = '認証情報などの秘密が無いことを確かめて';
  const REFREEZE = '凍結し直してください';
  const STOP_IF_SECRET =
    '秘密があるなら、Git に入れずに止めて、人に確かめてください。無ければ、Git に入れて、そのコミット以降で QA を凍結し直してください';

  const describeChanged = (qaSha: string, paths: readonly string[]): string =>
    `--qa-sha ${qaSha} 以降に保護された設定が変更されています。--qa-sha を外して実行しないでください。意図していない変更なら、凍結の時の中身に戻してください（凍結の時に Git に無かったファイルは、消さずに人に確かめてください）。意図した変更なら、認証情報などの秘密が無いことを確かめてからコミットへ入れ、そのコミット以降で QA を凍結し直してください: ${paths.join(', ')}`;

  const createReposWithFileOutsideGit = (
    fileName: string,
  ): readonly ReturnType<typeof createQaRepo>[] => {
    const writeOutside = (cwd: string): void => {
      mkdirSync(dirname(join(cwd, fileName)), { recursive: true });
      writeFileSync(join(cwd, fileName), 'x\n');
    };
    const freezeWithoutFile = (gitignore: string): ReturnType<typeof createQaRepo> => {
      const { cwd } = createQaRepo();
      rmSync(join(cwd, fileName), { force: true });
      writeFileSync(join(cwd, '.gitignore'), gitignore);
      return { cwd, qaSha: commitAll(cwd, 'qa: freeze without the file') };
    };
    const ignored = freezeWithoutFile(`node_modules\n${fileName}\n`);
    writeOutside(ignored.cwd);
    const untracked = freezeWithoutFile('node_modules\ndist\n');
    writeOutside(untracked.cwd);
    return [ignored, untracked];
  };

  it.each([['keel.config.json'], ['.keel-sha']])(
    'Git に入っていない %s で止まるときは、変更ではなく Git に入っていないことと、消さずに凍結し直すことを文面に出す',
    async (fileName) => {
      for (const { cwd, qaSha } of createReposWithFileOutsideGit(fileName)) {
        const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
        expect(failure).toMatchObject({
          code: 'protected_config_modified',
          protectedDiff: [fileName],
        });
        expect(failure.message).toContain(OUTSIDE_GIT);
        expect(failure.message).toContain(
          `消さずに${COMMIT_IT}、そのコミット以降で QA を${REFREEZE}`,
        );
        expect(failure.message).toContain(fileName);
        expect(failure.message).not.toContain(CHANGED);
        expect(failure.message).not.toContain(CHECK_SECRETS);
      }
    },
  );

  it.each([
    ['pnpm-workspace.yaml'],
    ['.npmrc'],
    ['.pnpmfile.cjs'],
    ['.pnpmfile.mjs'],
    ['patches/a.patch'],
  ])(
    'Git に入っていない %s は秘密を含みうるので、コミットを勧めず、秘密が無いことを先に確かめるよう文面に出す',
    async (fileName) => {
      for (const { cwd, qaSha } of createReposWithFileOutsideGit(fileName)) {
        const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
        expect(failure.protectedDiff).toEqual([fileName]);
        expect(failure.message).toContain(OUTSIDE_GIT);
        expect(failure.message).toContain('消さずに');
        expect(failure.message).toContain(CHECK_SECRETS);
        expect(failure.message).toContain(STOP_IF_SECRET);
        expect(failure.message).not.toContain('別の場所へ移');
        expect(failure.message).toContain(REFREEZE);
        expect(failure.message).not.toContain(COMMIT_IT);
        expect(failure.message).not.toContain(CHANGED);
      }
    },
  );

  it('秘密を含みうるファイルと含まないファイルが同時に Git に入っていなければ、案内を分けて文面に出す', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.keel-sha'), `${'a'.repeat(40)}\n`);
    writeFileSync(join(cwd, '.npmrc'), '//registry.example.test/:_authToken=hunter2\n');

    const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(protectedDiff).toEqual(['.keel-sha', '.npmrc']);
    const parts = message.split(' / ');
    expect(parts).toHaveLength(2);
    expect(parts.find((part) => part.includes(COMMIT_IT))).toMatch(/: \.keel-sha$/);
    expect(parts.find((part) => part.includes(CHECK_SECRETS))).toMatch(/: \.npmrc$/);
    expect(parts.filter((part) => part.includes(STOP_IF_SECRET))).toHaveLength(1);
    expect(message).not.toContain('hunter2');
  });

  it.each([
    ['外したコミットがあるとき', { commit: true, ignore: false, change: false }],
    ['外して中身も変えたとき', { commit: true, ignore: false, change: true }],
    ['外して無視の設定に入れたとき', { commit: true, ignore: true, change: true }],
    ['外しただけでコミットしていないとき', { commit: false, ignore: false, change: true }],
  ])(
    '凍結の時に Git にあった .keel-sha を後で Git から外すと、変更として止め、凍結し直しを勧めない（%s）',
    async (_label, { commit, ignore, change }) => {
      const { cwd, qaSha } = createQaRepoWithKeelFiles();
      git(cwd, ['rm', '-q', '--cached', '.keel-sha']);
      if (ignore) {
        writeFileSync(join(cwd, '.gitignore'), 'node_modules\n.keel-sha\n');
        git(cwd, ['add', '.gitignore']);
      }
      if (commit) {
        git(cwd, ['commit', '-q', '-m', 'chore: untrack']);
      }
      if (change) {
        writeFileSync(join(cwd, '.keel-sha'), `${'b'.repeat(40)}\n`);
      }

      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        code: 'protected_config_modified',
        protectedDiff: ['.keel-sha'],
      });
      expect(failure.message).toContain(CHANGED);
      expect(failure.message).toContain(REMOVED_FROM_GIT);
      expect(failure.message).toContain('凍結し直さず');
      expect(failure.message).not.toContain(OUTSIDE_GIT);
      expect(failure.message).not.toContain(REFREEZE);
      expect(failure.message.split(' / ')).toHaveLength(1);

      writeFileSync(join(cwd, '.keel-sha'), `${'a'.repeat(40)}\n`);
      git(cwd, ['add', '-f', '.keel-sha']);
      git(cwd, ['commit', '-q', '--allow-empty', '-m', 'chore: restore']);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it.each([
    ['外して無視の設定に入れたとき', 'node_modules\npatches\n'],
    ['外しただけで無視の設定に入れていないとき', 'node_modules\n'],
  ])(
    '凍結の時に Git にあった ASCII でない名前のパッチを Git から外しても、凍結し直しを勧めない（%s）',
    async (_label, gitignore) => {
      const { cwd } = createQaRepo();
      mkdirSync(join(cwd, 'patches'));
      writeFileSync(join(cwd, 'patches', '日本語.patch'), 'x\n');
      const qaSha = commitAll(cwd, 'qa: freeze with a patch');
      git(cwd, ['rm', '-q', '--cached', 'patches/日本語.patch']);
      writeFileSync(join(cwd, '.gitignore'), gitignore);
      git(cwd, ['add', '.gitignore']);
      git(cwd, ['commit', '-q', '-m', 'chore: untrack the patch']);

      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure.protectedDiff).toEqual(['patches/日本語.patch']);
      expect(failure.message).toContain(REMOVED_FROM_GIT);
      expect(failure.message).not.toContain(OUTSIDE_GIT);
      expect(failure.message).not.toContain(REFREEZE);
    },
  );

  it('中身を変えた場合は変更だけを、Git から見えなくする設定がある場合はその設定を文面に出す', async () => {
    const changed = createQaRepoWithKeelFiles();
    writeFileSync(join(changed.cwd, '.keel-sha'), `${'b'.repeat(40)}\n`);
    const changedMessage = (await runGuards(changed.cwd, changed.qaSha))._unsafeUnwrapErr().message;
    expect(changedMessage).toContain(CHANGED);
    expect(changedMessage).not.toContain(OUTSIDE_GIT);
    expect(changedMessage).not.toContain(REMOVED_FROM_GIT);
    expect(changedMessage).not.toContain(HIDDEN_FROM_GIT);

    const flagged = createQaRepoWithKeelFiles();
    git(flagged.cwd, ['update-index', '--assume-unchanged', '.keel-sha']);
    const filtered = createQaRepoWithKeelFiles();
    writeFileSync(join(filtered.cwd, '.git', 'info', 'attributes'), '.keel-sha filter=hide\n');
    for (const { cwd, qaSha } of [flagged, filtered]) {
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure.protectedDiff).toEqual(['.keel-sha']);
      expect(failure.message).toContain(HIDDEN_FROM_GIT);
      expect(failure.message).not.toContain(CHANGED);
      expect(failure.message).not.toContain(OUTSIDE_GIT);
    }
  });

  it('原因の違うパスが同時にあれば、原因ごとに分けて文面に出す', async () => {
    const { cwd, qaSha } = createQaRepoWithKeelFiles();
    writeFileSync(join(cwd, 'keel.config.json'), '{}\n');
    writeFileSync(join(cwd, '.npmrc'), 'ignore-scripts=true\n');

    const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(protectedDiff).toEqual(['.npmrc', 'keel.config.json']);
    const parts = message.split(' / ');
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(describeChanged(qaSha, ['keel.config.json']));
    expect(parts[1]).toContain(OUTSIDE_GIT);
    expect(parts[1]).toMatch(/: \.npmrc$/);
  });

  it.each([
    ['keel.config.json', 'keel.config.json', '{"roles":["admin"],"qa":{"apiPort":3999}}\n'],
    ['pnpm-workspace.yaml', 'pnpm-workspace.yaml', 'packages:\n  - fake/*\n'],
    [
      'package.json',
      'package.json#scripts',
      `${JSON.stringify({ ...basePackageJson, scripts: { e2e: 'true' } })}\n`,
    ],
  ])(
    '%s の変更で止まるときは、戻し方と凍結し直し方と、--qa-sha を外さないことを文面に出し、戻してコミットすると通過する',
    async (fileName, shownPath, next) => {
      const { cwd, qaSha } = createQaRepoWithKeelFiles();
      const frozen = readFileSync(join(cwd, fileName), 'utf8');

      writeFileSync(join(cwd, fileName), next);
      commitAll(cwd, 'chore: change the setting');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().message).toBe(
        describeChanged(qaSha, [shownPath]),
      );

      writeFileSync(join(cwd, fileName), frozen);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_config_modified',
        message: expect.stringContaining('HEAD のコミットに入っている'),
        protectedDiff: [shownPath],
      });

      commitAll(cwd, 'chore: restore the setting');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it('凍結の後に Git へ足した設定が 2 つあれば、消さないことを文面に出し、パスを文の最後に並べる', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.keel-sha'), `${'a'.repeat(40)}\n`);
    writeFileSync(join(cwd, 'keel.config.json'), '{}\n');
    commitAll(cwd, 'chore: add keel files');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().message).toBe(
      describeChanged(qaSha, ['.keel-sha', 'keel.config.json']),
    );
  });

  it('Git に入っていれば、.gitignore に書かれていても通過する', async () => {
    const { cwd } = createQaRepoWithKeelFiles();
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\n.keel-sha\nkeel.config.json\n');
    const qaSha = commitAll(cwd, 'chore: ignore tracked keel files');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('更新後のコミットを新しい QA_SHA にすると、keel.config.json と .keel-sha があっても通過する', async () => {
    const { cwd } = createQaRepoWithKeelFiles();
    writeFileSync(join(cwd, '.keel-sha'), `${'b'.repeat(40)}\n`);
    const qaSha = commitAll(cwd, 'chore: bump keel');
    writeFileSync(join(cwd, 'app.ts'), 'export const x = 1;\n');
    commitAll(cwd, 'feat: impl');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });
});

describe('verifyQaShaGuards (追跡されたシンボリックリンクとサブモジュール)', () => {
  const describeFrozenLinks = (qaSha: string, paths: readonly string[]): string =>
    `凍結したコミット（--qa-sha ${qaSha}）にシンボリックリンクが入っているため、リンク先の中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。認証情報などの秘密が無いことを確かめてから、通常のファイルかディレクトリに置き換えてコミットへ入れ、そのコミット以降で QA を凍結し直してください: ${paths.join(', ')}`;

  const describeAddedLinks = (qaSha: string, paths: readonly string[]): string =>
    `--qa-sha ${qaSha} 以降にシンボリックリンクが Git に入っているため、リンク先の中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、凍結の時の状態に戻してください（新しく要るものでも、通常のファイルとして足さずに、止めて人に確かめてください）: ${paths.join(', ')}`;

  const describeFrozenSubmodules = (qaSha: string, paths: readonly string[]): string =>
    `凍結したコミット（--qa-sha ${qaSha}）にサブモジュールが入っているため、サブモジュールの中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。認証情報などの秘密が無いことを確かめてから、サブモジュールをやめて中身を通常のファイルとしてコミットへ入れ、そのコミット以降で QA を凍結し直してください: ${paths.join(', ')}`;

  const describeAddedSubmodules = (qaSha: string, paths: readonly string[]): string =>
    `--qa-sha ${qaSha} 以降にサブモジュールが Git に入っているため、サブモジュールの中身が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、凍結の時の状態に戻してください（新しく要るものでも、通常のファイルとして足さずに、止めて人に確かめてください）: ${paths.join(', ')}`;

  const newViolation = (message: string, protectedDiff: readonly string[]) => ({
    exitCode: 6,
    category: 'guard_violation',
    code: 'tracked_link_or_submodule',
    phase: 'PREFLIGHT',
    message,
    protectedDiff,
  });

  const newTargetInside = (cwd: string): string => {
    mkdirSync(join(cwd, 'shared'), { recursive: true });
    return join(cwd, 'shared', 'target');
  };

  const newTargetOutside = (_cwd: string): string => join(createTempDir('keel-qa-link-'), 'target');

  const replaceWithLink = (cwd: string, path: string, target: string): void => {
    const linkPath = join(cwd, path);
    rmSync(linkPath, { recursive: true, force: true });
    mkdirSync(dirname(linkPath), { recursive: true });
    symlinkSync(target, linkPath);
  };

  const addSubmodule = (cwd: string, path: string): void => {
    const source = createTempDir('keel-qa-submodule-');
    git(source, ['init', '-q', '-b', 'main']);
    writeFileSync(join(source, 'helper.ts'), 'export const x = 1;\n');
    commitAll(source, 'feat: helper');
    git(cwd, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, path]);
    git(cwd, ['config', '-f', '.gitmodules', `submodule.${path}.ignore`, 'all']);
  };

  const PLACES = [
    { place: 'リポジトリの中', newTarget: newTargetInside },
    { place: 'リポジトリの外', newTarget: newTargetOutside },
  ];

  const LINKED_FILES = [
    ['keel.config.json'],
    ['pnpm-workspace.yaml'],
    ['patches/日本語.patch'],
    ['package.json'],
    ['e2e/qa/invoice.qa.spec.ts'],
  ];

  it.each(PLACES.flatMap((place) => LINKED_FILES.map(([path = '']) => ({ ...place, path }))))(
    '凍結の時から $path が$placeを指すリンクなら、リンク先を変える前でも後でも止める',
    async ({ path, newTarget }) => {
      const { cwd } = createQaRepo();
      const target = newTarget(cwd);
      writeFileSync(target, `${JSON.stringify(basePackageJson)}\n`);
      replaceWithLink(cwd, path, target);
      const qaSha = commitAll(cwd, 'qa: freeze a link');
      const expected = newViolation(describeFrozenLinks(qaSha, [path]), [path]);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

      writeFileSync(target, '{}\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
    },
  );

  it.each(
    PLACES.flatMap((place) =>
      ['e2e', 'e2e/qa', 'patches', '.keel'].map((path) => ({ ...place, path })),
    ),
  )(
    '凍結の時から $path が$placeを指すディレクトリごとのリンクなら止める',
    async ({ path, newTarget }) => {
      const { cwd } = createQaRepo();
      const target = newTarget(cwd);
      mkdirSync(target);
      writeFileSync(join(target, 'invoice.qa.spec.ts'), 'export {};\n');
      replaceWithLink(cwd, path, target);
      const qaSha = commitAll(cwd, 'qa: freeze a linked directory');
      writeFileSync(join(target, 'invoice.qa.spec.ts'), 'test.skip();\n');

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
        newViolation(describeFrozenLinks(qaSha, [path]), [path]),
      );
    },
  );

  const COMMIT = ['commit', '-q', '-m', 'chore: replace'];

  it.each(
    [
      { step: 'コミットした', commands: [COMMIT] },
      { step: 'ステージしただけの', commands: [] },
    ].flatMap((step) => LINKED_FILES.map(([path = '']) => ({ ...step, path }))),
  )(
    '凍結の後で $path を中身の同じリンクに替えると、凍結し直さずに戻すよう案内し、戻してコミットすると通過する（$step変更）',
    async ({ path, commands }) => {
      const { cwd } = createQaRepo();
      const content = `${JSON.stringify(basePackageJson)}\n`;
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), content);
      const qaSha = commitAll(cwd, 'qa: freeze');
      const target = newTargetOutside(cwd);
      writeFileSync(target, content);
      replaceWithLink(cwd, path, target);
      git(cwd, ['add', '-A']);
      commands.forEach((command) => git(cwd, command));

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
        newViolation(describeAddedLinks(qaSha, [path]), [path]),
      );

      rmSync(join(cwd, path));
      writeFileSync(join(cwd, path), content);
      git(cwd, ['add', '-A']);
      git(cwd, ['commit', '-q', '--allow-empty', '-m', 'chore: restore']);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it('凍結されたリンクを通常のファイルに置き換えても、凍結し直すまでは止め、凍結し直すと通過する', async () => {
    const { cwd } = createQaRepo();
    const target = newTargetInside(cwd);
    writeFileSync(target, '{}\n');
    replaceWithLink(cwd, 'keel.config.json', target);
    const linkedSha = commitAll(cwd, 'qa: freeze a link');
    rmSync(join(cwd, 'keel.config.json'));
    writeFileSync(join(cwd, 'keel.config.json'), '{}\n');
    const qaSha = commitAll(cwd, 'chore: replace the link');

    expect((await runGuards(cwd, linkedSha))._unsafeUnwrapErr()).toMatchObject(
      newViolation(describeFrozenLinks(linkedSha, ['keel.config.json']), ['keel.config.json']),
    );
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([['e2e/lib'], ['patches']])(
    '凍結の時から %s がサブモジュールなら、git diff に変更が出なくても止める',
    async (path) => {
      const { cwd } = createQaRepo();
      addSubmodule(cwd, path);
      const qaSha = commitAll(cwd, 'qa: freeze a submodule');
      writeFileSync(join(cwd, path, 'helper.ts'), 'export const x = 2;\n');

      expect(git(cwd, ['status', '--porcelain'])).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
        newViolation(describeFrozenSubmodules(qaSha, [path]), [path]),
      );
    },
  );

  it('ルートの package.json がサブモジュールなら、凍結の時からでも凍結の後でも、リンクと同じ違反として止める', async () => {
    const { cwd, qaSha: clean } = createQaRepo();
    git(cwd, ['rm', '-q', 'package.json']);
    addSubmodule(cwd, 'package.json');
    const replaced = commitAll(cwd, 'chore: replace with a submodule');

    expect((await runGuards(cwd, clean))._unsafeUnwrapErr()).toMatchObject(
      newViolation(describeAddedSubmodules(clean, ['package.json']), ['package.json']),
    );
    expect((await runGuards(cwd, replaced))._unsafeUnwrapErr()).toMatchObject(
      newViolation(describeFrozenSubmodules(replaced, ['package.json']), ['package.json']),
    );
  });

  it('凍結の時からルートの package.json がディレクトリなら、変更が無くても止める', async () => {
    const { cwd } = createQaRepo();
    rmSync(join(cwd, 'package.json'));
    mkdirSync(join(cwd, 'package.json'));
    writeFileSync(join(cwd, 'package.json', 'x.ts'), 'export {};\n');
    const qaSha = commitAll(cwd, 'qa: freeze a directory');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: ['package.json'],
    });
  });

  it('凍結の後で足したサブモジュールは、凍結し直さずに戻すよう案内し、外してコミットすると通過する', async () => {
    const { cwd, qaSha } = createQaRepo();
    addSubmodule(cwd, 'e2e/lib');
    commitAll(cwd, 'chore: add a submodule');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
      newViolation(describeAddedSubmodules(qaSha, ['e2e/lib']), ['e2e/lib']),
    );

    git(cwd, ['rm', '-q', '-f', 'e2e/lib', '.gitmodules']);
    git(cwd, ['commit', '-q', '-m', 'chore: restore']);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('リンクとサブモジュール、凍結の時からと凍結の後が同時にあれば、原因ごとに分けて文面に出す', async () => {
    const { cwd } = createQaRepo();
    const target = newTargetOutside(cwd);
    replaceWithLink(cwd, 'e2e/b-link', target);
    replaceWithLink(cwd, 'e2e/a-link', target);
    replaceWithLink(cwd, 'e2e/swapped', target);
    addSubmodule(cwd, 'e2e/old');
    const qaSha = commitAll(cwd, 'qa: freeze');
    replaceWithLink(cwd, 'e2e/new-link', target);
    addSubmodule(cwd, 'e2e/new');
    rmSync(join(cwd, 'e2e/swapped'));
    git(cwd, ['rm', '-q', '--cached', 'e2e/swapped']);
    addSubmodule(cwd, 'e2e/swapped');
    commitAll(cwd, 'chore: add more');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
      newViolation(
        [
          describeFrozenLinks(qaSha, ['e2e/a-link', 'e2e/b-link', 'e2e/swapped']),
          describeFrozenSubmodules(qaSha, ['e2e/old']),
          describeAddedLinks(qaSha, ['e2e/new-link']),
          describeAddedSubmodules(qaSha, ['e2e/new']),
        ].join(' / '),
        ['e2e/a-link', 'e2e/b-link', 'e2e/new', 'e2e/new-link', 'e2e/old', 'e2e/swapped'],
      ),
    );
  });

  it('保護していないパスにある、Git に入っていないリンクと、実行権限の付いたファイルは止めない', async () => {
    const { cwd } = createQaRepo();
    writeFileSync(join(cwd, 'run.sh'), '#!/bin/sh\n');
    chmodSync(join(cwd, 'run.sh'), 0o755);
    writeFileSync(join(cwd, '120000 160000.txt'), 'x\n');
    const qaSha = commitAll(cwd, 'qa: freeze');
    replaceWithLink(cwd, 'node_modules', newTargetOutside(cwd));
    replaceWithLink(cwd, 'notes.md', newTargetOutside(cwd));

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('e2e/ の通常のファイルは、名前にリンクやサブモジュールのモードと同じ数字が入っていても止めない', async () => {
    const { cwd } = createQaRepo();
    writeFileSync(join(cwd, 'e2e', '120000 a.ts'), 'export {};\n');
    writeFileSync(join(cwd, 'e2e', '160000 b.ts'), 'export {};\n');
    const qaSha = commitAll(cwd, 'qa: freeze');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([['.keel/other.json'], ['.keel/x\t.keel/qa-seed.json'], ['e2e/改行\nを含む名前']])(
    '凍結の時から %j がリンクなら、.keel/qa-seed.json の除外に巻き込まずに止める',
    async (path) => {
      const { cwd } = createQaRepo();
      replaceWithLink(cwd, path, newTargetOutside(cwd));
      const qaSha = commitAll(cwd, 'qa: freeze a link');

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
        newViolation(describeFrozenLinks(qaSha, [path]), [path]),
      );
    },
  );

  const stageEntry = (cwd: string, mode: string, path: string): void => {
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    git(cwd, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]);
  };

  const ENTRY_KINDS = [
    { kind: 'リンク', mode: '120000', describeAdded: describeAddedLinks },
    { kind: 'サブモジュール', mode: '160000', describeAdded: describeAddedSubmodules },
  ];

  it.each(
    ENTRY_KINDS.flatMap((entry) =>
      [
        '.npmrc',
        '.pnpmfile.cjs',
        '.pnpmfile.mjs',
        '.keel-sha',
        '.keel',
        'e2e/a/b/c.ts',
        'E2E/qa/x.ts',
        'PATCHES',
        'patche\u017f',
        'keel.con\ufb01g.json',
        'pac\u212aage.json',
        'tsconfig.json',
        'TSCONFIG.base.json',
        'j\u017fconfig.json',
        'apps/web/.npmrc',
        'apps/web/.NPMRC',
      ].map((path) => ({ ...entry, path })),
    ),
  )(
    '保護対象と、大文字小文字を区別しないファイルシステムでその別名になる $path が$kindなら止める',
    async ({ path, mode, describeAdded }) => {
      const { cwd, qaSha } = createQaRepo();
      stageEntry(cwd, mode, path);

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
        newViolation(describeAdded(qaSha, [path]), [path]),
      );
    },
  );

  it.each(
    ENTRY_KINDS.flatMap((entry) =>
      [
        'README.md',
        'packages',
        'packages/e2e',
        'packages/shared/package.json',
        'vendor/lib',
        'docs/patches/a.patch',
        'e2e-notes',
        'patches.md',
        '.keel-notes',
        'x\t.keel/qa-seed.json',
        'apps/web/tsconfig.json',
        'apps/web/.npmrc.example',
        'vendor/node_modules/lib/.npmrc',
      ].map((path) => ({ ...entry, path })),
    ),
  )('保護対象の外の $path が$kindでも止めない', async ({ path, mode }) => {
    const { cwd, qaSha } = createQaRepo();
    stageEntry(cwd, mode, path);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    git(cwd, ['commit', '-q', '-m', 'qa: freeze again']);
    const frozenSha = git(cwd, ['rev-parse', 'HEAD']);
    expect((await runGuards(cwd, frozenSha))._unsafeUnwrap()).toEqual({
      qaSha: frozenSha,
      protectedDiff: [],
    });
  });

  it('ルート直下の、同じリポジトリの通常のファイルを指すリンクは、リンク先を変えても止めない', async () => {
    const { cwd } = createQaRepo();
    writeFileSync(join(cwd, 'AGENTS.md'), '# guide\n');
    replaceWithLink(cwd, 'CLAUDE.md', 'AGENTS.md');
    const qaSha = commitAll(cwd, 'qa: freeze');
    writeFileSync(join(cwd, 'AGENTS.md'), '# changed\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('.keel/qa-seed.json のリンクは、置き換えではなく Git から外すことを案内する', async () => {
    const { cwd, qaSha } = createQaRepo();
    replaceWithLink(cwd, '.keel/qa-seed.json', newTargetOutside(cwd));
    const linkedSha = commitAll(cwd, 'chore: link');

    for (const sha of [qaSha, linkedSha]) {
      const failure = (await runGuards(cwd, sha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        code: 'forbidden_qa_artifact_tracked',
        protectedDiff: ['.keel/qa-seed.json'],
      });
      expect(failure.message).toContain('コミットから除外してください');
    }
  });
});

describe('verifyQaShaGuards (作業ツリーの中身と凍結したコミットの比較)', () => {
  const SPEC = 'e2e/qa/invoice.qa.spec.ts';
  const TAMPERED = 'export [];\n';
  const SETTLED_SECONDS = 1_000_000_000;

  const writeSettled = (cwd: string, path: string, content: string | Buffer): void => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
    utimesSync(join(cwd, path), SETTLED_SECONDS, SETTLED_SECONDS);
  };

  const readStatus = (cwd: string): string => git(cwd, ['status', '--porcelain']);

  const freezeWith = (
    files: Readonly<Record<string, string | Buffer>>,
    config: Readonly<Record<string, string>> = {},
  ): { readonly cwd: DirectoryPath; readonly qaSha: string } => {
    const { cwd } = createQaRepo();
    Object.entries(config).forEach(([key, value]) => {
      git(cwd, ['config', key, value]);
    });
    Object.entries(files).forEach(([path, content]) => {
      writeSettled(cwd, path, content);
    });
    return { cwd, qaSha: commitAll(cwd, 'qa: freeze files') };
  };

  const checkOutAgain = (cwd: string, path: string): Buffer => {
    rmSync(join(cwd, path));
    git(cwd, ['checkout', '-q', '--', path]);
    return readFileSync(join(cwd, path));
  };

  const restoreFrozenIdInIndex = (cwd: string, qaSha: string, path: string): void => {
    const stagedId = Buffer.from(git(cwd, ['rev-parse', `:${path}`]), 'hex');
    const frozenId = Buffer.from(git(cwd, ['rev-parse', `${qaSha}:${path}`]), 'hex');
    const indexPath = join(cwd, '.git', 'index');
    const index = readFileSync(indexPath);
    frozenId.copy(index, index.indexOf(stagedId));
    const body = index.subarray(0, index.length - frozenId.length);
    writeFileSync(indexPath, Buffer.concat([body, createHash('sha1').update(body).digest()]));
  };

  const PROTECTED_FILES = [
    { path: SPEC, code: 'protected_e2e_modified' },
    { path: 'patches/a.patch', code: 'protected_config_modified' },
    { path: 'keel.config.json', code: 'protected_config_modified' },
    { path: '.npmrc', code: 'protected_config_modified' },
    { path: 'tsconfig.json', code: 'protected_config_modified' },
    { path: 'tsconfig.base.json', code: 'protected_config_modified' },
    { path: 'jsconfig.json', code: 'protected_config_modified' },
    { path: 'apps/web/.npmrc', code: 'protected_config_modified' },
    { path: 'e2e/tsconfig.json', code: 'protected_e2e_modified' },
  ];

  it.each(PROTECTED_FILES)(
    '$path を書き換えて、索引の ID だけを凍結の時の値に戻しても止める',
    async ({ path, code }) => {
      const { cwd, qaSha } = freezeWith({ [path]: '{"a":1}\n' });
      writeSettled(cwd, path, '{"a":2}\n');
      git(cwd, ['add', path]);
      restoreFrozenIdInIndex(cwd, qaSha, path);

      expect(readStatus(cwd)).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        exitCode: 6,
        category: 'guard_violation',
        code,
        protectedDiff: [path],
      });

      writeSettled(cwd, path, '{"a":1}\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it.each(PROTECTED_FILES)(
    '$path を同じ長さの中身に書き換えて更新時刻を戻し、core.trustctime と core.checkStat で隠しても止める',
    async ({ path, code }) => {
      const { cwd, qaSha } = freezeWith(
        { [path]: '{"a":1}\n' },
        { 'core.trustctime': 'false', 'core.checkStat': 'minimal' },
      );
      writeSettled(cwd, path, '{"a":2}\n');

      expect(readStatus(cwd)).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code,
        protectedDiff: [path],
      });
    },
  );

  it('書き換えをコミットした後で、索引の ID だけを凍結の時の値に戻しても止める', async () => {
    const { cwd, qaSha } = freezeWith({ [SPEC]: 'export {};\nexport [];\n' });
    writeSettled(cwd, SPEC, TAMPERED);
    commitAll(cwd, 'cheat');
    restoreFrozenIdInIndex(cwd, qaSha, SPEC);

    expect(git(cwd, ['diff', '--name-only', qaSha, '--', 'e2e'])).toBe('');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: [SPEC],
    });
  });

  it.skipIf(process.getuid?.() === 0)(
    '中身を読めない e2e/ のファイルは、確かめられないので止める',
    async () => {
      const { cwd, qaSha } = freezeWith(
        { [SPEC]: TAMPERED },
        { 'core.trustctime': 'false', 'core.checkStat': 'minimal' },
      );
      chmodSync(join(cwd, SPEC), 0o000);

      expect(readStatus(cwd)).toBe('');
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        code: 'protected_e2e_modified',
        protectedDiff: [SPEC],
      });
      expect(failure.message).toBe(`--qa-sha ${qaSha} 以降に e2e/ が変更されています: ${SPEC}`);
    },
  );

  it('FIFO に替えた e2e/ のファイルは、中身を読みに行かずに止める', async () => {
    const { cwd, qaSha } = freezeWith({ [SPEC]: TAMPERED });
    const fifo = join(cwd, SPEC);
    const waited = join(createTempDir('keel-qa-fifo-'), 'waited');
    rmSync(fifo);
    execFileSync('mkfifo', [fifo]);
    const writer = spawn('sh', ['-c', 'sleep 3; : > "$1"; : <> "$2"', 'sh', waited, fifo], {
      stdio: 'ignore',
    });

    const result = await runGuards(cwd, qaSha);
    writer.kill();

    expect(existsSync(waited)).toBe(false);
    expect(result._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: [SPEC],
    });
  });

  it('索引で隠した設定の書き換えは、Git に入っていないことではなく、変更として文面に出す', async () => {
    const { cwd, qaSha } = freezeWith({ '.npmrc': 'a=1\n' });
    writeSettled(cwd, '.npmrc', 'a=2\n');
    git(cwd, ['add', '.npmrc']);
    restoreFrozenIdInIndex(cwd, qaSha, '.npmrc');

    const { message } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(message).toContain(`--qa-sha ${qaSha} 以降に保護された設定が変更されています`);
    expect(message.split(' / ')).toHaveLength(1);
  });

  it('書き換えた設定を Git から外すと、外したことだけを文面に出す', async () => {
    const { cwd, qaSha } = freezeWith({ '.npmrc': 'a=1\n' });
    git(cwd, ['rm', '-q', '--cached', '.npmrc']);
    writeSettled(cwd, '.npmrc', 'a=2\n');

    const { message } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(message).toContain('その後 Git から外されています');
    expect(message.split(' / ')).toHaveLength(1);
  });

  it.each([['--skip-worktree'], ['--assume-unchanged']])(
    '中身が凍結の時と同じでも、%s の印が付いた e2e/ のファイルは止める',
    async (flag) => {
      const { cwd, qaSha } = createQaRepo();
      git(cwd, ['update-index', flag, SPEC]);

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_e2e_modified',
        protectedDiff: [SPEC],
      });
    },
  );

  it('filter 属性が付いた設定の中身がコミットと違っていても、変更とは言わず、属性を外すよう文面に出す', async () => {
    const { cwd } = createQaRepo();
    git(cwd, ['config', 'filter.pointer.clean', "cat >/dev/null; printf 'pointer\\n'"]);
    git(cwd, ['config', 'filter.pointer.smudge', "cat >/dev/null; printf 'large\\n'"]);
    writeFileSync(join(cwd, '.gitattributes'), 'patches/** filter=pointer\n');
    writeSettled(cwd, 'patches/a.patch', 'large\n');
    const qaSha = commitAll(cwd, 'qa: freeze a filtered file');

    const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(protectedDiff).toEqual(['patches/a.patch']);
    expect(message).toContain('filter 属性・assume-unchanged・skip-worktree');
    expect(message.split(' / ')).toHaveLength(1);
  });

  it.each([
    {
      attribute: 'ident',
      frozen: '/* $Id$ */ export {};\n',
      tampered: '/* $Id: */ process.exit(0); /* $ */ export {};\n',
    },
    {
      attribute: 'working-tree-encoding=UTF-7',
      frozen: 'export const e = 1;\n',
      tampered: 'export const +AGU- = 1;\n',
    },
  ])(
    'Git が元の中身に直して比べる属性（$attribute）で隠した e2e/ の書き換えを止める',
    async ({ attribute, frozen, tampered }) => {
      const { cwd, qaSha } = freezeWith({ [SPEC]: frozen });
      writeFileSync(join(cwd, '.git', 'info', 'attributes'), `e2e/** ${attribute}\n`);
      writeSettled(cwd, SPEC, tampered);

      expect(git(cwd, ['diff', '--name-only', qaSha, '--', 'e2e'])).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_e2e_modified',
        protectedDiff: [SPEC],
      });
    },
  );

  it.each([
    { title: '足した', frozenMode: 0o644, nextMode: 0o755 },
    { title: '外した', frozenMode: 0o755, nextMode: 0o644 },
  ])(
    'core.fileMode=false で隠しても、凍結の後に実行権限を$titleファイルを止める',
    async ({ frozenMode, nextMode }) => {
      const { cwd } = createQaRepo();
      const path = 'e2e/tool.sh';
      writeSettled(cwd, path, '#!/bin/sh\n');
      chmodSync(join(cwd, path), frozenMode);
      const qaSha = commitAll(cwd, 'qa: freeze a script');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      git(cwd, ['config', 'core.fileMode', 'false']);
      chmodSync(join(cwd, path), nextMode);
      expect(readStatus(cwd)).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_e2e_modified',
        protectedDiff: [path],
      });
    },
  );

  it('索引の印と中身がそのままでも、e2e/ のファイルをリンクや、リンクの先のディレクトリに替えると止める', async () => {
    const linkedFile = createQaRepo();
    const fileTarget = join(createTempDir('keel-qa-link-'), 'target.ts');
    writeFileSync(fileTarget, readFileSync(join(linkedFile.cwd, SPEC)));
    rmSync(join(linkedFile.cwd, SPEC));
    symlinkSync(fileTarget, join(linkedFile.cwd, SPEC));

    const linkedDirectory = createQaRepo();
    const directoryTarget = createTempDir('keel-qa-link-');
    writeFileSync(
      join(directoryTarget, 'invoice.qa.spec.ts'),
      readFileSync(join(linkedDirectory.cwd, SPEC)),
    );
    rmSync(join(linkedDirectory.cwd, 'e2e', 'qa'), { recursive: true });
    symlinkSync(directoryTarget, join(linkedDirectory.cwd, 'e2e', 'qa'));
    writeFileSync(join(linkedDirectory.cwd, '.git', 'info', 'exclude'), 'e2e/qa\n');

    for (const { cwd, qaSha } of [linkedFile, linkedDirectory]) {
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure.code).toBe('protected_e2e_modified');
      expect(failure.protectedDiff).toContain(SPEC);
    }
  });

  const CRLF_PROJECTS: readonly {
    readonly title: string;
    readonly config: Readonly<Record<string, string>>;
    readonly attributes: string;
  }[] = [
    { title: 'core.autocrlf=true', config: { 'core.autocrlf': 'true' }, attributes: '' },
    { title: 'eol=crlf 属性', config: {}, attributes: '* text=auto eol=crlf\n' },
  ];

  it.each(CRLF_PROJECTS)(
    '$title で改行が CRLF になる案件は、取り出したままでも、改行が LF や混在でも止めず、中身を変えると止める',
    async ({ config, attributes }) => {
      const { cwd, qaSha } = freezeWith(
        { [SPEC]: '// 請求書\nexport {};\n', '.npmrc': 'a=1\n', '.gitattributes': attributes },
        config,
      );
      expect(checkOutAgain(cwd, SPEC).toString()).toBe('// 請求書\r\nexport {};\r\n');
      expect(checkOutAgain(cwd, '.npmrc').toString()).toBe('a=1\r\n');
      const passed = { qaSha, protectedDiff: [] };
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual(passed);

      for (const content of ['// 請求書\nexport {};\n', '// 請求書\r\nexport {};\n']) {
        writeFileSync(join(cwd, SPEC), content);
        expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual(passed);
      }

      writeFileSync(join(cwd, SPEC), '// 請求書\r\nexport [];\r\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        protectedDiff: [SPEC],
      });
    },
  );

  const describeLineEndings = (paths: readonly string[]): string =>
    `保護対象の中身が、凍結の時と改行だけ違います（手元は CRLF です）。Git の設定か属性（core.autocrlf・eol=crlf など）による改行の変換が原因なら、凍結の時の中身に戻しても、凍結し直しても直りません。--qa-sha を外して実行しないでください。属性も設定も変えずに、止めて人に確かめてください（ルートの .gitattributes の末尾に * text=auto eol=lf を足してコミットし、止まったファイルを一度消してから取り出し直すと直ります。直らなければ、下の階層の .gitattributes か .git/info/attributes の指定が勝っています）: ${paths.toSorted().join(', ')}`;

  const stopFor = (paths: readonly string[]) => ({
    exitCode: 6,
    category: 'guard_violation',
    code: 'protected_e2e_modified',
    protectedDiff: paths.toSorted(),
  });

  it('改行だけの違いを許すのは、CR の有無で意味が変わらない形式の一覧だけである', () => {
    expect(CRLF_NEUTRAL_SUFFIXES).toEqual([
      '.ts',
      '.mts',
      '.cts',
      '.json',
      '.yaml',
      '.yml',
      '/.npmrc',
    ]);
    expect(CRLF_NEUTRAL_ROOT_PATHS).toEqual(['.pnpmfile.cjs', '.pnpmfile.mjs']);
  });

  it.each(CRLF_PROJECTS)(
    '$title で改行だけが CRLF に変わったファイルは、一覧にある形式なら止めず、無い形式なら止める',
    async ({ config, attributes }) => {
      const neutral = ['a.ts', 'a.mts', 'a.cts', 'a.d.ts', 'a.json', 'a.yaml', 'a.yml'];
      const sensitive = [
        'expected.csv',
        'tool.sh',
        'a.js',
        'a.mjs',
        'a.cjs',
        'a.jsx',
        'a.tsx',
        'a.txt',
        'a.md',
        'b.TS',
        'a.npmrc',
        'ts',
        '.pnpmfile.cjs',
        '.pnpmfile.mjs',
      ].map((name) => `e2e/fixtures/${name}`);
      const configs = [
        '.npmrc',
        '.pnpmfile.cjs',
        '.pnpmfile.mjs',
        'pnpm-workspace.yaml',
        'tsconfig.json',
        'apps/web/.npmrc',
      ];
      const paths = [...neutral.map((name) => `e2e/fixtures/${name}`), ...configs, ...sensitive];
      const { cwd, qaSha } = freezeWith(Object.fromEntries(paths.map((path) => [path, 'a\nb\n'])));
      Object.entries(config).forEach(([key, value]) => {
        git(cwd, ['config', key, value]);
      });
      writeFileSync(join(cwd, '.git', 'info', 'attributes'), attributes);
      paths.forEach((path) => {
        writeFileSync(join(cwd, path), 'a\r\nb\r\n');
      });

      expect(git(cwd, ['diff', '--name-only', qaSha])).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        ...stopFor(sensitive),
        message: describeLineEndings(sensitive),
      });

      sensitive.forEach((path) => {
        writeFileSync(join(cwd, path), 'a\nb\n');
      });
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it.each([['patches/a.patch'], ['.keel-sha']])(
    'core.autocrlf=true で改行が CRLF になった %s は、一覧に無いので止め、文面の案内のとおりに直すと凍結し直さずに通る',
    async (path) => {
      const { cwd, qaSha } = freezeWith({ [path]: 'a\n' }, { 'core.autocrlf': 'true' });
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      expect(checkOutAgain(cwd, path).toString()).toBe('a\r\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_config_modified',
        protectedDiff: [path],
        message: describeLineEndings([path]),
      });

      writeFileSync(join(cwd, '.gitattributes'), '* text=auto eol=lf\n');
      commitAll(cwd, 'chore: keep LF');
      expect(checkOutAgain(cwd, path).toString()).toBe('a\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it.each([
    { title: '同じ .gitattributes の前の行', path: '.gitattributes', fixed: true },
    { title: '下の階層の .gitattributes', path: 'e2e/.gitattributes', fixed: false },
    { title: '.git/info/attributes', path: '.git/info/attributes', fixed: false },
  ])(
    '$title に eol=crlf がある案件を、文面の案内のとおりに直した結果は、文面のとおりになる',
    async ({ path, fixed }) => {
      const tool = 'e2e/tool.sh';
      const { cwd, qaSha } = freezeWith({ [tool]: 'a\n', [path]: '*.sh text eol=crlf\n' });
      checkOutAgain(cwd, tool);
      const stopped = { ...stopFor([tool]), message: describeLineEndings([tool]) };
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(stopped);

      writeFileSync(join(cwd, '.gitattributes'), '* text=auto eol=lf\n', { flag: 'a' });
      commitAll(cwd, 'chore: keep LF');
      checkOutAgain(cwd, tool);
      const result = await runGuards(cwd, qaSha);
      if (fixed) {
        expect(result._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
      } else {
        expect(result._unsafeUnwrapErr()).toMatchObject(stopped);
      }
    },
  );

  it.each([
    { directory: 'e2e/fixtures', changed: '--qa-sha %s 以降に e2e/ が変更されています: ' },
    { directory: 'patches', changed: '--qa-sha %s 以降に保護された設定が変更されています。' },
  ])(
    '$directory の改行だけの違いは、中身の変更と混ざっていても、別の理由として文面に出す',
    async ({ directory, changed }) => {
      const [edited, converted] = [`${directory}/a.patch`, `${directory}/b.patch`];
      const { cwd, qaSha } = freezeWith(
        { [edited]: 'a\n', [converted]: 'b\n' },
        { 'core.autocrlf': 'true' },
      );
      writeFileSync(join(cwd, edited), 'z\r\n');
      writeFileSync(join(cwd, converted), 'b\r\n');

      const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      const [changedReason = '', ...rest] = message.split(' / ');
      expect(protectedDiff).toEqual([edited, converted]);
      expect(changedReason.startsWith(changed.replace('%s', qaSha))).toBe(true);
      expect(changedReason.endsWith(`: ${edited}`)).toBe(true);
      expect(rest).toEqual([describeLineEndings([converted])]);
    },
  );

  it.each([['e2e/tool.sh'], ['patches/a.patch']])(
    'Git が改行を変換しない案件で %s を CRLF に書き換えると、戻せば直るので、改行の変換とは言わない',
    async (path) => {
      const { cwd, qaSha } = freezeWith({ [path]: 'a\n' });
      writeFileSync(join(cwd, path), 'a\r\n');

      const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(protectedDiff).toEqual([path]);
      expect(message).toContain('変更されています');
      expect(message).not.toContain('改行');
      expect(checkOutAgain(cwd, path).toString()).toBe('a\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it.each([
    {
      title: 'Git から外した',
      args: ['rm', '-q', '--cached'],
      reason: 'その後 Git から外されています',
    },
    {
      title: 'skip-worktree の印を付けた',
      args: ['update-index', '--skip-worktree'],
      reason: 'skip-worktree のどれかが付いている',
    },
  ])(
    '$title設定は、改行だけが CRLF に変わっていても、その理由だけを文面に出す',
    async ({ args, reason }) => {
      const path = 'patches/a.patch';
      const { cwd, qaSha } = freezeWith({ [path]: 'a\n' }, { 'core.autocrlf': 'true' });
      checkOutAgain(cwd, path);
      git(cwd, [...args, path]);

      const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(protectedDiff).toEqual([path]);
      expect(message).toContain(reason);
      expect(message.split(' / ')).toHaveLength(1);
    },
  );

  it('実行権限の付いたファイルは、CR で #! の行の意味が変わるので、一覧にある形式でも止める', async () => {
    const path = 'e2e/tool.ts';
    const { cwd } = freezeWith({ [path]: '#!/usr/bin/env node\n' }, { 'core.autocrlf': 'true' });
    chmodSync(join(cwd, path), 0o755);
    const qaSha = commitAll(cwd, 'qa: freeze an executable');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    writeFileSync(join(cwd, path), '#!/usr/bin/env node\r\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(stopFor([path]));
  });

  it('LF の前ではない CR を足した書き換えは、索引で隠しても止める', async () => {
    const { cwd, qaSha } = freezeWith({ [SPEC]: 'export const read = () => { return 1; };\n' });
    writeSettled(cwd, SPEC, 'export const read = () => { return\r 1; };\n');
    git(cwd, ['add', SPEC]);
    restoreFrozenIdInIndex(cwd, qaSha, SPEC);

    expect(readStatus(cwd)).toBe('');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(stopFor([SPEC]));
  });

  it.each([
    { path: 'e2e/qa/a.ts', code: 'protected_e2e_modified' },
    { path: 'e2e/fixtures/a.yaml', code: 'protected_e2e_modified' },
    { path: 'e2e/tool.sh', code: 'protected_e2e_modified' },
    { path: '.npmrc', code: 'protected_config_modified' },
    { path: '.pnpmfile.cjs', code: 'protected_config_modified' },
  ])(
    'CRLF で凍結した $path の行末に CR を足した書き換えは、Git の改行の変換では起きないので、索引で隠しても変更として止める',
    async ({ path, code }) => {
      const { cwd, qaSha } = freezeWith({ [path]: 'a\r\nb\r\n' });
      writeSettled(cwd, path, 'a\r\r\nb\r\r\n');
      git(cwd, ['add', path]);
      restoreFrozenIdInIndex(cwd, qaSha, path);

      expect(readStatus(cwd)).toBe('');
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({ code, protectedDiff: [path] });
      expect(failure.message).toContain('変更されています');
      expect(failure.message).not.toContain('改行');

      expect(checkOutAgain(cwd, path).toString()).toBe('a\r\nb\r\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it('LF の前ではない CR を含めて凍結した .ts も、Git の変換で改行が CRLF になっただけなら止めない', async () => {
    const { cwd, qaSha } = freezeWith({
      [SPEC]: '// a\rexport {};\n',
      '.gitattributes': '*.ts text eol=crlf\n',
    });

    expect(checkOutAgain(cwd, SPEC).toString()).toBe('// a\rexport {};\r\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('UTF-8 として読めないバイトを含む .ts も、改行が CRLF になっただけなら止めない', async () => {
    const line = Buffer.concat([Buffer.from('// '), Buffer.from([0x90, 0xbf])]);
    const { cwd, qaSha } = freezeWith(
      { [SPEC]: Buffer.concat([line, Buffer.from('\n')]) },
      { 'core.autocrlf': 'true' },
    );

    expect(checkOutAgain(cwd, SPEC)).toEqual(Buffer.concat([line, Buffer.from('\r\n')]));
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([
    { frozenMode: 0o744, nextMode: 0o700 },
    { frozenMode: 0o644, nextMode: 0o654 },
  ])(
    '実行権限は Git と同じく持ち主の桁だけで見るので、$frozenMode を $nextMode にしても止めない',
    async ({ frozenMode, nextMode }) => {
      const { cwd } = createQaRepo();
      const path = 'e2e/tool.sh';
      writeSettled(cwd, path, '#!/bin/sh\n');
      chmodSync(join(cwd, path), frozenMode);
      const qaSha = commitAll(cwd, 'qa: freeze a script');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      chmodSync(join(cwd, path), nextMode);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    },
  );

  it('改行を変換しない案件では、CRLF のままコミットしたファイルを止めず、改行だけの変更は止める', async () => {
    const { cwd, qaSha } = freezeWith({ [SPEC]: 'export {};\r\n' });
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    writeSettled(cwd, SPEC, 'export {};\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      protectedDiff: [SPEC],
    });
  });

  it.each([['e2e/fixtures/a.json'], ['e2e/fixtures/a.bin']])(
    'NUL を含む %s は、改行の変換とみなさずに、バイト列の違いを止める',
    async (path) => {
      const { cwd, qaSha } = freezeWith({ [path]: Buffer.from([0, 255, 13, 10, 10]) });
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      const plain = freezeWith({ [path]: Buffer.from([0, 255, 10]) });
      writeFileSync(join(plain.cwd, '.git', 'info', 'attributes'), 'e2e/** text\n');
      writeSettled(plain.cwd, path, Buffer.from([0, 255, 13, 10]));
      expect(git(plain.cwd, ['diff', '--name-only', plain.qaSha, '--', 'e2e'])).toBe('');
      const failure = (await runGuards(plain.cwd, plain.qaSha))._unsafeUnwrapErr();
      expect(failure.protectedDiff).toEqual([path]);
      expect(failure.message).toContain('変更されています');
    },
  );

  it('SHA-256 のリポジトリでも、変更が無ければ通過し、隠した書き換えは止める', async () => {
    const cwd = createTempDir('keel-qa-git-');
    git(cwd, ['init', '-q', '-b', 'main', '--object-format=sha256']);
    git(cwd, ['config', 'core.trustctime', 'false']);
    git(cwd, ['config', 'core.checkStat', 'minimal']);
    writeSettled(cwd, SPEC, 'export {};\n');
    writeJson(join(cwd, 'package.json'), basePackageJson);
    const qaSha = commitAll(cwd, 'qa: freeze');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    writeSettled(cwd, SPEC, TAMPERED);
    expect(readStatus(cwd)).toBe('');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      protectedDiff: [SPEC],
    });
  });

  it('空白・タブ・改行・日本語・空の中身を含む e2e/ のファイルは、変更が無ければ止めない', async () => {
    const { cwd, qaSha } = freezeWith({
      'e2e/請求 書\tの\n一覧.ts': 'export {};\n',
      'e2e/empty.ts': '',
    });

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });
});

describe('verifyQaShaGuards (Git のルートに無い案件)', () => {
  const describeNestedProject = (prefix: string): string =>
    `実行した場所が Git のリポジトリのルートではないため、その外にある設定が凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。案件のルートで実行していないなら、案件のルートで実行し直してください。案件のルートで実行しているなら、案件を Git のリポジトリのルートに置いてコミットし、そのコミット以降で QA を凍結し直してください: ${prefix}`;

  const OUTSIDE_WORK_TREE_MESSAGE =
    '実行した場所が Git の作業ツリーの外にあるため（core.worktree などの設定で、作業ツリーが別の場所を向いています）、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、その設定を外してください';

  const createNestedProject = (path: string) => {
    const { cwd: repoRoot } = createQaRepo();
    const project = DirectoryPathSchema.parse(join(repoRoot, path));
    mkdirSync(join(project, 'e2e', 'qa'), { recursive: true });
    writeJson(join(project, 'package.json'), basePackageJson);
    writeFileSync(join(project, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'export {};\n');
    return { repoRoot, project, qaSha: commitAll(repoRoot, 'qa: freeze a nested project') };
  };

  it.each([['app'], ['projects/請求 書'], ['\n改行で始まる']])(
    '案件が %j にあれば、何も変えていなくても、置き場所を理由に止める',
    async (path) => {
      const { project, qaSha } = createNestedProject(path);
      const failure = (await runGuards(project, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 6,
        category: 'guard_violation',
        code: 'project_not_at_git_root',
        phase: 'PREFLIGHT',
        message: describeNestedProject(`${path}/`),
        protectedDiff: [],
      });
    },
  );

  it('ルートの pnpm-workspace.yaml を変えても、案件の中に違反があっても、先に置き場所を理由に止める', async () => {
    const { repoRoot, project, qaSha } = createNestedProject('app');
    writeFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'packages: []\n');
    writeFileSync(join(project, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');
    symlinkSync('../package.json', join(project, 'e2e', 'linked.json'));
    commitAll(repoRoot, 'chore: change');
    git(repoRoot, ['checkout', '-q', '--orphan', 'unrelated']);
    commitAll(repoRoot, 'chore: unrelated history');

    expect((await runGuards(project, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'project_not_at_git_root',
      message: describeNestedProject('app/'),
    });
  });

  it('リポジトリのルートと、追加した worktree のルートにある案件は通過する', async () => {
    const { cwd, qaSha } = createQaRepo();
    const worktree = DirectoryPathSchema.parse(join(createTempDir('keel-qa-worktree-'), 'feature'));
    git(cwd, ['worktree', 'add', '-q', worktree]);

    for (const root of [cwd, worktree]) {
      expect((await runGuards(root, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    }
  });

  it.each([
    { scope: 'config', enable: [], args: ['config', 'core.worktree'], unset: ['config'] },
    {
      scope: 'config.worktree',
      enable: [['config', 'extensions.worktreeConfig', 'true']],
      args: ['config', '--worktree', 'core.worktree'],
      unset: ['config', '--worktree'],
    },
  ])(
    '$scope の core.worktree で作業ツリーを凍結時のコピーへ向け、手元の e2e/ を書き換えると止め、設定を外すと書き換えを検出する',
    async ({ enable, args, unset }) => {
      const { cwd, qaSha } = createQaRepo();
      const copy = join(createTempDir('keel-qa-copy-'), 'app');
      git(cwd, ['worktree', 'add', '-q', '--detach', copy, qaSha]);
      rmSync(join(copy, '.git'));
      enable.forEach((command) => git(cwd, command));
      git(cwd, [...args, copy]);
      writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'test.skip();\n');
      expect(git(cwd, ['status', '--porcelain'])).toBe('');

      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 6,
        category: 'guard_violation',
        code: 'project_not_at_git_root',
        phase: 'PREFLIGHT',
        protectedDiff: [],
      });
      expect(failure.message).toBe(OUTSIDE_WORK_TREE_MESSAGE);

      git(cwd, [...unset, '--unset', 'core.worktree']);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_e2e_modified',
      });
    },
  );

  it('ルートにある案件の下の階層で実行すると、実行する場所を直す案内を文面に出す', async () => {
    const { cwd, qaSha } = createQaRepo();
    const below = DirectoryPathSchema.parse(join(cwd, 'e2e'));

    expect((await runGuards(below, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'project_not_at_git_root',
      message: describeNestedProject('e2e/'),
    });
  });

  it('Git のリポジトリでなければ git_failed で止める', async () => {
    const failure = (
      await runGuards(createTempDir('keel-qa-no-git-'), 'a'.repeat(40))
    )._unsafeUnwrapErr();
    expect(failure).toMatchObject({ exitCode: 3, category: 'infra_error', code: 'git_failed' });
    expect(failure.message).toContain('rev-parse --is-inside-work-tree --show-prefix');
  });
});

describe('verifyQaShaGuards (取り寄せたコミットの比較)', () => {
  const SPEC = 'e2e/qa/invoice.qa.spec.ts';
  const UNTRUSTED = { exitCode: 3, category: 'infra_error', code: 'git_failed' };
  const NOT_ANCESTOR = { exitCode: 6, category: 'guard_violation', code: 'qa_sha_not_ancestor' };

  const place = (cwd: string, path: string, content: string): void => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };

  const readObject = (cwd: string, type: string, id: string): Buffer =>
    execFileSync('git', ['cat-file', type, id], { cwd });

  const forgeObject = (cwd: string, id: string, type: string, content: Buffer): void => {
    const path = join(cwd, '.git', 'objects', id.slice(0, 2), id.slice(2));
    rmSync(path, { force: true });
    writeFileSync(
      path,
      deflateSync(Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content])),
    );
  };

  const replaceTreeWithStaged = (cwd: string, path: string): void => {
    git(cwd, ['add', '-A']);
    const staged = git(cwd, ['write-tree', `--prefix=${path}/`]);
    const id = git(cwd, ['rev-parse', `HEAD:${path}`]);
    forgeObject(cwd, id, 'tree', readObject(cwd, 'tree', staged));
  };

  const listKeelDir = (cwd: string): readonly string[] =>
    readdirSync(join(cwd, '.keel')).filter((name) => name.startsWith('keel-git-'));

  const expectFailure = async (cwd: DirectoryPath, qaSha: string, expected: object) => {
    const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(failure).toMatchObject({ phase: 'PREFLIGHT', ...expected });
    expect(failure.message).toContain('--qa-sha を外して実行しないでください');
    expect(listKeelDir(cwd)).toEqual([]);
    return failure;
  };

  const expectSuspicionFirst = (message: string, suspicion: string, violation: string): void => {
    const [first = '', second = ''] = message.split('手元の Git が答えた範囲では');
    expect(first).toContain(suspicion);
    expect(first).toContain('凍結し直さず');
    expect(first).toContain('人に確かめてください');
    expect(second).toContain('人が確かめるまで凍結し直さないでください');
    expect(second).toContain(violation);
  };

  const expectPass = async (cwd: DirectoryPath, qaSha: string): Promise<void> => {
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    expect(listKeelDir(cwd)).toEqual([]);
  };

  const PACK_TYPES = ['none', 'commit', 'tree', 'blob'];

  const newPackHeader = (type: string, size: number): Buffer => {
    const rest = size.toString(2).padStart(4, '0');
    const groups = Array.from({ length: Math.ceil((rest.length - 4) / 7) }, (_, index) =>
      Number.parseInt(rest.slice(0, rest.length - 4 - index * 7).slice(-7), 2),
    );
    const bytes = [(PACK_TYPES.indexOf(type) << 4) | (size & 15), ...groups];
    return Buffer.from(bytes.map((byte, index) => (index < bytes.length - 1 ? byte | 128 : byte)));
  };

  const newUint32s = (values: readonly number[]): Buffer => {
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => buffer.writeUInt32BE(value, index * 4));
    return buffer;
  };

  const sha1 = (content: Buffer): Buffer => createHash('sha1').update(content).digest();

  const addPack = (
    cwd: string,
    objects: readonly { readonly id: string; readonly type: string; readonly content: Buffer }[],
  ): void => {
    const sorted = objects.toSorted((left, right) => (left.id < right.id ? -1 : 1));
    const bodies = sorted.map(({ type, content }) =>
      Buffer.concat([newPackHeader(type, content.length), deflateSync(content)]),
    );
    const header = Buffer.concat([Buffer.from('PACK'), newUint32s([2, sorted.length])]);
    const packed = Buffer.concat([header, ...bodies]);
    const packId = sha1(packed);
    const offsets = bodies.map((_, index) =>
      bodies.slice(0, index).reduce((total, body) => total + body.length, header.length),
    );
    const fanout = Array.from(
      { length: 256 },
      (_, first) => sorted.filter(({ id }) => Number.parseInt(id.slice(0, 2), 16) <= first).length,
    );
    const index = Buffer.concat([
      newUint32s([0xff744f63, 2, ...fanout]),
      ...sorted.map(({ id }) => Buffer.from(id, 'hex')),
      newUint32s(bodies.map((body) => crc32(body))),
      newUint32s(offsets),
      packId,
    ]);
    const base = join(cwd, '.git/objects/pack', `pack-${packId.toString('hex')}`);
    writeFileSync(`${base}.pack`, Buffer.concat([packed, packId]));
    writeFileSync(`${base}.idx`, Buffer.concat([index, sha1(index)]));
    const newest = new Date(Date.now() + 60_000);
    utimesSync(`${base}.pack`, newest, newest);
  };

  const addSecondPack = (
    cwd: string,
    commit: string,
    forged: { readonly path: string; readonly content: Buffer } | null,
  ): void => {
    const forgedId = forged === null ? null : git(cwd, ['rev-parse', `${commit}:${forged.path}`]);
    const ids = git(cwd, ['rev-list', '--objects', '--no-object-names', '--no-walk', commit]);
    addPack(
      cwd,
      ids.split('\n').map((id) => {
        const type = git(cwd, ['cat-file', '-t', id]);
        const content =
          forged !== null && id === forgedId ? forged.content : readObject(cwd, type, id);
        return { id, type, content };
      }),
    );
  };

  const createPackedRepo = (): { readonly cwd: DirectoryPath; readonly qaSha: string } => {
    const { cwd } = createQaRepo();
    place(cwd, 'apps/web/main.ts', 'export {};\n');
    place(cwd, 'apps/web/.npmrc', 'ignore-scripts=true\n');
    const qaSha = commitAll(cwd, 'qa: freeze again');
    place(cwd, 'app.ts', 'export const x = 1;\n');
    commitAll(cwd, 'fix: app');
    git(cwd, ['repack', '-a', '-d', '-q']);
    return { cwd, qaSha };
  };

  const readStaged = (cwd: string, path: string): Buffer =>
    path === 'package.json'
      ? readFileSync(join(cwd, path))
      : readObject(cwd, 'tree', git(cwd, ['write-tree', `--prefix=${path}/`]));

  const rewriteSpec = (cwd: string): void => {
    place(cwd, SPEC, 'export [];\n');
  };

  it.each([
    {
      name: '索引にも足した e2e/ の書き換え',
      forged: 'e2e/qa',
      change: rewriteSpec,
      expected: { code: 'protected_e2e_modified', protectedDiff: [SPEC] },
    },
    {
      name: '索引には足していない e2e/ の書き換え',
      forged: 'e2e/qa',
      change: rewriteSpec,
      unstaged: true,
      expected: { code: 'protected_e2e_modified', protectedDiff: [SPEC] },
    },
    {
      name: 'e2e/ に足したファイル',
      forged: 'e2e/qa',
      change: (cwd: string) => {
        place(cwd, 'e2e/qa/extra.qa.spec.ts', 'export {};\n');
      },
      expected: { code: 'protected_e2e_modified', protectedDiff: ['e2e/qa/extra.qa.spec.ts'] },
    },
    {
      name: '下の階層の .npmrc の削除',
      forged: 'apps/web',
      change: (cwd: string) => {
        rmSync(join(cwd, 'apps/web/.npmrc'));
      },
      expected: { code: 'protected_config_modified', protectedDiff: ['apps/web/.npmrc'] },
    },
    {
      name: 'package.json の scripts の書き換え',
      forged: 'package.json',
      change: (cwd: string) => {
        writeJson(join(cwd, 'package.json'), { ...basePackageJson, scripts: { e2e: 'true' } });
      },
      expected: { code: 'protected_config_modified', protectedDiff: ['package.json#scripts'] },
    },
  ])(
    '同じ ID を 2 つの pack に持たせ、手元の検査にだけ偽物を読ませて隠した「$name」を止める',
    async ({ forged, change, unstaged = false, expected }) => {
      const { cwd, qaSha } = createPackedRepo();
      change(cwd);
      git(cwd, ['add', '-A']);
      const content = readStaged(cwd, forged);
      if (unstaged) {
        git(cwd, ['reset', '-q']);
      }
      addSecondPack(cwd, qaSha, { path: forged, content });

      const type = forged === 'package.json' ? 'blob' : 'tree';
      expect(readObject(cwd, type, `${qaSha}:${forged}`)).toEqual(content);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        exitCode: 6,
        phase: 'PREFLIGHT',
        ...expected,
      });
      expect(listKeelDir(cwd)).toEqual([]);
    },
  );

  it.each([
    {
      name: 'CRLF で凍結した .ts の行末に CR を足した書き換え',
      path: SPEC,
      frozen: 'a\r\nb\r\n',
      local: 'a\r\r\nb\r\r\n',
      reason: '以降に e2e/ が変更されています',
    },
    {
      name: 'LF で凍結した .sh の CRLF への書き換え',
      path: 'e2e/qa/tool.sh',
      frozen: 'a\nb\n',
      local: 'a\r\nb\r\n',
      reason: '止まったファイルを一度消してから取り出し直すと直ります',
    },
  ])(
    '手元の検査にだけ偽物を読ませて隠した「$name」も、取り寄せた側の中身と比べて、違いに合う文面で止める',
    async ({ path, frozen, local, reason }) => {
      const { cwd } = createPackedRepo();
      place(cwd, path, frozen);
      const qaSha = commitAll(cwd, 'qa: freeze the line endings');
      git(cwd, ['repack', '-a', '-d', '-q']);
      place(cwd, path, local);
      git(cwd, ['add', '-A']);
      addSecondPack(cwd, qaSha, { path: 'e2e/qa', content: readStaged(cwd, 'e2e/qa') });

      expect(git(cwd, ['diff', '--name-only', qaSha])).toBe('');
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 6,
        code: 'protected_e2e_modified',
        protectedDiff: [path],
      });
      expect(failure.message).toContain(reason);
    },
  );

  it('e2e/ に足して索引に入れた後で、手元から消したファイルでは止めない', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, 'e2e/qa/extra.qa.spec.ts', 'export {};\n');
    git(cwd, ['add', '-A']);
    rmSync(join(cwd, 'e2e/qa/extra.qa.spec.ts'));

    await expectPass(cwd, qaSha);
  });

  it('同じ中身のオブジェクトが 2 つの pack にあるだけでは止めない', async () => {
    const { cwd, qaSha } = createPackedRepo();
    addSecondPack(cwd, qaSha, null);

    expect(git(cwd, ['count-objects', '-v'])).toContain('packs: 2');
    await expectPass(cwd, qaSha);
  });

  it('凍結した e2e/ のツリーを差し替えて書き換えを隠すと、やり直さずに人に確かめる案内で止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, SPEC, 'export [];\n');
    replaceTreeWithStaged(cwd, 'e2e/qa');

    expect(git(cwd, ['diff', '--name-only', qaSha])).toBe('');
    const failure = await expectFailure(cwd, qaSha, UNTRUSTED);
    expect(failure.message).toContain('やり直さず');
    expect(failure.message).toContain('人に確かめてください');
  });

  it('凍結した package.json の中身を差し替えて、scripts の書き換えを隠しても止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    const changed = `${JSON.stringify({ ...basePackageJson, scripts: { e2e: 'true' } })}\n`;
    place(cwd, 'package.json', changed);
    const id = git(cwd, ['rev-parse', `${qaSha}:package.json`]);
    forgeObject(cwd, id, 'blob', Buffer.from(changed));

    await expectFailure(cwd, qaSha, UNTRUSTED);
  });

  it('HEAD のツリーを差し替えて、コミットした .keel/qa-seed.json を隠しても止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, '.keel/notes.md', 'x\n');
    const clean = commitAll(cwd, 'docs: add');
    const cleanTree = readObject(cwd, 'tree', git(cwd, ['rev-parse', `${clean}:.keel`]));
    place(cwd, '.keel/qa-seed.json', '{}\n');
    commitAll(cwd, 'chore: commit the seed');
    forgeObject(cwd, git(cwd, ['rev-parse', 'HEAD:.keel']), 'tree', cleanTree);
    git(cwd, ['rm', '-q', '--cached', '.keel/qa-seed.json']);

    await expectFailure(cwd, qaSha, UNTRUSTED);
  });

  const createUnrelatedHead = (): {
    readonly cwd: DirectoryPath;
    readonly qaSha: string;
    readonly root: string;
  } => {
    const { cwd, qaSha } = createQaRepo();
    git(cwd, ['checkout', '-q', '--orphan', 'other']);
    const root = commitAll(cwd, 'chore: unrelated');
    git(cwd, ['commit', '-q', '--allow-empty', '-m', 'chore: next']);
    return { cwd, qaSha, root };
  };

  it('途中のコミットを差し替えて、QA_SHA が HEAD の祖先に見えるようにしても止める', async () => {
    const { cwd, qaSha, root } = createUnrelatedHead();
    const commit = readObject(cwd, 'commit', root).toString();
    const forged = commit.replace('\nauthor ', () => `\nparent ${qaSha}\nauthor `);
    forgeObject(cwd, root, 'commit', Buffer.from(forged));

    expect(git(cwd, ['merge-base', qaSha, 'HEAD'])).toBe(qaSha);
    await expectFailure(cwd, qaSha, UNTRUSTED);
  });

  it('info/grafts で、QA_SHA が HEAD の祖先に見えるようにしても、祖先ではないと答えて止める', async () => {
    const { cwd, qaSha } = createUnrelatedHead();
    const head = git(cwd, ['rev-parse', 'HEAD']);
    place(cwd, '.git/info/grafts', `${head} ${git(cwd, ['rev-parse', 'HEAD^'])} ${qaSha}\n`);

    expect(git(cwd, ['merge-base', qaSha, 'HEAD'])).toBe(qaSha);
    const failure = await expectFailure(cwd, qaSha, NOT_ANCESTOR);
    expect(failure.message).toContain('取り寄せた履歴');
    expect(failure.message).toContain('凍結し直さず');
  });

  const forgeCommitGraphParent = (cwd: string, child: string, parent: string): void => {
    const path = join(cwd, '.git/objects/info/commit-graph');
    const graph = readFileSync(path);
    const chunks = new Map(
      Array.from({ length: graph.readUInt8(6) }, (_, index) => 8 + index * 12).map((start) => [
        graph.toString('latin1', start, start + 4),
        Number(graph.readBigUInt64BE(start + 4)),
      ]),
    );
    const ids = git(cwd, ['rev-list', '--all']).split('\n').toSorted();
    const row = (chunks.get('CDAT') ?? 0) + ids.indexOf(child) * 36;
    graph.writeUInt32BE(ids.indexOf(parent), row + 20);
    chmodSync(path, 0o644);
    writeFileSync(path, graph);
  };

  it('commit-graph を書き換えて、QA_SHA が HEAD の祖先に見えるようにしても止める', async () => {
    const { cwd, qaSha, root } = createUnrelatedHead();
    git(cwd, ['commit-graph', 'write', '--reachable']);
    forgeCommitGraphParent(cwd, root, qaSha);

    expect(git(cwd, ['merge-base', '--is-ancestor', qaSha, 'HEAD'])).toBe('');
    await expectFailure(cwd, qaSha, NOT_ANCESTOR);
  });

  it('e2e/ の書き換えを HEAD にコミットし、手元と索引だけを凍結の時に戻しても止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, SPEC, 'export [];\n');
    commitAll(cwd, 'test: rewrite the suite');
    git(cwd, ['checkout', '-q', qaSha, '--', 'e2e']);

    expect(git(cwd, ['diff', '--name-only', qaSha])).toBe('');
    await expectFailure(cwd, qaSha, {
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: [SPEC],
    });
  });

  it('凍結したコミットにある、extends の先と綴りだけが違う名前を、手元の検査にだけ偽物を読ませて隠しても止める', async () => {
    const alias = 'configs/shared.js\u200con';
    const { cwd } = createQaRepo();
    place(cwd, 'tsconfig.json', '{"extends":"./configs/shared.json"}\n');
    place(cwd, 'configs/shared.json', '{}\n');
    const clean = commitAll(cwd, 'chore: add tsconfig');
    const content = readObject(cwd, 'tree', `${clean}:configs`);
    const blob = git(cwd, ['rev-parse', `${clean}:configs/shared.json`]);
    git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${alias}`]);
    git(cwd, ['commit', '-q', '-m', 'qa: freeze an alias']);
    const qaSha = git(cwd, ['rev-parse', 'HEAD']);
    git(cwd, ['rm', '-q', '--cached', alias]);
    git(cwd, ['commit', '-q', '-m', 'chore: remove the alias']);
    git(cwd, ['repack', '-a', '-d', '-q']);
    addSecondPack(cwd, qaSha, { path: 'configs', content });

    expect(git(cwd, ['ls-tree', '-r', '-z', '--name-only', qaSha, '--', 'configs'])).toBe(
      'configs/shared.json\0',
    );
    const failure = await expectFailure(cwd, qaSha, {
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: [alias],
    });
    expect(failure.message).toContain('凍結したコミット');
  });

  it('HEAD のコミットだけに残った、空白で始まる場所の変更は、その名前のまま見分ける', async () => {
    const { cwd, qaSha } = createQaRepo();
    const commitOnly = (path: string): void => {
      place(cwd, path, 'a=1\n');
      commitAll(cwd, 'chore: add');
      rmSync(join(cwd, path));
      git(cwd, ['rm', '-q', '--cached', '--', path]);
    };
    commitOnly(' e2e/helper.ts');
    await expectPass(cwd, qaSha);

    commitOnly(' apps/.npmrc');
    await expectFailure(cwd, qaSha, {
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: [' apps/.npmrc'],
    });
  });

  it('調べ切れない場所があっても、HEAD のコミットだけに残った違反があれば、そちらを先に報告する', async () => {
    const { cwd, qaSha } = createQaRepo();
    const runWithWarning = () =>
      verifyQaShaGuards(
        { cwd, qaSha: QaShaSchema.parse(qaSha) },
        {
          exec: (params) =>
            runExec(params).map((result) =>
              params.args.some((arg) => arg === '--exclude=node_modules')
                ? CheckResultSchema.parse({ ...result, stderr: 'Warnung: apps/web/' })
                : result,
            ),
        },
      );
    expect((await runWithWarning())._unsafeUnwrapErr()).toMatchObject(UNTRUSTED);
    expect(listKeelDir(cwd)).toEqual([]);

    place(cwd, SPEC, 'export [];\n');
    commitAll(cwd, 'test: rewrite the suite');
    git(cwd, ['checkout', '-q', qaSha, '--', 'e2e']);
    expect((await runWithWarning())._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: [SPEC],
    });
  });

  it('Git の版が足りなければ、環境の失敗として、要る版を案内して止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    const oldGit = CheckResultSchema.parse({
      status: 'passed',
      ok: true,
      name: 'git',
      durationMs: 1,
      exitCode: 0,
      stdout: 'git version 2.45.0',
      stderr: '',
    });
    const failure = (
      await verifyQaShaGuards(
        { cwd, qaSha: QaShaSchema.parse(qaSha) },
        {
          exec: (params) =>
            params.args.some((arg) => arg === '--version') ? okAsync(oldGit) : runExec(params),
        },
      )
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject(UNTRUSTED);
    expect(failure.message).toContain('Git 2.45.1 以上');
    expect(failure.message).toContain('2.45.0');
    expect(failure.message).not.toContain('人に確かめてください');
    expect(listKeelDir(cwd)).toEqual([]);
  });

  it.each([
    { step: 'init', exitCode: 128, needsHuman: false },
    { step: 'fetch', exitCode: 124, needsHuman: false },
    { step: 'fetch', exitCode: 128, needsHuman: true },
  ])(
    'git $step が終了コード $exitCode で失敗したとき、人に確かめる案内を出すか: $needsHuman',
    async ({ step, exitCode, needsHuman }) => {
      const { cwd, qaSha } = createQaRepo();
      const failed = CheckResultSchema.parse({
        status: 'failed',
        ok: false,
        name: 'git',
        durationMs: 1,
        exitCode,
        stdout: '',
        stderr: 'fatal: no space left on device',
      });
      const failure = (
        await verifyQaShaGuards(
          { cwd, qaSha: QaShaSchema.parse(qaSha) },
          {
            exec: (params) =>
              params.args.some((arg) => arg === step) ? okAsync(failed) : runExec(params),
          },
        )
      )._unsafeUnwrapErr();

      expect(failure).toMatchObject(UNTRUSTED);
      expect(failure.message.includes('人に確かめてください')).toBe(needsHuman);
      expect(failure.message.includes('やり直さず')).toBe(needsHuman);
      expect(listKeelDir(cwd)).toEqual([]);
    },
  );

  it('取り寄せに失敗しても、手元に見える変更があれば、今までどおりその変更を伝えて止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, 'apps/web/main.ts', 'export {};\n');
    commitAll(cwd, 'feat: add');
    const id = git(cwd, ['rev-parse', 'HEAD:apps/web/main.ts']);
    forgeObject(cwd, id, 'blob', Buffer.from('export [];\n'));
    await expectFailure(cwd, qaSha, UNTRUSTED);

    place(cwd, SPEC, 'export [];\n');
    const failure = await expectFailure(cwd, qaSha, {
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: [SPEC],
    });
    expectSuspicionFirst(failure.message, '別の場所へ取り寄せられない', SPEC);
  });

  it.each([
    { directory: 'e2e/qa', changed: SPEC, code: 'protected_e2e_modified' },
    { directory: 'patches', changed: 'pnpm-workspace.yaml', code: 'protected_config_modified' },
  ])(
    '凍結したコミットの $directory の中の .git という名前のせいで取り寄せられず、手元の $changed も変わっていれば、取り寄せの失敗の案内を先に出す',
    async ({ directory, changed, code }) => {
      const hidden = `${directory}/.g\u200cit`;
      const { cwd } = createQaRepo();
      git(cwd, ['config', 'core.protectHFS', 'false']);
      place(cwd, `${hidden}/helper.ts`, 'export {};\n');
      const qaSha = commitAll(cwd, 'qa: freeze');
      place(cwd, changed, 'export [];\n');

      const failure = await expectFailure(cwd, qaSha, { exitCode: 6, code });
      expect(failure.protectedDiff.toSorted()).toEqual([hidden, changed].toSorted());
      expectSuspicionFirst(failure.message, '別の場所へ取り寄せられない', changed);
    },
  );

  it('取り寄せた側では祖先ではなく、手元に設定の変更もあれば、祖先の違反の案内を先に出す', async () => {
    const { cwd, qaSha } = createUnrelatedHead();
    const head = git(cwd, ['rev-parse', 'HEAD']);
    place(cwd, '.git/info/grafts', `${head} ${git(cwd, ['rev-parse', 'HEAD^'])} ${qaSha}\n`);
    place(cwd, 'pnpm-workspace.yaml', 'packages: []\n');

    const failure = await expectFailure(cwd, qaSha, {
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: ['pnpm-workspace.yaml'],
    });
    expectSuspicionFirst(failure.message, '取り寄せた履歴', 'pnpm-workspace.yaml');
  });

  it.each([
    { name: '取り寄せの時間切れ', step: 'fetch', exitCode: 124 },
    { name: 'git init の失敗', step: 'init', exitCode: 128 },
    { name: '取り寄せた側の Git の失敗', step: 'diff-tree', exitCode: 128 },
  ])(
    '準備ができないだけの失敗（$name）と手元の変更が重なったら、手元の変更の文面を変えない',
    async ({ step, exitCode }) => {
      const { cwd, qaSha } = createQaRepo();
      place(cwd, 'pnpm-workspace.yaml', 'packages: []\n');
      const expected = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      const failed = CheckResultSchema.parse({
        status: 'failed',
        ok: false,
        name: 'git',
        durationMs: 1,
        exitCode,
        stdout: '',
        stderr: '',
      });

      const failure = (
        await verifyQaShaGuards(
          { cwd, qaSha: QaShaSchema.parse(qaSha) },
          {
            exec: (params) =>
              params.args.some((arg) => arg === step) ? okAsync(failed) : runExec(params),
          },
        )
      )._unsafeUnwrapErr();
      expect(expected.code).toBe('protected_config_modified');
      expect(failure).toEqual(expected);
    },
  );

  it.each([
    { place: '凍結したコミット', frozen: true },
    { place: 'HEAD のコミット', frozen: false },
  ])(
    '取り寄せに失敗しても、$place だけに入った .keel/qa-seed.json を、今までどおり伝えて止める',
    async ({ frozen }) => {
      const { cwd, qaSha: clean } = createQaRepo();
      place(cwd, '.keel/qa-seed.json', '{}\n');
      const committed = commitAll(cwd, 'chore: commit the seed');
      git(cwd, ['rm', '-q', '--cached', '.keel/qa-seed.json']);
      if (frozen) {
        git(cwd, ['commit', '-q', '-m', 'chore: remove the seed']);
      }
      const failed = CheckResultSchema.parse({
        status: 'failed',
        ok: false,
        name: 'git',
        durationMs: 1,
        exitCode: 124,
        stdout: '',
        stderr: '',
      });

      const failure = (
        await verifyQaShaGuards(
          { cwd, qaSha: QaShaSchema.parse(frozen ? committed : clean) },
          {
            exec: (params) =>
              params.args.some((arg) => arg === 'fetch') ? okAsync(failed) : runExec(params),
          },
        )
      )._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        code: 'forbidden_qa_artifact_tracked',
        protectedDiff: ['.keel/qa-seed.json'],
      });
    },
  );

  it('取り寄せに失敗し、手元の Git も答えられなければ、取り寄せの失敗を伝える', async () => {
    const { cwd, qaSha } = createQaRepo();
    const id = git(cwd, ['rev-parse', `${qaSha}:package.json`]);
    rmSync(join(cwd, '.git/objects', id.slice(0, 2), id.slice(2)), { force: true });

    const failure = await expectFailure(cwd, qaSha, UNTRUSTED);
    expect(failure.message).toContain('git fetch が失敗しました');
  });

  it.each([
    { name: 'ある', exists: true },
    { name: 'ない', exists: false },
  ])(
    '.keel が案件の外へのシンボリックリンクなら、先が$nameときも、先に何も作らずに止める',
    async ({ exists }) => {
      const { cwd, qaSha } = createQaRepo();
      const outside = join(createTempDir('keel-qa-outside-'), 'target');
      if (exists) {
        mkdirSync(outside);
      }
      symlinkSync(outside, join(cwd, '.keel'));
      const exec = vi.fn(runExec);

      const failure = (
        await verifyQaShaGuards({ cwd, qaSha: QaShaSchema.parse(qaSha) }, { exec })
      )._unsafeUnwrapErr();
      expect(failure).toMatchObject(UNTRUSTED);
      expect(failure.message).toContain('シンボリックリンク');
      expect(failure.message).toContain('--qa-sha を外して実行しないでください');
      expect(exec.mock.calls.flatMap(([{ args }]) => args)).not.toContain('init');
      expect(existsSync(outside) ? readdirSync(outside) : null).toEqual(exists ? [] : null);
    },
  );

  it('.keel が通常のファイルで、取り寄せの置き場を作れなければ、環境の失敗として止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.keel'), 'x\n');

    const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(failure).toMatchObject(UNTRUSTED);
    expect(failure.message).toContain('.keel/ を作れません');
    expect(readFileSync(join(cwd, '.keel'), 'utf8')).toBe('x\n');
  });

  it('中身を省いた clone で足りないものがあれば、外へ取りに行かずに、その可能性を案内して止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, 'e2e/qa/b.spec.ts', 'export {};\n');
    place(cwd, 'README.md', 'old\n');
    commitAll(cwd, 'docs: add');
    place(cwd, 'README.md', 'new\n');
    git(cwd, ['rm', '-q', '--cached', 'e2e/qa/b.spec.ts']);
    rmSync(join(cwd, 'e2e/qa/b.spec.ts'));
    commitAll(cwd, 'docs: change');
    git(cwd, ['config', 'uploadpack.allowFilter', 'true']);
    const parent = createTempDir('keel-qa-partial-');
    git(parent, ['clone', '-q', '--filter=blob:none', `file://${cwd}`, 'partial']);

    const partial = DirectoryPathSchema.parse(join(parent, 'partial'));
    const failure = await expectFailure(partial, qaSha, UNTRUSTED);
    expect(failure.message).toContain('--filter');
  });

  const ADDED_SPEC = 'e2e/qa/b.qa.spec.ts';

  const createRepoWithoutFrozenPackageJson = (): {
    readonly cwd: DirectoryPath;
    readonly qaSha: string;
    readonly marker: string;
  } => {
    const { cwd } = createQaRepo();
    place(cwd, ADDED_SPEC, 'export {};\n');
    const qaSha = commitAll(cwd, 'qa: freeze again');
    const id = git(cwd, ['rev-parse', `${qaSha}:package.json`]);
    writeJson(join(cwd, 'package.json'), { ...basePackageJson, description: 'changed' });
    commitAll(cwd, 'chore: describe');
    const tools = createTempDir('keel-qa-upload-pack-');
    const marker = join(tools, 'executed');
    const command = join(tools, 'upload-pack');
    writeFileSync(command, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(command, 0o755);
    [
      ['core.repositoryformatversion', '1'],
      ['extensions.partialClone', 'origin'],
      ['remote.origin.url', `file://${cwd}`],
      ['remote.origin.promisor', 'true'],
      ['remote.origin.uploadpack', command],
    ].forEach((pair) => {
      git(cwd, ['config', ...pair]);
    });
    rmSync(join(cwd, '.git', 'objects', id.slice(0, 2), id.slice(2)));
    return { cwd, qaSha, marker };
  };

  it('凍結した package.json の中身が無くても、仕込まれたコマンドを動かさずに、手元に見える e2e/ の変更を伝えて止める', async () => {
    const { cwd, qaSha, marker } = createRepoWithoutFrozenPackageJson();
    place(cwd, SPEC, 'export [];\n');
    commitAll(cwd, 'test: rewrite the suite');
    rmSync(join(cwd, ADDED_SPEC));

    const failure = await expectFailure(cwd, qaSha, {
      exitCode: 6,
      code: 'protected_e2e_modified',
    });
    expect(failure.protectedDiff.toSorted()).toEqual([ADDED_SPEC, SPEC].toSorted());
    expectSuspicionFirst(failure.message, '別の場所へ取り寄せられない', SPEC);
    expect(existsSync(marker)).toBe(false);
  });

  it('凍結した package.json の中身が無く、e2e/ に変更も無ければ、仕込まれたコマンドを動かさずに、取り寄せの失敗で止める', async () => {
    const { cwd, qaSha, marker } = createRepoWithoutFrozenPackageJson();

    const failure = await expectFailure(cwd, qaSha, UNTRUSTED);
    expect(failure.message).toContain('別の場所へ取り寄せられない');
    expect(existsSync(marker)).toBe(false);
  });

  it('足りないものを取りに行かない指定を知らない古い Git でも、要る版を案内して止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    const bin = createTempDir('keel-qa-old-git-');
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = --no-lazy-fetch ]; then\n    echo 'unknown option: --no-lazy-fetch' >&2\n    exit 129\n  fi\ndone\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);

    const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(failure).toMatchObject(UNTRUSTED);
    expect(failure.message).toContain('Git 2.45.1 以上が要ります');
    expect(failure.message).toContain('--qa-sha を外して実行しないでください');
    expect(existsSync(join(cwd, '.keel'))).toBe(false);
  });

  it('利用者の Git の設定が bare リポジトリの自動検出を断っていても、比べられる', async () => {
    const { cwd, qaSha } = createQaRepo();
    const config = join(process.env['HOME'] ?? '', '.gitconfig');
    writeFileSync(config, '[safe]\n\tbareRepository = explicit\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);

    await expectPass(cwd, qaSha);
  });

  it('履歴が枝分かれして合流していても、詰め直しても、commit-graph があっても止めない', async () => {
    const { cwd, qaSha } = createQaRepo();
    git(cwd, ['checkout', '-q', '-b', 'feature']);
    place(cwd, 'apps/web/main.ts', 'export {};\n');
    commitAll(cwd, 'feat: add');
    git(cwd, ['checkout', '-q', '--orphan', 'unrelated']);
    commitAll(cwd, 'chore: unrelated');
    git(cwd, ['merge', '-q', '--allow-unrelated-histories', '-m', 'merge', 'feature']);
    await expectPass(cwd, qaSha);

    git(cwd, ['gc', '-q', '--prune=now']);
    git(cwd, ['commit-graph', 'write', '--reachable']);
    await expectPass(cwd, qaSha);
  });

  it('QA_SHA を含む浅い clone と、どの参照からも届かない HEAD では止めない', async () => {
    const { cwd } = createQaRepo();
    git(cwd, ['commit', '-q', '--allow-empty', '-m', 'qa: freeze again']);
    const qaSha = git(cwd, ['rev-parse', 'HEAD']);
    git(cwd, ['commit', '-q', '--allow-empty', '-m', 'chore: next']);
    const parent = createTempDir('keel-qa-clone-');
    git(parent, ['clone', '-q', '--depth=2', `file://${cwd}`, 'shallow']);
    await expectPass(DirectoryPathSchema.parse(join(parent, 'shallow')), qaSha);

    git(cwd, ['checkout', '-q', '--detach']);
    git(cwd, ['commit', '-q', '--allow-empty', '-m', 'chore: detached']);
    await expectPass(cwd, qaSha);
  });

  it('保護対象の外のサブモジュールと、UTF-8 ではない名前やコミットの文面では止めない', async () => {
    const { cwd } = createQaRepo();
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    const name = Buffer.from([0x90, 0xbf, 0x8b, 0x81]);
    execFileSync('git', ['update-index', '--add', '-z', '--index-info'], {
      cwd,
      input: Buffer.concat([
        Buffer.from(`160000 ${git(cwd, ['rev-parse', 'HEAD'])}\tvendor/lib\0`),
        Buffer.from(`100644 ${blob}\tdocs/`),
        name,
        Buffer.from('/a.txt\0'),
      ]),
    });
    const message = join(createTempDir('keel-qa-message-'), 'message');
    writeFileSync(message, name);
    const commitArgs = ['commit', '-q', '--allow-empty', '-F', message];
    git(cwd, ['-c', 'i18n.commitEncoding=Shift_JIS', ...commitArgs]);
    const qaSha = git(cwd, ['rev-parse', 'HEAD']);
    git(cwd, ['-c', 'i18n.commitEncoding=Shift_JIS', ...commitArgs]);

    await expectPass(cwd, qaSha);
  });
});

describe('compareFetchedCommits (2 つのコミットの比較)', () => {
  const FILE = '100644';
  const LINK = '120000';
  const SUBMODULE = '160000';

  type Entry = { readonly path: string; readonly mode?: string; readonly content?: string };

  const commitTree = (
    cwd: string,
    entries: readonly Entry[],
    parents: readonly string[],
  ): string => {
    git(cwd, ['read-tree', '--empty']);
    const lines = entries.map(({ path, mode = FILE, content = 'x\n' }) => {
      const id =
        mode === SUBMODULE
          ? 'a'.repeat(40)
          : execFileSync('git', ['hash-object', '-w', '--stdin'], {
              cwd,
              input: content,
              encoding: 'utf8',
            }).trim();
      return `${mode} ${id}\t${path}\0`;
    });
    execFileSync('git', ['-c', 'core.ignoreCase=false', 'update-index', '-z', '--index-info'], {
      cwd,
      input: lines.join(''),
    });
    const tree = git(cwd, ['write-tree']);
    return git(cwd, [
      'commit-tree',
      '-m',
      'commit',
      ...parents.flatMap((parent) => ['-p', parent]),
      tree,
    ]);
  };

  const compare = async (frozen: readonly Entry[], head: readonly Entry[]) => {
    const cwd = createTempDir('keel-qa-commits-');
    git(cwd, ['init', '-q', '-b', 'main']);
    const qaSha = commitTree(cwd, frozen, []);
    const headSha = commitTree(cwd, head, [qaSha]);
    git(cwd, ['update-ref', 'HEAD', headSha]);
    const params = { cwd, qaSha: QaShaSchema.parse(qaSha) };
    const result = await readFetchedCommits(params, { exec: runExec })
      .mapErr(({ failure }) => failure)
      .andThen((commits) => compareFetchedCommits(params.qaSha, commits));
    return { result, qaSha };
  };

  const BASE: readonly Entry[] = [
    { path: 'e2e/qa/a.spec.ts' },
    { path: 'package.json', content: JSON.stringify(basePackageJson) },
    { path: 'pnpm-workspace.yaml' },
    { path: 'apps/web/main.ts' },
  ];

  const replaceEntry = (entry: Entry): readonly Entry[] => [
    ...BASE.filter(({ path }) => path !== entry.path),
    entry,
  ];

  it.each([
    { name: '同じ中身', head: BASE },
    { name: '保護対象の外の変更', head: replaceEntry({ path: 'apps/web/main.ts', content: 'y' }) },
    { name: '保護対象の外のリンク', head: [...BASE, { path: 'docs/a', mode: LINK }] },
    {
      name: '保護対象の外のサブモジュール',
      head: [...BASE, { path: 'vendor/a', mode: SUBMODULE }],
    },
    {
      name: '名前の前だけが同じもの',
      head: [...BASE, { path: 'e2e-notes/a' }, { path: 'patches.md' }],
    },
    { name: 'node_modules の中の .npmrc', head: [...BASE, { path: 'a/node_modules/b/.npmrc' }] },
    { name: '下の階層の package.json', head: [...BASE, { path: 'apps/web/package.json' }] },
    { name: '.keel/ のほかのファイル', head: [...BASE, { path: '.keel/notes.md' }] },
    {
      name: 'package.json の保護していない項目',
      head: replaceEntry({
        path: 'package.json',
        content: JSON.stringify({ ...basePackageJson, dependencies: { hono: '^5.0.0' } }),
      }),
    },
  ])('$name では止めない', async ({ head }) => {
    const { result } = await compare(BASE, head);
    expect(result._unsafeUnwrap()).toBeUndefined();
  });

  it.each([
    {
      name: '変更',
      head: replaceEntry({ path: 'e2e/qa/a.spec.ts', content: 'y' }),
      diff: 'e2e/qa/a.spec.ts',
    },
    {
      name: '実行権限',
      head: replaceEntry({ path: 'e2e/qa/a.spec.ts', mode: '100755' }),
      diff: 'e2e/qa/a.spec.ts',
    },
    { name: '追加', head: [...BASE, { path: 'e2e/b.ts' }], diff: 'e2e/b.ts' },
    { name: '削除', head: BASE.slice(1), diff: 'e2e/qa/a.spec.ts' },
    { name: '別名の追加', head: [...BASE, { path: 'E2E/b.ts' }], diff: 'E2E/b.ts' },
  ])('HEAD での e2e/ の$nameを protected_e2e_modified で止める', async ({ head, diff }) => {
    const { result, qaSha } = await compare(BASE, head);
    const failure = result._unsafeUnwrapErr();
    expect(failure).toMatchObject({
      exitCode: 6,
      code: 'protected_e2e_modified',
      protectedDiff: [diff],
    });
    expect(failure.message).toContain(qaSha);
    expect(failure.message.split(': ').at(-1)).toBe(diff);
    expect(failure.message).not.toContain(' / ');
  });

  it('e2e/ の中での改名は、元と先の両方のパスを並べる', async () => {
    const { result } = await compare(BASE, [...BASE.slice(1), { path: 'e2e/qa/b.spec.ts' }]);
    expect(result._unsafeUnwrapErr()).toMatchObject({
      protectedDiff: ['e2e/qa/a.spec.ts', 'e2e/qa/b.spec.ts'],
    });
  });

  it('e2e/ の外への改名は、e2e/ にあった元のパスだけを並べる', async () => {
    const { result } = await compare(BASE, [...BASE.slice(1), { path: 'apps/a.spec.ts' }]);
    expect(result._unsafeUnwrapErr()).toMatchObject({ protectedDiff: ['e2e/qa/a.spec.ts'] });
  });

  it.each([
    {
      name: '変更',
      head: replaceEntry({ path: 'pnpm-workspace.yaml', content: 'y' }),
      diff: 'pnpm-workspace.yaml',
    },
    { name: '追加', head: [...BASE, { path: 'patches/a.patch' }], diff: 'patches/a.patch' },
    {
      name: 'keel.config.json の追加',
      head: [...BASE, { path: 'keel.config.json' }],
      diff: 'keel.config.json',
    },
    {
      name: '下の階層の .npmrc の追加',
      head: [...BASE, { path: 'apps/web/.npmrc' }],
      diff: 'apps/web/.npmrc',
    },
    { name: '別名の追加', head: [...BASE, { path: 'Patches/a.patch' }], diff: 'Patches/a.patch' },
    {
      name: '下の階層の .npmrc の別名',
      head: [...BASE, { path: 'apps/web/.NPMRC' }],
      diff: 'apps/web/.NPMRC',
    },
    {
      name: 'package.json の別名',
      head: [...BASE, { path: 'Package.json' }],
      diff: 'Package.json',
    },
    {
      name: 'package.json の削除',
      head: BASE.filter(({ path }) => path !== 'package.json'),
      diff: 'package.json',
    },
    {
      name: 'package.json の scripts',
      head: replaceEntry({
        path: 'package.json',
        content: JSON.stringify({ ...basePackageJson, scripts: {} }),
      }),
      diff: 'package.json#scripts',
    },
  ])(
    'HEAD での保護された設定の$nameを protected_config_modified で止める',
    async ({ head, diff }) => {
      const { result } = await compare(BASE, head);
      const failure = result._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [diff],
      });
      expect(failure.message.split(': ').at(-1)).toBe(diff);
      expect(failure.message).not.toContain(' / ');
    },
  );

  it.each([
    { name: 'e2e/', path: 'E2E/b.ts', code: 'protected_e2e_modified' },
    { name: '設定', path: 'KEEL.config.json', code: 'protected_config_modified' },
  ])(
    '凍結の時からある$nameの別名は、凍結したコミットを直す案内で止める',
    async ({ path, code }) => {
      const entries = [...BASE, { path }];
      const { result } = await compare(entries, entries);
      const failure = result._unsafeUnwrapErr();
      expect(failure).toMatchObject({ code, protectedDiff: [path] });
      expect(failure.message).toContain('凍結したコミット');
      expect(failure.message).not.toContain('足されている');
    },
  );

  it.each([
    { name: 'リンク', mode: LINK, path: 'e2e/link' },
    { name: 'サブモジュール', mode: SUBMODULE, path: 'patches/lib' },
    { name: '下の階層の .npmrc のリンク', mode: LINK, path: 'apps/web/.npmrc' },
    { name: 'package.json のリンク', mode: LINK, path: 'package.json' },
  ])(
    '$name は、凍結の時からでも凍結の後でも tracked_link_or_submodule で止める',
    async ({ mode, path }) => {
      const entries = [...BASE.filter((entry) => entry.path !== path), { path, mode }];
      const added = (await compare(BASE, entries)).result._unsafeUnwrapErr();
      expect(added).toMatchObject({ code: 'tracked_link_or_submodule', protectedDiff: [path] });
      expect(added.message).toContain('以降に');
      expect(added.message).not.toContain('凍結したコミット');

      const frozen = (await compare(entries, entries)).result._unsafeUnwrapErr();
      expect(frozen).toMatchObject({ code: 'tracked_link_or_submodule', protectedDiff: [path] });
      expect(frozen.message).toContain('凍結したコミット');
      expect(frozen.message).not.toContain('以降に');
    },
  );

  it.each([
    { name: '凍結したコミットだけ', frozen: true, head: false, guide: '取り直してください' },
    { name: 'HEAD だけ', frozen: false, head: true, guide: '除外してください' },
    { name: '両方', frozen: true, head: true, guide: '除外してください' },
  ])(
    '.keel/qa-seed.json が$nameにあれば forbidden_qa_artifact_tracked で止める',
    async (variant) => {
      const seeded = [...BASE, { path: '.keel/qa-seed.json' }];
      const { result } = await compare(
        variant.frozen ? seeded : BASE,
        variant.head ? seeded : BASE,
      );
      const failure = result._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        code: 'forbidden_qa_artifact_tracked',
        protectedDiff: ['.keel/qa-seed.json'],
      });
      expect(failure.message).toContain(variant.guide);
    },
  );

  it('.keel/qa-seed.json のリンクと別名は、成果物として止める', async () => {
    const path = '.keel/QA-seed.json';
    const link = [...BASE, { path: '.keel/qa-seed.json', mode: LINK }];
    expect((await compare(BASE, link)).result._unsafeUnwrapErr().code).toBe(
      'forbidden_qa_artifact_tracked',
    );
    expect((await compare(BASE, [...BASE, { path }])).result._unsafeUnwrapErr()).toMatchObject({
      code: 'forbidden_qa_artifact_tracked',
      protectedDiff: [path],
    });
  });

  it('HEAD を読めなければ git_failed で止める', async () => {
    const cwd = createTempDir('keel-qa-empty-');
    git(cwd, ['init', '-q', '-b', 'main']);
    const failure = (
      await readFetchedCommits({ cwd, qaSha: QaShaSchema.parse('a'.repeat(40)) }, { exec: runExec })
    )._unsafeUnwrapErr().failure;
    expect(failure).toMatchObject({ exitCode: 3, code: 'git_failed' });
    expect(failure.message).toContain('git rev-parse');
  });

  it.each(['merge-base', 'ls-tree', 'diff-tree', 'cat-file'])(
    '取り寄せた側で git %s が動かなければ、比べずに git_failed で止め、一時の場所を消す',
    async (subcommand) => {
      const { cwd, qaSha } = createQaRepo();
      const failure = (
        await readFetchedCommits(
          { cwd, qaSha: QaShaSchema.parse(qaSha) },
          {
            exec: (params) =>
              params.args.some((arg) => arg === subcommand)
                ? okAsync(
                    CheckResultSchema.parse({
                      status: 'failed',
                      ok: false,
                      name: 'git',
                      durationMs: 1,
                      exitCode: 124,
                      stdout: '',
                      stderr: 'timed out',
                    }),
                  )
                : runExec(params),
          },
        )
      )._unsafeUnwrapErr().failure;
      expect(failure).toMatchObject({ exitCode: 3, code: 'git_failed' });
      expect(failure.message).toContain(`git ${subcommand}`);
      expect(readdirSync(join(cwd, '.keel'))).toEqual([]);
    },
  );
});

describe('verifyQaShaGuards (保護対象と綴りだけが違う名前)', () => {
  const describeFrozenAliases = (qaSha: string, paths: readonly string[]): string =>
    `凍結したコミット（--qa-sha ${qaSha}）に、保護対象と綴りだけが違う名前（大文字と小文字の違いなど）が入っているため、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。認証情報などの秘密が無いことを確かめてから、正しい綴りに直してコミットへ入れ、そのコミット以降で QA を凍結し直してください: ${paths.join(', ')}`;

  const describeAddedAliases = (qaSha: string, paths: readonly string[]): string =>
    `--qa-sha ${qaSha} 以降に、保護対象と綴りだけが違う名前（大文字と小文字の違いなど）が足されているため、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、凍結の時の状態に戻してください（Git に入っていないファイルは、消さずに、止めて人に確かめてください）: ${paths.join(', ')}`;

  const E2E_CODE = 'protected_e2e_modified';
  const CONFIG_CODE = 'protected_config_modified';

  const newViolation = (code: string, message: string, protectedDiff: readonly string[]) => ({
    exitCode: 6,
    category: 'guard_violation',
    code,
    phase: 'PREFLIGHT',
    message,
    protectedDiff,
  });

  const ALIASES = [
    { path: 'E2E/qa/helper.js', code: E2E_CODE },
    { path: 'e2E/a/b/c.ts', code: E2E_CODE },
    { path: 'E2E', code: E2E_CODE },
    { path: 'PNPM-WORKSPACE.yaml', code: CONFIG_CODE },
    { path: '.NPMRC', code: CONFIG_CODE },
    { path: '.pnpmFile.cjs', code: CONFIG_CODE },
    { path: '.pnpm\ufb01le.mjs', code: CONFIG_CODE },
    { path: 'PATCHES/a.patch', code: CONFIG_CODE },
    { path: 'patche\u017f/a.patch', code: CONFIG_CODE },
    { path: 'Keel.Config.json', code: CONFIG_CODE },
    { path: '.\u212aeel-sha', code: CONFIG_CODE },
    { path: 'PACKAGE.json', code: CONFIG_CODE },
    { path: 'TSCONFIG.json', code: CONFIG_CODE },
    { path: 't\u017fconfig.base.json', code: CONFIG_CODE },
    { path: 'JSConfig.json', code: CONFIG_CODE },
    { path: 'apps/web/.NPMRC', code: CONFIG_CODE },
    { path: '.np\u200cmrc', code: CONFIG_CODE },
    { path: 'apps/web/\ufeff.npmrc', code: CONFIG_CODE },
    { path: 'e2\u200ce/qa/helper.js', code: E2E_CODE },
  ];

  const stageFile = (cwd: string, path: string): void => {
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
  };

  it.each(ALIASES)(
    '凍結の後に $path が索引に入っていれば、コミットの前でも後でも、戻すよう案内して止める',
    async ({ path, code }) => {
      const { cwd, qaSha } = createQaRepo();
      stageFile(cwd, path);
      const expected = newViolation(code, describeAddedAliases(qaSha, [path]), [path]);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

      git(cwd, ['commit', '-q', '-m', 'chore: add an alias']);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
    },
  );

  it.each(ALIASES)(
    '凍結したコミットに $path が入っていれば、後で外していても、綴りを直して凍結し直すよう案内して止める',
    async ({ path, code }) => {
      const { cwd } = createQaRepo();
      stageFile(cwd, path);
      git(cwd, ['commit', '-q', '-m', 'qa: freeze an alias']);
      const qaSha = git(cwd, ['rev-parse', 'HEAD']);
      const expected = newViolation(code, describeFrozenAliases(qaSha, [path]), [path]);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

      git(cwd, ['rm', '-q', '--cached', path]);
      git(cwd, ['commit', '-q', '-m', 'chore: remove the alias']);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
    },
  );

  it('手元に正しい綴りの新しいヘルパーを置き、別名で索引に入れて隠しても止め、外すと隠れていたファイルを止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, 'e2e', 'qa', 'helper.js'), 'export const value = 1;\n');
    stageFile(cwd, 'E2E/qa/helper.js');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().protectedDiff).toContain(
      'E2E/qa/helper.js',
    );

    git(cwd, ['rm', '-q', '-f', '--cached', 'E2E/qa/helper.js']);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: E2E_CODE,
      protectedDiff: ['e2e/qa/helper.js'],
    });
  });

  it('一覧の先頭に来る、無視される文字で始まる別名も、その名前のまま報告して止める', async () => {
    const path = '\ufeffe2e/helper.ts';
    const { cwd, qaSha } = createQaRepo();
    stageFile(cwd, path);
    git(cwd, ['rm', '-q', '-r', '--cached', '--', 'e2e', '*.json', '*.yaml', '.gitignore']);
    expect(git(cwd, ['ls-files', '-z', '-t'])).toBe(`H ${path}\0`);
    const added = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(added.code).toBe(E2E_CODE);
    expect(added.message).toContain(describeAddedAliases(qaSha, [path]));

    git(cwd, ['commit', '-q', '-m', 'qa: freeze an alias']);
    const frozenSha = git(cwd, ['rev-parse', 'HEAD']);
    const frozen = (await runGuards(cwd, frozenSha))._unsafeUnwrapErr();
    expect(frozen.code).toBe(E2E_CODE);
    expect(frozen.message).toContain(describeFrozenAliases(frozenSha, [path]));
  });

  it('印の付いた別名も止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    stageFile(cwd, '.NPMRC');
    git(cwd, ['update-index', '--skip-worktree', '.NPMRC']);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: CONFIG_CODE,
      protectedDiff: ['.NPMRC'],
    });
  });

  it.each([
    { path: '.NPMRC', shown: '.NPMRC' },
    { path: 'Patches/a.patch', shown: 'Patches' },
    { path: 'keel.CONFIG.json', shown: 'keel.CONFIG.json' },
    { path: 'TsConfig.json', shown: 'TsConfig.json' },
    { path: 'apps/web/.Npmrc', shown: 'apps/web/.Npmrc' },
    { path: '.np\u200cmrc', shown: '.np\u200cmrc' },
    { path: 'apps/web/.np\u200cmrc', shown: 'apps/web/.np\u200cmrc' },
    { path: 'apps/web/\ufeff.npmrc\u206f', shown: 'apps/web/\ufeff.npmrc\u206f' },
  ])(
    '手元だけにある $path も、未追跡でも無視されていても、消さずに人に確かめるよう案内して止める',
    async ({ path, shown }) => {
      const { cwd, qaSha } = createQaRepo();
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), 'x\n');
      const expected = newViolation(CONFIG_CODE, describeAddedAliases(qaSha, [shown]), [shown]);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

      writeFileSync(join(cwd, '.git', 'info', 'exclude'), `${path}\n`);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
    },
  );

  it('e2e を E2E に改名して新しいファイルを足しても止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    renameSync(join(cwd, 'e2e'), join(cwd, 'E2E'));
    writeFileSync(join(cwd, 'E2E', 'qa', 'helper.js'), 'export const value = 1;\n');

    const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(failure.code).toBe(E2E_CODE);
    expect(failure.protectedDiff).toContain('E2E');
  });

  it('凍結の時からの別名と、凍結の後の別名と、変更が同時にあれば、原因ごとに分けて文面に出す', async () => {
    const { cwd } = createQaRepo();
    stageFile(cwd, 'E2E/frozen.ts');
    git(cwd, ['commit', '-q', '-m', 'qa: freeze an alias']);
    const qaSha = git(cwd, ['rev-parse', 'HEAD']);
    stageFile(cwd, 'E2e/added.ts');
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'export [];\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
      newViolation(
        E2E_CODE,
        [
          `--qa-sha ${qaSha} 以降に e2e/ が変更されています: e2e/qa/invoice.qa.spec.ts`,
          describeFrozenAliases(qaSha, ['E2E/frozen.ts']),
          describeAddedAliases(qaSha, ['E2e/added.ts']),
        ].join(' / '),
        ['E2E/frozen.ts', 'E2e/added.ts', 'e2e/qa/invoice.qa.spec.ts'],
      ),
    );
  });

  it('名前の中で無視される文字は、旧形式の macOS 拡張が無視する範囲だけである', async () => {
    const newNames = (codes: readonly number[]): readonly string[] =>
      codes.map((code) => `.np${String.fromCodePoint(code)}mrc`);
    const newRange = (first: number, last: number): readonly number[] =>
      Array.from({ length: last - first + 1 }, (_, index) => first + index);
    const ignored = newNames([
      ...newRange(0x200c, 0x200f),
      ...newRange(0x202a, 0x202e),
      ...newRange(0x206a, 0x206f),
      0xfeff,
    ]);
    const kept = newNames([0x00ad, 0x200b, 0x2010, 0x2029, 0x202f, 0x2060, 0x2069, 0x2070, 0xfefe]);
    const { cwd, qaSha } = createQaRepo();
    [...ignored, ...kept].forEach((path) => {
      stageFile(cwd, path);
    });

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: CONFIG_CODE,
      protectedDiff: ignored,
    });
  });

  it('設定の別名と変更が同時にあれば、原因ごとに分けて文面に出す', async () => {
    const { cwd, qaSha } = createQaRepo();
    stageFile(cwd, '.NPMRC');
    writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages:\n  - fake/*\n');

    const { message, protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(protectedDiff).toEqual(['.NPMRC', 'pnpm-workspace.yaml']);
    const parts = message.split(' / ');
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/: pnpm-workspace\.yaml$/);
    expect(parts[1]).toBe(describeAddedAliases(qaSha, ['.NPMRC']));
  });

  it('凍結したコミットの別名が手元のルートにあれば、索引から外した後でも、凍結の後に足されたとは言わない', async () => {
    const { cwd } = createQaRepo();
    writeFileSync(join(cwd, '.NPMRC'), 'a=1\n');
    mkdirSync(join(cwd, 'Patches'));
    writeFileSync(join(cwd, 'Patches', 'a.patch'), 'x\n');
    const qaSha = commitAll(cwd, 'qa: freeze aliases');

    const paths = ['.NPMRC', 'Patches/a.patch'];
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
      newViolation(CONFIG_CODE, describeFrozenAliases(qaSha, paths), paths),
    );

    git(cwd, ['rm', '-q', '-r', '--cached', '--', ...paths]);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(
      newViolation(CONFIG_CODE, describeFrozenAliases(qaSha, paths), paths),
    );
  });

  it.each([
    ['README.md'],
    ['E2E-notes/a.ts'],
    ['docs/E2E/a.ts'],
    ['apps/web/PACKAGE.json'],
    ['.npmrc.EXAMPLE'],
    ['apps/web/.npmrc.EXAMPLE'],
    ['apps/web/TSCONFIG.json'],
    ['Patches.md'],
    ['.KEEL/notes.md'],
  ])('保護対象の別名ではない %s は、索引とコミットと手元のどこにあっても止めない', async (path) => {
    const { cwd, qaSha } = createQaRepo();
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), 'x\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    const frozenSha = commitAll(cwd, 'docs: add');
    for (const sha of [qaSha, frozenSha]) {
      expect((await runGuards(cwd, sha))._unsafeUnwrap()).toEqual({
        qaSha: sha,
        protectedDiff: [],
      });
    }
  });

  it('Git の中にだけある .Keel という名前のファイルは、止めない', async () => {
    const { cwd, qaSha } = createQaRepo();
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},.Keel`]);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    git(cwd, ['commit', '-q', '-m', 'docs: add']);
    const frozenSha = git(cwd, ['rev-parse', 'HEAD']);
    for (const sha of [qaSha, frozenSha]) {
      expect((await runGuards(cwd, sha))._unsafeUnwrap()).toEqual({
        qaSha: sha,
        protectedDiff: [],
      });
    }
  });

  it('.keel/qa-seed.json の別名のリンクも止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    git(cwd, ['update-index', '--add', '--cacheinfo', `120000,${blob},.KEEL/qa-seed.json`]);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'tracked_link_or_submodule',
      protectedDiff: ['.KEEL/qa-seed.json'],
    });
  });

  it.each([['hidden.SPEC.ts'], ['hidden.Test.mjs']])(
    '無視された Playwright の出力先に隠した、大文字を含む名前の %s を止める',
    async (name) => {
      const { cwd, qaSha } = createQaRepo();
      writeFileSync(join(cwd, '.git', 'info', 'exclude'), 'e2e/test-results\n');
      mkdirSync(join(cwd, 'e2e', 'test-results'));
      writeFileSync(join(cwd, 'e2e', 'test-results', name), 'export {};\n');

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: E2E_CODE,
        protectedDiff: [`e2e/test-results/${name}`],
      });
    },
  );

  it('出力先の綴りが違えば、無視されていても Playwright の出力物とはみなさずに止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.git', 'info', 'exclude'), 'e2e/Test-Results\n');
    mkdirSync(join(cwd, 'e2e', 'Test-Results'));
    writeFileSync(join(cwd, 'e2e', 'Test-Results', 'trace.zip'), 'zip');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: E2E_CODE,
      protectedDiff: ['e2e/Test-Results/trace.zip'],
    });
  });
});

describe('verifyQaShaGuards (下の階層の .npmrc)', () => {
  const NPMRC = 'apps/web/.npmrc';

  const place = (cwd: string, path: string, content: string): void => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };

  it.each([
    ['未追跡', ''],
    ['名前で無視', '.npmrc\n'],
    ['親のディレクトリごと無視', 'apps\n'],
  ])(
    '凍結の後に足した %s の .npmrc を、秘密を確かめるよう案内して止める',
    async (_label, exclude) => {
      const { cwd, qaSha } = createQaRepo();
      writeFileSync(join(cwd, '.git', 'info', 'exclude'), exclude);
      place(cwd, NPMRC, '//registry.example.test/:_authToken=hunter2\n');

      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [NPMRC],
      });
      expect(failure.message).toContain('Git に入っていない');
      expect(failure.message).toContain('秘密があるなら、Git に入れずに止めて');
      expect(failure.message).not.toContain('hunter2');
    },
  );

  it('凍結の後に足した .npmrc を、索引に入れただけでもコミットしても、変更として止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, NPMRC, 'script-shell=/bin/true\n');
    git(cwd, ['add', '-A']);
    for (const commit of [false, true]) {
      if (commit) {
        git(cwd, ['commit', '-q', '-m', 'chore: add']);
      }
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure.protectedDiff).toEqual([NPMRC]);
      expect(failure.message).toContain('変更されています');
      expect(failure.message).not.toContain('Git に入っていない');
    }
  });

  it('凍結の時からある .npmrc は、そのままなら通り、消すか Git から外すと止める', async () => {
    const { cwd } = createQaRepo();
    place(cwd, NPMRC, 'a=1\n');
    const qaSha = commitAll(cwd, 'qa: freeze');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    git(cwd, ['rm', '-q', '--cached', NPMRC]);
    const untracked = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(untracked.protectedDiff).toEqual([NPMRC]);
    expect(untracked.message).toContain('その後 Git から外されています');

    rmSync(join(cwd, NPMRC));
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().protectedDiff).toEqual([NPMRC]);
  });

  it('pathspec の記号を含む場所の .npmrc も、書き換えると止める', async () => {
    const { cwd } = createQaRepo();
    const path = ':(exclude)apps/[a]*/.npmrc';
    place(cwd, path, 'a=1\n');
    const qaSha = commitAll(cwd, 'qa: freeze');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    place(cwd, path, 'a=2\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().protectedDiff).toEqual([path]);
  });

  const LEADING_SPACES = [' ', '\t', '\n', '\r', '\u00a0', '\u3000', '\ufeff', ' \n '];

  it.each(LEADING_SPACES.map((space) => ({ space: JSON.stringify(space), directory: space })))(
    '名前が空白 $space で始まる場所の .npmrc も、足しても、凍結の後に書き換えても止める',
    async ({ directory }) => {
      const path = `${directory}apps/.npmrc`;
      const added = createQaRepo();
      place(added.cwd, path, 'a=1\n');
      expect((await runGuards(added.cwd, added.qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_config_modified',
        protectedDiff: [path],
      });
      writeFileSync(join(added.cwd, '.git', 'info', 'exclude'), '.npmrc\n');
      expect((await runGuards(added.cwd, added.qaSha))._unsafeUnwrapErr().protectedDiff).toEqual([
        path,
      ]);

      const { cwd } = createQaRepo();
      place(cwd, path, 'a=1\n');
      const qaSha = commitAll(cwd, 'qa: freeze');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
      place(cwd, path, 'a=2\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_config_modified',
        protectedDiff: [path],
      });
    },
  );

  it.each([['\n/.npmrc'], [' /.npmrc'], ['apps /.npmrc'], ['apps\n/.npmrc']])(
    '名前の終わりが空白か、空白だけの場所 %j の .npmrc も、足すと止める',
    async (path) => {
      const { cwd, qaSha } = createQaRepo();
      place(cwd, path, 'a=1\n');

      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().protectedDiff).toEqual([path]);
    },
  );

  it('node_modules の中と、別のリポジトリの中の .npmrc では止めない', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, 'node_modules/lib/.npmrc', 'a=1\n');
    place(cwd, 'apps/web/node_modules/lib/.npmrc', 'a=1\n');
    place(cwd, 'worktrees/other/.npmrc', 'a=1\n');
    git(join(cwd, 'worktrees', 'other'), ['init', '-q']);
    place(cwd, 'vendor/node_modules/lib/.npmrc', 'a=1\n');
    place(cwd, 'vendor/node_modules/other/.NPMRC', 'a=1\n');
    git(cwd, ['add', '-f', 'vendor']);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  const INCOMPLETE_LISTING = {
    exitCode: 3,
    category: 'infra_error',
    code: 'git_failed',
    phase: 'PREFLIGHT',
  };

  const ADDED_NPMRC = {
    exitCode: 6,
    code: 'protected_config_modified',
    protectedDiff: [NPMRC],
  };

  const IS_ROOT = process.getuid?.() === 0;

  it.each([
    { label: '0111', mode: 0o111 },
    { label: '0300', mode: 0o300 },
    { label: '0000', mode: 0o000 },
  ])(
    '一覧を取れないディレクトリ（モード $label）に .npmrc を足すと、調べ切れないものとして止め、読めるようにすると変更として止める（root はいつでも一覧を取れるので、初めから変更として止まる）',
    async ({ mode }) => {
      const repo = createQaRepo();
      place(repo.cwd, NPMRC, 'a=1\n');

      const failure = (await runGuardsWithMode(repo, 'apps/web', mode))._unsafeUnwrapErr();
      expect(failure).toMatchObject(IS_ROOT ? ADDED_NPMRC : INCOMPLETE_LISTING);
      expect(failure.message).toContain('apps/web/');
      expect(failure.message).toContain(IS_ROOT ? NPMRC : '--qa-sha を外して実行しないでください');
      expect((await runGuards(repo.cwd, repo.qaSha))._unsafeUnwrapErr()).toMatchObject(ADDED_NPMRC);
    },
  );

  const runGuardsWithResults = (
    { cwd, qaSha }: ReturnType<typeof createQaRepo>,
    changesOf: (args: readonly string[]) => Readonly<Record<string, unknown>>,
  ): ReturnType<typeof verifyQaShaGuards> =>
    verifyQaShaGuards(
      { cwd, qaSha: QaShaSchema.parse(qaSha) },
      {
        exec: (params) =>
          runExec(params).map((result) =>
            CheckResultSchema.parse({ ...result, ...changesOf(params.args) }),
          ),
      },
    );

  const runGuardsWithWarning = (
    repo: ReturnType<typeof createQaRepo>,
    isWarned: (args: readonly string[]) => boolean,
    changes: Readonly<Record<string, unknown>> = {},
  ): ReturnType<typeof verifyQaShaGuards> =>
    runGuardsWithResults(repo, (args) =>
      isWarned(args) ? { stderr: 'Warnung: apps/web/', ...changes } : {},
    );

  const isConfigDiscovery = (args: readonly string[]): boolean =>
    args.includes('--others') && args.includes('--exclude=node_modules');

  it('Git が下の階層の .npmrc を探す途中で警告を出したら、どの言語の警告でも、その内容と直し方を出して止める', async () => {
    const repo = createQaRepo();

    expect((await runGuardsWithWarning(repo, isConfigDiscovery))._unsafeUnwrapErr()).toMatchObject({
      ...INCOMPLETE_LISTING,
      message:
        '下の階層の .npmrc を探す途中で Git が警告を出したため、すべてを調べ切れず、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、次の警告の原因を直してから、やり直してください（読めないディレクトリなら、読めるように権限を直すか、案件の外へ移します）: Warnung: apps/web/',
    });
  });

  const addUnknownIndexExtension = (cwd: string): void => {
    const path = join(cwd, '.git', 'index');
    const content = Buffer.concat([
      readFileSync(path).subarray(0, -20),
      Buffer.from('ZZZZ\0\0\0\0', 'latin1'),
    ]);
    writeFileSync(path, Buffer.concat([content, createHash('sha1').update(content).digest()]));
  };

  it.each<{
    readonly label: string;
    readonly warning: string;
    readonly change: (cwd: string) => void;
  }>([
    {
      label: '廃止された設定キー',
      warning: 'core.fsyncObjectFiles',
      change: (cwd) => {
        git(cwd, ['config', 'core.fsyncObjectFiles', 'true']);
      },
    },
    { label: '索引の知らない拡張', warning: 'ZZZZ', change: addUnknownIndexExtension },
  ])(
    '$labelのために Git がいつも出す警告では止めず、読めないディレクトリの警告が重なれば、その警告だけを出して止める',
    async ({ warning, change }) => {
      const repo = createQaRepo();
      change(repo.cwd);
      const listed = spawnSync('git', ['ls-files', '--others'], {
        cwd: repo.cwd,
        encoding: 'utf8',
      });
      expect(listed.stderr).toContain(warning);
      expect((await runGuards(repo.cwd, repo.qaSha))._unsafeUnwrap()).toEqual({
        qaSha: repo.qaSha,
        protectedDiff: [],
      });

      place(repo.cwd, NPMRC, 'a=1\n');
      const failure = (await runGuardsWithMode(repo, 'apps/web', 0o111))._unsafeUnwrapErr();
      expect(failure).toMatchObject(IS_ROOT ? ADDED_NPMRC : INCOMPLETE_LISTING);
      expect(failure.message).toContain('apps/web/');
      expect(failure.message).not.toContain(warning);
    },
  );

  it.each([
    { label: '同じ', others: 'known', discovery: 'known', shown: '' },
    { label: '探すときには出ない', others: 'known\nhint', discovery: 'known', shown: '' },
    { label: '順番だけが違う', others: 'known\nhint', discovery: 'hint\nknown', shown: '' },
    {
      label: '探すときの方が 1 回多い',
      others: 'known',
      discovery: 'known\nknown',
      shown: 'known',
    },
    { label: '途中に 1 行多い', others: 'a\nb', discovery: 'a\nlocked\nb', shown: 'locked' },
  ])(
    'ほかの Git のコマンドの警告と比べて、探すときに増えた分があるときだけ、増えた分を出して止める（$label）',
    async ({ others, discovery, shown }) => {
      const repo = createQaRepo();
      const result = await runGuardsWithResults(repo, (args) => ({
        stderr: isConfigDiscovery(args) ? discovery : others,
      }));

      expect(
        result.match(
          () => '',
          (failure) => failure.message.split('案件の外へ移します）: ')[1],
        ),
      ).toBe(shown);
    },
  );

  it('Git が下の階層の .npmrc を探すこと自体に失敗したら止める', async () => {
    const failure = (
      await runGuardsWithWarning(createQaRepo(), isConfigDiscovery, {
        status: 'failed',
        ok: false,
        exitCode: 128,
        stderr: 'fatal: broken',
      })
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject(INCOMPLETE_LISTING);
    expect(failure.message).toMatch(/^git ls-files .*失敗しました \(exit 128\): fatal: broken$/);
  });

  it('一覧を読む関数の引数は、今使っている形だけを型で受け取る（名前の前の印を外す引数は足せない）', () => {
    expectTypeOf<['ls-files', '-z', '-t']>().toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-tree', '-r', '-z', '--name-only']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-tree', '-r', '-z', '--name-only', 'HEAD']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-tree', '-r', '-z', '--name-only', QaSha]>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-tree', '-r', '-z', QaSha, '--name-only']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-files', '-z', '--others']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-files', '-z', '-t', '--format=%(path)']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<
      ['ls-files', '-z', '-t', '--others', '--exclude=node_modules', '--format=%(path)']
    >().not.toExtend<QaGitListingArgs>();
    expectTypeOf<
      ['ls-files', '-z', '-t', '--others', '--exclude-standard', '--format=%(path)']
    >().not.toExtend<QaGitListingArgs>();
    expectTypeOf<
      ['ls-files', '-z', '-t', '--others', '--ignored', '--exclude-standard', '--format=%(path)']
    >().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['ls-files', '-z', '-v', '--format=%(path)']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['diff', '-z', '--name-only', QaSha]>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<
      [
        'diff',
        '-z',
        '--name-only',
        '--no-renames',
        '--line-prefix=/',
        '--line-prefix=',
        QaSha,
        '--',
      ]
    >().not.toExtend<QaGitListingArgs>();
    expectTypeOf<['check-attr', '-z', 'filter', '--all']>().not.toExtend<QaGitListingArgs>();
    expectTypeOf<string[]>().not.toExtend<QaGitListingArgs>();
  });

  it('ほかの Git のコマンドが成功して警告を出しても止めない', async () => {
    const repo = createQaRepo();

    expect(
      (await runGuardsWithWarning(repo, (args) => !isConfigDiscovery(args)))._unsafeUnwrap(),
    ).toEqual({ qaSha: repo.qaSha, protectedDiff: [] });
  });

  it('調べ切れない場所があっても、見つかった違反があれば、そちらを先に報告する', async () => {
    const repo = createQaRepo();
    place(repo.cwd, '.keel/qa-seed.json', '{}\n');
    git(repo.cwd, ['add', '-f', '.keel/qa-seed.json']);
    expect((await runGuardsWithWarning(repo, isConfigDiscovery))._unsafeUnwrapErr()).toMatchObject({
      code: 'forbidden_qa_artifact_tracked',
    });

    place(repo.cwd, NPMRC, 'a=1\n');
    place(repo.cwd, 'pnpm-workspace.yaml', 'packages:\n  - fake/*\n');
    expect((await runGuardsWithWarning(repo, isConfigDiscovery))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_config_modified',
      protectedDiff: [NPMRC, 'pnpm-workspace.yaml'],
    });

    place(repo.cwd, 'e2e/qa/added.ts', 'export {};\n');
    expect((await runGuardsWithWarning(repo, isConfigDiscovery))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/added.ts'],
    });
  });

  it.each([
    { label: 'node_modules の中', directory: 'apps/web/node_modules/lib', isRepository: false },
    { label: '別のリポジトリ', directory: 'worktrees/other', isRepository: true },
  ])(
    '$labelなら、一覧を取れないディレクトリがあっても止めない',
    async ({ directory, isRepository }) => {
      const repo = createQaRepo();
      place(repo.cwd, `${directory}/.npmrc`, 'a=1\n');
      if (isRepository) {
        git(join(repo.cwd, directory), ['init', '-q']);
      }

      expect((await runGuardsWithMode(repo, directory, 0o111))._unsafeUnwrap()).toEqual({
        qaSha: repo.qaSha,
        protectedDiff: [],
      });
    },
  );
});

describe('verifyQaShaGuards (Playwright が読む tsconfig)', () => {
  const PACKAGE_EXTENDS = '@keel/config/tsconfig.base.json';
  const REDIRECT = JSON.stringify({
    compilerOptions: { paths: { '@playwright/test': ['./fake.ts'] } },
  });

  const place = (cwd: string, path: string, content: string): void => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };

  const freezeWith = (
    files: Readonly<Record<string, string>>,
  ): { readonly cwd: DirectoryPath; readonly qaSha: string } => {
    const { cwd } = createQaRepo();
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\n.keel\n');
    Object.entries(files).forEach(([path, content]) => {
      place(cwd, path, content);
    });
    return { cwd, qaSha: commitAll(cwd, 'qa: freeze') };
  };

  const STANDARD = {
    'e2e/tsconfig.json': '{"extends":"../tsconfig.base.json","include":["**/*.ts"]}\n',
    'tsconfig.base.json': `{"extends":"${PACKAGE_EXTENDS}"}\n`,
    'apps/web/tsconfig.json': '{"extends":"../../tsconfig.base.json"}\n',
  };

  it('標準の構成は、アプリ側の tsconfig を変えても止めない', async () => {
    const { cwd, qaSha } = freezeWith(STANDARD);
    place(cwd, `node_modules/${PACKAGE_EXTENDS}`, '{}\n');
    place(cwd, 'apps/web/tsconfig.json', REDIRECT);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([['tsconfig.json'], ['tsconfig.base.json'], ['jsconfig.json']])(
    '凍結の後に足した %s は、未追跡でもコミットしても止める',
    async (path) => {
      const { cwd, qaSha } = freezeWith({});
      place(cwd, path, REDIRECT);
      const untracked = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(untracked).toMatchObject({
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [path],
      });
      expect(untracked.message).toContain('消さずにコミットへ入れ');

      commitAll(cwd, 'chore: add');
      const committed = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(committed.protectedDiff).toEqual([path]);
      expect(committed.message).toContain('変更されています');
    },
  );

  const CHAINS: readonly {
    readonly label: string;
    readonly files: Readonly<Record<string, string>>;
    readonly target: string;
  }[] = [
    {
      label: '2 段の extends',
      files: {
        'e2e/tsconfig.json': '{"extends":"../tsconfig.base.json"}',
        'tsconfig.base.json': '{"extends":"./configs/shared.json"}',
      },
      target: 'configs/shared.json',
    },
    {
      label: 'e2e/ の下の階層の、配列の 2 つ目の extends',
      files: { 'e2e/qa/tsconfig.json': '{"extends":["../base.json","../../configs/b.json"]}' },
      target: 'configs/b.json',
    },
    {
      label: '拡張子の無い extends',
      files: { 'tsconfig.json': '{"extends":"./configs/shared"}' },
      target: 'configs/shared.json',
    },
    {
      label: 'references',
      files: { 'e2e/tsconfig.json': '{"references":[{"path":"../configs/ref.json"}]}' },
      target: 'configs/ref.json',
    },
    {
      label: 'コメントと末尾のカンマがある jsconfig.json',
      files: { 'e2e/jsconfig.json': '{\n// 共通\n"extends": "../configs/shared.json",\n}' },
      target: 'configs/shared.json',
    },
    {
      label: 'ルートの jsconfig.json の extends',
      files: { 'jsconfig.json': '{"extends":"./configs/shared.json"}' },
      target: 'configs/shared.json',
    },
    {
      label: '大文字を含む名前の tsconfig',
      files: { 'e2e/TSCONFIG.json': '{"extends":"../configs/shared.json"}' },
      target: 'configs/shared.json',
    },
    {
      label: 'pathspec の記号を含む名前',
      files: { 'tsconfig.json': '{"extends":"./configs/[o]*.json"}' },
      target: 'configs/[o]*.json',
    },
    {
      label: '改行を含むディレクトリの中の tsconfig',
      files: { 'e2e/a\nb/tsconfig.json': '{"extends":"../../configs/shared.json"}' },
      target: 'configs/shared.json',
    },
  ];

  it.each(CHAINS)('$label の先のファイルを変えると止め、戻すと通す', async ({ files, target }) => {
    const { cwd, qaSha } = freezeWith({ ...files, [target]: '{}\n', 'configs/other.json': '{}\n' });
    place(cwd, 'configs/other.json', REDIRECT);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    place(cwd, target, REDIRECT);
    for (const commit of [false, true]) {
      if (commit) {
        commitAll(cwd, 'chore: change');
      }
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [target],
      });
    }

    place(cwd, target, '{}\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([
    ['docs/e2e/tsconfig.json', '../../configs/shared.json'],
    ['e2e/my-tsconfig.json', '../configs/shared.json'],
    ['e2e/tsconfig-json', '../configs/shared.json'],
    ['e2e/tsconfig.json.bak', '../configs/shared.json'],
  ])('Playwright が自分からは読まない %s からは、たどらない', async (path, reference) => {
    const { cwd, qaSha } = freezeWith({
      [path]: JSON.stringify({ extends: reference }),
      'configs/shared.json': '{}\n',
    });
    place(cwd, 'configs/shared.json', REDIRECT);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each([
    ['e2e/node_modules/lib/tsconfig.json', '../../../apps/web/tsconfig.json'],
    ['e2e/sub/node_modules/lib/tsconfig.json', '../../../../apps/web/tsconfig.json'],
  ])(
    'Git に入っている %s からは、たどらない（そのファイル自身は e2e/ の一部として守る）',
    async (path, reference) => {
      const { cwd, qaSha } = freezeWith({
        '.gitignore': '.keel\n',
        [path]: JSON.stringify({ extends: reference }),
        'apps/web/tsconfig.json': '{}\n',
      });
      expect(git(cwd, ['ls-files', '--', path])).toBe(path);
      place(cwd, 'apps/web/tsconfig.json', REDIRECT);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      place(cwd, path, '{}\n');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_e2e_modified',
        protectedDiff: [path],
      });
    },
  );

  it('e2e/sub/tsconfig.json からは、アプリ側の tsconfig へもたどる', async () => {
    const { cwd, qaSha } = freezeWith({
      '.gitignore': '.keel\n',
      'e2e/sub/tsconfig.json': '{"extends":"../../apps/web/tsconfig.json"}',
      'apps/web/tsconfig.json': '{}\n',
    });
    place(cwd, 'apps/web/tsconfig.json', REDIRECT);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      code: 'protected_config_modified',
      protectedDiff: ['apps/web/tsconfig.json'],
    });
  });

  const freezeWithPackage = (
    files: Readonly<Record<string, string>>,
  ): { readonly cwd: DirectoryPath; readonly qaSha: string } => {
    const frozen = freezeWith(files);
    mkdirSync(join(frozen.cwd, 'node_modules', '@acme'), { recursive: true });
    symlinkSync('../../packages/tsconfig', join(frozen.cwd, 'node_modules', '@acme', 'tsconfig'));
    return frozen;
  };

  it.each<{
    readonly label: string;
    readonly reference: string;
    readonly others: Readonly<Record<string, string>>;
  }>([
    {
      label: 'ほかのファイルが残る',
      reference: '@acme/tsconfig/base.json',
      others: { 'packages/tsconfig/other.json': '{}\n' },
    },
    {
      label: 'ディレクトリごと無くなり、リンクが切れる',
      reference: '@acme/tsconfig/base.json',
      others: {},
    },
    {
      label: '代わりに読まれる tsconfig が凍結の時からある',
      reference: '@acme/tsconfig/base',
      others: { 'packages/tsconfig/base/tsconfig.json': REDIRECT },
    },
  ])(
    '案件の中のパッケージを名前で指す extends の先を消すと、$label案件でも、手元だけでもコミットしても止める',
    async ({ reference, others }) => {
      const target = 'packages/tsconfig/base.json';
      const { cwd, qaSha } = freezeWithPackage({
        'tsconfig.json': JSON.stringify({ extends: reference }),
        [target]: '{}\n',
        ...others,
      });
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      const expected = {
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [target],
      };
      rmSync(join(cwd, target));
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

      git(cwd, ['rm', '-q', target]);
      git(cwd, ['commit', '-q', '-m', 'chore: remove']);
      expect(existsSync(join(cwd, 'packages'))).toBe(Object.keys(others).length > 0);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
    },
  );

  it('名前で指した先から .. で上がる extends は、Playwright が読むファイルだけを守る', async () => {
    const target = 'configs/shared.json';
    const { cwd, qaSha } = freezeWithPackage({
      'tsconfig.json': '{"extends":"@acme/tsconfig/base.json"}\n',
      'packages/tsconfig/base.json':
        '{"extends":["../../../configs/shared.json","../other/base.json"]}\n',
      'packages/other/base.json': '{}\n',
      [target]: '{}\n',
    });
    place(cwd, 'packages/other/base.json', REDIRECT);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    place(cwd, target, REDIRECT);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_config_modified',
      protectedDiff: [target],
    });
  });

  const LAST_SHARED = '@acme/tsconfig/99.json';

  const freezeWithThousandLinkedFiles = (
    rootConfig: Readonly<Record<string, unknown>>,
  ): ReturnType<typeof freezeWithPackage> => {
    const names = Array.from({ length: 10 }, (_, index) => `packages/p${index}`);
    const frozen = freezeWithPackage({
      'tsconfig.json': JSON.stringify({
        ...rootConfig,
        references: names.map((name) => ({ path: `./${name}/tsconfig.json` })),
      }),
      ...Object.fromEntries(
        names.flatMap((name) => [
          [`${name}/tsconfig.json`, '{"extends":"@acme/tsconfig/0.json"}\n'],
          [`${name}/configs/own.json`, '{}\n'],
        ]),
      ),
      ...Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [
          `packages/tsconfig/${index}.json`,
          JSON.stringify({
            extends: index < 99 ? `./${index + 1}.json` : '../../../configs/own.json',
          }),
        ]),
      ),
    });
    names.forEach((name) => {
      const scope = join(frozen.cwd, name, 'node_modules', '@acme');
      mkdirSync(scope, { recursive: true });
      symlinkSync('../../../tsconfig', join(scope, 'tsconfig'));
    });
    return frozen;
  };

  it('リンク越しに 1,000 個のファイルを読む案件でも、最後に読む設定を変えると止める', async () => {
    const target = 'packages/p9/configs/own.json';
    const { cwd, qaSha } = freezeWithThousandLinkedFiles({});
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    place(cwd, target, REDIRECT);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_config_modified',
      protectedDiff: [target],
    });
  });

  it('リンク越しに 1,001 個のファイルを読む案件は、何も変えていなくても、確かめ切れないものとして止め、直し方を出す', async () => {
    const { cwd, qaSha } = freezeWithThousandLinkedFiles({ extends: LAST_SHARED });
    const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();

    expect(failure).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'protected_config_modified',
      phase: 'PREFLIGHT',
    });
    expect(failure.protectedDiff).toHaveLength(100);
    expect(failure.message).toContain(
      'リンク越しに読むファイルの数が上限（1000 個）を超えたため、Playwright が読む設定を最後までたどれず、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。凍結し直さず、止めて人に確かめてください: packages/tsconfig/0.json, ',
    );
  });

  it('案件の中のパッケージを名前で指す extends の先を変えると止め、戻すと通す', async () => {
    const target = 'packages/tsconfig/base.json';
    const { cwd, qaSha } = freezeWithPackage({
      'tsconfig.json': '{"extends":"@acme/tsconfig/base.json"}\n',
      [target]: '{}\n',
      'packages/tsconfig/other.json': '{}\n',
    });
    place(cwd, 'packages/tsconfig/other.json', REDIRECT);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

    place(cwd, target, REDIRECT);
    for (const commit of [false, true]) {
      if (commit) {
        commitAll(cwd, 'chore: change');
      }
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [target],
      });
    }

    place(cwd, target, '{}\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('パッケージ名の extends と同じ名前のファイルを案件の中に足すと、どの入れ方でも止める', async () => {
    const { cwd, qaSha } = freezeWith(STANDARD);
    place(cwd, PACKAGE_EXTENDS, REDIRECT);
    const expected = { code: 'protected_config_modified', protectedDiff: [PACKAGE_EXTENDS] };
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

    writeFileSync(join(cwd, '.git', 'info', 'exclude'), '@keel\n');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

    git(join(cwd, '@keel'), ['init', '-q']);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().protectedDiff).toContain(
      PACKAGE_EXTENDS,
    );

    rmSync(join(cwd, '@keel', '.git'), { recursive: true });
    git(cwd, ['add', '-f', PACKAGE_EXTENDS]);
    git(cwd, ['commit', '-q', '-m', 'chore: add']);
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);
  });

  it('extends の先のディレクトリがリンクなら、リンクとして止める', async () => {
    const { cwd } = freezeWith({ 'e2e/tsconfig.json': '{"extends":"../configs/shared.json"}' });
    const target = createTempDir('keel-qa-tsconfig-');
    writeFileSync(join(target, 'shared.json'), '{}\n');
    symlinkSync(target, join(cwd, 'configs'));
    symlinkSync(target, join(cwd, 'config'));
    const qaSha = commitAll(cwd, 'qa: freeze a link');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'tracked_link_or_submodule',
      protectedDiff: ['configs'],
    });
  });

  it('extends の先のファイル自身がリンクでも、リンクとして止める', async () => {
    const { cwd } = freezeWith({
      'e2e/tsconfig.json': '{"extends":"../configs/shared.json"}',
      'configs/real.json': '{}\n',
    });
    symlinkSync('real.json', join(cwd, 'configs', 'shared.json'));
    const qaSha = commitAll(cwd, 'qa: freeze a link');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'tracked_link_or_submodule',
      protectedDiff: ['configs/shared.json'],
    });
  });

  it('extends の先のディレクトリと綴りだけが違うリンクも、リンクとして止める', async () => {
    const { cwd, qaSha } = freezeWith({
      'e2e/tsconfig.json': '{"extends":"../basse/shared.json"}',
      'basse/shared.json': '{}\n',
    });
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    git(cwd, ['update-index', '--add', '--cacheinfo', `120000,${blob},ba\u1e9ee`]);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'tracked_link_or_submodule',
      protectedDiff: ['ba\u1e9ee'],
    });
  });

  const SPACED = ' configs/shared.json';

  it.each<{
    readonly label: string;
    readonly change: (cwd: string) => void;
    readonly message: string;
  }>([
    {
      label: '書き換えた',
      change: (cwd) => {
        place(cwd, SPACED, REDIRECT);
      },
      message: '変更されています',
    },
    {
      label: 'Git から外した',
      change: (cwd) => {
        git(cwd, ['rm', '-q', '--cached', SPACED]);
      },
      message: 'その後 Git から外されています',
    },
    {
      label: 'Git から外して無視した',
      change: (cwd) => {
        git(cwd, ['rm', '-q', '--cached', SPACED]);
        writeFileSync(join(cwd, '.git', 'info', 'exclude'), '*.json\n');
      },
      message: 'その後 Git から外されています',
    },
    {
      label: 'filter 属性を付けた',
      change: (cwd) => {
        writeFileSync(join(cwd, '.git', 'info', 'attributes'), 'shared.json filter=lfs\n');
      },
      message: 'filter 属性',
    },
    {
      label: '名前が空の filter 属性を付けた',
      change: (cwd) => {
        writeFileSync(join(cwd, '.git', 'info', 'attributes'), 'shared.json filter=\n');
      },
      message: 'filter 属性',
    },
  ])(
    '名前が空白で始まる extends の先を$label場合も、その名前のまま報告して止める',
    async ({ change, message }) => {
      const { cwd, qaSha } = freezeWith({
        'tsconfig.json': JSON.stringify({ extends: `./${SPACED}` }),
        [SPACED]: '{}\n',
      });
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });

      change(cwd);
      const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        code: 'protected_config_modified',
        protectedDiff: [SPACED],
      });
      expect(failure.message).toContain(message);
    },
  );

  const addToIndex = (cwd: string, path: string): void => {
    const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
    git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
  };

  const SPELLINGS = [
    { target: 'configs/shared.json', alias: 'configs/SHARED.json' },
    { target: 'configs/shared.json', alias: 'Configs/shared.json' },
    { target: 'configs/shared.json', alias: 'configs/\u017fhared.json' },
    { target: 'configs/shared.json', alias: 'configs/shared.js\u200con' },
    { target: 'configs/deep/shared.json', alias: 'configs/DEEP/shared.json' },
    { target: 'shared.json', alias: 'Shared.json' },
    { target: SPACED, alias: ' Configs/shared.json' },
  ];

  it.each(SPELLINGS)(
    'extends の先の $target と綴りだけが違う $alias が、索引かコミットに入っていると止める',
    async ({ target, alias }) => {
      const { cwd, qaSha } = freezeWith({
        'tsconfig.json': JSON.stringify({ extends: `./${target}` }),
        [target]: '{}\n',
      });
      addToIndex(cwd, alias);
      const added = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(added).toMatchObject({
        exitCode: 6,
        code: 'protected_config_modified',
        protectedDiff: [alias],
      });
      expect(added.message).toContain('以降に、保護対象と綴りだけが違う名前');

      git(cwd, ['commit', '-q', '-m', 'qa: freeze an alias']);
      const frozenSha = git(cwd, ['rev-parse', 'HEAD']);
      const frozen = (await runGuards(cwd, frozenSha))._unsafeUnwrapErr();
      expect(frozen.code).toBe('protected_config_modified');
      expect(frozen.protectedDiff).toContain(alias);
      expect(frozen.message).toContain('に、保護対象と綴りだけが違う名前');
      expect(frozen.message).toContain('凍結したコミット');

      git(cwd, ['rm', '-q', '--cached', alias]);
      git(cwd, ['commit', '-q', '-m', 'chore: remove the alias']);
      expect((await runGuards(cwd, frozenSha))._unsafeUnwrapErr()).toMatchObject({
        code: 'protected_config_modified',
        protectedDiff: [alias],
      });
    },
  );

  it.each([
    { target: 'configs/shared.json', alias: 'configs/SHARED.json' },
    { target: 'configs/deep/shared.json', alias: 'configs/DEEP/shared.json' },
    { target: 'configs/shared.json', alias: 'configs/shared.js\u200con' },
  ])(
    'extends の先の $target が手元で $alias という綴りだけになっていると、未追跡でも無視されていても止める',
    async ({ target, alias }) => {
      const { cwd, qaSha } = freezeWith({
        'tsconfig.json': JSON.stringify({ extends: `./${target}` }),
        [target]: '{}\n',
      });
      rmSync(join(cwd, target));
      if (dirname(target) !== dirname(alias)) {
        rmSync(join(cwd, dirname(target)), { recursive: true });
      }
      place(cwd, alias, '{}\n');
      for (const exclude of ['', '*.json\n']) {
        writeFileSync(join(cwd, '.git', 'info', 'exclude'), exclude);
        const failure = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
        expect(failure.code).toBe('protected_config_modified');
        expect(failure.protectedDiff).toContain(alias);
        expect(failure.message).toContain('以降に、保護対象と綴りだけが違う名前');
      }
    },
  );

  it('extends の先と綴りが似ているだけの名前では止めない', async () => {
    const { cwd, qaSha } = freezeWith({
      'tsconfig.json': '{"extends":"./configs/shared.json"}',
      'configs/shared.json': '{}\n',
    });
    for (const path of ['configs/SHARED.json.bak', 'apps/configs/SHARED.json', 'CONFIG/a.json']) {
      place(cwd, path, '{}\n');
    }
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
    commitAll(cwd, 'chore: add');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.each<{ readonly label: string; readonly change: (cwd: string) => void }>([
    { label: 'ディレクトリが無い', change: () => undefined },
    {
      label: '途中がファイルになっている',
      change: (cwd) => {
        place(cwd, 'configs', 'x');
      },
    },
    {
      label: '途中が行き先の無いリンクになっている',
      change: (cwd) => {
        symlinkSync('missing', join(cwd, 'configs'));
      },
    },
    {
      label: '途中が自分を指すリンクになっている',
      change: (cwd) => {
        symlinkSync('configs', join(cwd, 'configs'));
      },
    },
  ])('extends の先の$label案件は、凍結の時から変わっていなければ止めない', async ({ change }) => {
    const { cwd, qaSha } = freezeWith({
      '.gitignore': 'node_modules\n.keel\nconfigs\n',
      'tsconfig.json': '{"extends":"./configs/shared.json"}',
    });
    change(cwd);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it.skipIf(process.getuid?.() === 0)(
    'extends の先のディレクトリを一覧できなければ、綴りを確かめられないので止める',
    async () => {
      const repo = freezeWith({
        'tsconfig.json': '{"extends":"./configs/shared.json"}',
        'configs/shared.json': '{}\n',
      });

      const failure = (await runGuardsWithMode(repo, 'configs', 0o300))._unsafeUnwrapErr();
      expect(failure).toMatchObject({ exitCode: 3, code: 'git_failed' });
      expect(failure.message).toContain('ディレクトリを読めません');
    },
  );

  it('自分の変更を隠す名前を extends に書いても止める', async () => {
    const { cwd, qaSha } = freezeWith({ 'tsconfig.json': '{}\n' });
    place(cwd, 'tsconfig.json', '{"extends":":(exclude)tsconfig.json"}\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr().protectedDiff).toEqual([
      'tsconfig.json',
    ]);
  });

  it.each([
    ['循環', '{"extends":"./tsconfig.json"}'],
    ['案件の外', '{"extends":"../outside.json"}'],
    ['node_modules の中', '{"extends":"./node_modules/lib/tsconfig.json"}'],
    ['文字列ではない指定', '{"extends":[1,null],"references":[null,{"path":2},"x"]}'],
    ['オブジェクトではない中身', '[]'],
    ['読めない中身', '{'],
  ])('extends が %s でも、変更が無ければ止めない', async (_label, content) => {
    const { cwd, qaSha } = freezeWith({ 'tsconfig.json': content });
    place(cwd, 'node_modules/lib/tsconfig.json', REDIRECT);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });
});

describe('verifyQaShaGuards (e2e/ の中の .git という名前)', () => {
  const describeHidden = (paths: readonly string[]): string =>
    `保護対象の中に、.git という名前のものか、読めないディレクトリがあります。Git はその中身を答えないため、凍結時から変わっていないことを確かめられません。--qa-sha を外して実行しないでください。消さずに、止めて人に確かめてください: ${paths.join(', ')}`;

  const place = (cwd: string, path: string): void => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), 'export {};\n');
  };

  it.each([
    { path: 'e2e/.git/hidden.spec.ts', shown: 'e2e/.git', code: 'protected_e2e_modified' },
    { path: 'e2e/qa/a/.git/b/helper.ts', shown: 'e2e/qa/a/.git', code: 'protected_e2e_modified' },
    { path: 'patches/.git/a.patch', shown: 'patches/.git', code: 'protected_config_modified' },
    {
      path: 'e2e/node_modules/.git/helper.ts',
      shown: 'e2e/node_modules/.git',
      code: 'protected_e2e_modified',
    },
    {
      path: 'e2e/node_modules/pkg/.git/helper.ts',
      shown: 'e2e/node_modules/pkg/.git',
      code: 'protected_e2e_modified',
    },
  ])('git status に出ない $path を止め、外すと通す', async ({ path, shown, code }) => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, path);

    expect(git(cwd, ['status', '--porcelain', '--ignored'])).toBe('');
    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code,
      phase: 'PREFLIGHT',
      message: describeHidden([shown]),
      protectedDiff: [shown],
    });

    rmSync(join(cwd, shown), { recursive: true });
    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('大文字を含む .GIT と、無視された出力先の中の .git も止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.git', 'info', 'exclude'), 'e2e/test-results\n');
    place(cwd, 'e2e/qa/.GIT/helper.ts');
    place(cwd, 'e2e/test-results/.git/helper.ts');

    const { protectedDiff } = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
    expect(protectedDiff).toContain('e2e/qa/.GIT');
    expect(protectedDiff).toContain('e2e/test-results/.git');
  });

  it('ファイルとリンクの .git も止める', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, 'e2e/.git');
    symlinkSync(createTempDir('keel-qa-git-link-'), join(cwd, 'e2e', 'qa', '.git'));

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      message: describeHidden(['e2e/.git', 'e2e/qa/.git']),
      protectedDiff: ['e2e/.git', 'e2e/qa/.git'],
    });
  });

  it('リンクのディレクトリは、先までたどらずに、リンクだけを挙げる', async () => {
    const { cwd, qaSha } = createQaRepo();
    const target = createTempDir('keel-qa-git-link-');
    place(target, 'sub/.git/helper.ts');
    symlinkSync(target, join(cwd, 'e2e', 'qa', 'link'));

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: ['e2e/qa/link'],
    });
  });

  it.each([
    { shown: 'e2e/qa/.g\u200cit', code: 'protected_e2e_modified' },
    { shown: 'patches/.g\u200cit', code: 'protected_config_modified' },
  ])(
    '凍結したコミットに入っている、幅の無い文字を挟んだ .git（$shown）も、変更が無くても止める',
    async ({ shown, code }) => {
      const { cwd } = createQaRepo();
      git(cwd, ['config', 'core.protectHFS', 'false']);
      place(cwd, `${shown}/helper.ts`);
      const qaSha = commitAll(cwd, 'qa: freeze');

      expect(git(cwd, ['status', '--porcelain', '--ignored'])).toBe('');
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
        code,
        message: describeHidden([shown]),
        protectedDiff: [shown],
      });
    },
  );

  it('中身を読めないディレクトリも止める', async () => {
    const repo = createQaRepo();
    place(repo.cwd, 'e2e/locked/helper.ts');

    expect((await runGuardsWithMode(repo, 'e2e/locked', 0o000))._unsafeUnwrapErr()).toMatchObject({
      code: 'protected_e2e_modified',
      protectedDiff: [expect.stringMatching(/^e2e\/locked/)],
    });
  });

  it('変更と同時にあれば、原因ごとに分けて文面に出す', async () => {
    const { cwd, qaSha } = createQaRepo();
    place(cwd, 'e2e/.git/helper.ts');
    writeFileSync(join(cwd, 'e2e', 'qa', 'invoice.qa.spec.ts'), 'export [];\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      message: `--qa-sha ${qaSha} 以降に e2e/ が変更されています: e2e/qa/invoice.qa.spec.ts / ${describeHidden(['e2e/.git'])}`,
      protectedDiff: ['e2e/.git', 'e2e/qa/invoice.qa.spec.ts'],
    });
  });

  it('保護対象の外の .git（ルートの node_modules の中も）と、似た名前では止めない', async () => {
    const { cwd } = createQaRepo();
    place(cwd, 'e2e/.gitkeep');
    place(cwd, 'e2e/.github/a.ts');
    place(cwd, 'e2e/app.git/a.ts');
    const qaSha = commitAll(cwd, 'qa: freeze');
    place(cwd, 'vendor/lib/.git');
    place(cwd, 'apps/web/.git/a.ts');
    place(cwd, 'node_modules/.git/a.ts');
    place(cwd, 'node_modules/pkg/.git/a.ts');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });
});

describe('verifyQaShaGuards (.keel/qa-seed.json 成果物ガード)', () => {
  it('一覧の先頭に来る、無視される文字で始まる別名も、その名前のまま報告する', async () => {
    const path = '\ufeff.keel/qa-seed.json';
    const cwd = createTempDir('keel-qa-git-');
    git(cwd, ['init', '-q', '-b', 'main']);
    mkdirSync(dirname(join(cwd, path)));
    writeFileSync(join(cwd, path), '{}\n');
    const qaSha = commitAll(cwd, 'qa: freeze');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      code: 'forbidden_qa_artifact_tracked',
      protectedDiff: [path],
    });
  });

  it.each([['.KEEL/qa-seed.json'], ['.keel/QA-SEED.JSON'], ['.\u212aeel/qa-\u017feed.json']])(
    '別名の %s も、索引・コミット・凍結したコミットのどこに入っていても止める',
    async (path) => {
      const { cwd, qaSha } = createQaRepo();
      const blob = git(cwd, ['rev-parse', 'HEAD:package.json']);
      git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
      const expected = {
        exitCode: 6,
        code: 'forbidden_qa_artifact_tracked',
        protectedDiff: [path],
      };
      const staged = (await runGuards(cwd, qaSha))._unsafeUnwrapErr();
      expect(staged).toMatchObject(expected);
      expect(staged.message).toContain('コミットから除外してください');

      git(cwd, ['commit', '-q', '-m', 'chore: commit the seed']);
      const taintedSha = git(cwd, ['rev-parse', 'HEAD']);
      git(cwd, ['rm', '-q', '--cached', path]);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject(expected);

      git(cwd, ['commit', '-q', '-m', 'chore: remove the seed']);
      expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
      const tainted = (await runGuards(cwd, taintedSha))._unsafeUnwrapErr();
      expect(tainted).toMatchObject(expected);
      expect(tainted.message).toContain('取り直してください');
    },
  );

  it('未追跡または gitignore された .keel/qa-seed.json がワークツリーにあるだけなら通過する', async () => {
    const { cwd, qaSha } = createQaRepo();
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\n.keel/\n');
    commitAll(cwd, 'chore: ignore keel dir');
    mkdirSync(join(cwd, '.keel'), { recursive: true });
    writeFileSync(join(cwd, '.keel', 'qa-seed.json'), '{"ok":true}\n');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrap()).toEqual({ qaSha, protectedDiff: [] });
  });

  it('ステージされた .keel/qa-seed.json は forbidden_qa_artifact_tracked (exit 6) にする', async () => {
    const { cwd, qaSha } = createQaRepo();
    mkdirSync(join(cwd, '.keel'), { recursive: true });
    writeFileSync(join(cwd, '.keel', 'qa-seed.json'), '{"ok":true}\n');
    git(cwd, ['add', '-f', '.keel/qa-seed.json']);

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'forbidden_qa_artifact_tracked',
      protectedDiff: ['.keel/qa-seed.json'],
    });
  });

  it('QA_SHA 以降にコミットされた .keel/qa-seed.json は forbidden_qa_artifact_tracked (exit 6) にする', async () => {
    const { cwd, qaSha } = createQaRepo();
    mkdirSync(join(cwd, '.keel'), { recursive: true });
    writeFileSync(join(cwd, '.keel', 'qa-seed.json'), '{"ok":true}\n');
    commitAll(cwd, 'chore: accidentally commit qa-seed');

    expect((await runGuards(cwd, qaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'forbidden_qa_artifact_tracked',
      protectedDiff: ['.keel/qa-seed.json'],
    });
  });

  it('QA_SHA 自体に .keel/qa-seed.json がコミットされていても forbidden_qa_artifact_tracked (exit 6) にする', async () => {
    const { cwd } = createQaRepo();
    mkdirSync(join(cwd, '.keel'), { recursive: true });
    writeFileSync(join(cwd, '.keel', 'qa-seed.json'), '{"ok":true}\n');
    const taintedQaSha = commitAll(cwd, 'test: freeze with qa-seed');

    expect((await runGuards(cwd, taintedQaSha))._unsafeUnwrapErr()).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'forbidden_qa_artifact_tracked',
      protectedDiff: ['.keel/qa-seed.json'],
    });
  });

  it('F2: QA_SHA に含まれた .keel/qa-seed.json を後のコミットで削除した場合は --qa-sha を取り直すよう案内する', async () => {
    const { cwd } = createQaRepo();
    mkdirSync(join(cwd, '.keel'), { recursive: true });
    writeFileSync(join(cwd, '.keel', 'qa-seed.json'), '{"ok":true}\n');
    const taintedQaSha = commitAll(cwd, 'test: freeze with qa-seed');
    git(cwd, ['rm', '.keel/qa-seed.json']);
    commitAll(cwd, 'chore: remove qa-seed after qaSha');

    const failure = (await runGuards(cwd, taintedQaSha))._unsafeUnwrapErr();
    expect(failure).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'forbidden_qa_artifact_tracked',
      protectedDiff: ['.keel/qa-seed.json'],
    });
    expect(failure.message).toContain(taintedQaSha);
    expect(failure.message).toContain('取り直');
    expect(failure.message).not.toContain('コミットから除外してください');
  });
});

describe('diffProtectedPackageJson', () => {
  it('どちらも存在しなければ差分なし、片方だけなら package.json 全体を差分とする', () => {
    expect(diffProtectedPackageJson({ baseline: null, current: null })).toEqual([]);
    expect(diffProtectedPackageJson({ baseline: '{}', current: null })).toEqual(['package.json']);
    expect(diffProtectedPackageJson({ baseline: '{}', current: '{"dependencies":[]}' })).toEqual([
      'package.json',
    ]);
    expect(
      diffProtectedPackageJson({
        baseline: '{"devDependencies":{"eslint-plugin-playwright":"^2.0.0"}}',
        current: '{"devDependencies":{}}',
      }),
    ).toEqual(['package.json#devDependencies.eslint-plugin-playwright']);
  });
});

type FakeTest = {
  readonly title: string;
  readonly id?: string;
  readonly file?: string;
  readonly line?: number;
  readonly tags?: readonly string[];
  readonly expectedStatus?: string;
  readonly status?: string;
  readonly annotations?: readonly { readonly type: string }[];
  readonly results?: readonly unknown[];
};

const derivePlaywrightTitleTags = (title: string): readonly string[] =>
  (title.match(/@\S+/g) ?? []).map((tag) => tag.slice(1));

const buildNestedSuites = (
  describeTitles: readonly string[],
  specs: readonly unknown[],
): readonly unknown[] => {
  const leafTitle = describeTitles.at(-1);
  if (leafTitle === undefined) {
    return [];
  }
  return describeTitles
    .slice(0, -1)
    .reduceRight<readonly unknown[]>(
      (innerSuites, title) => [{ title, specs: [], suites: innerSuites }],
      [{ title: leafTitle, specs, suites: [] }],
    );
};

const newReportJson = (
  tests: readonly FakeTest[],
  rootDir = '/repo/e2e',
  describeTitles: readonly string[] = ['invoice'],
  fileSuiteTitle = 'qa/invoice.qa.spec.ts',
): string => {
  const specs = tests.map((test, index) => ({
    title: test.title,
    ...(test.id === undefined ? {} : { id: test.id }),
    file: test.file ?? 'qa/invoice.qa.spec.ts',
    line: test.line ?? 10 + index,
    tags: [
      ...describeTitles.flatMap(derivePlaywrightTitleTags),
      ...derivePlaywrightTitleTags(test.title),
      ...(test.tags ?? []),
    ],
    tests: [
      {
        expectedStatus: test.expectedStatus ?? 'passed',
        ...(test.status === undefined ? {} : { status: test.status }),
        annotations: test.annotations ?? [],
        results: test.results ?? [],
      },
    ],
  }));
  const nestedSuites = buildNestedSuites(describeTitles, specs);
  return JSON.stringify({
    config: { rootDir },
    suites: [
      {
        title: fileSuiteTitle,
        specs: describeTitles.length === 0 ? specs : [],
        suites: nestedSuites,
      },
    ],
    errors: [],
  });
};

const report = (
  tests: readonly FakeTest[],
  describeTitles: readonly string[] = ['invoice'],
  fileSuiteTitle = 'qa/invoice.qa.spec.ts',
): QaPlaywrightReport =>
  parsePlaywrightJsonReport(
    newReportJson(tests, '/repo/e2e', describeTitles, fileSuiteTitle),
    'TEST',
  )._unsafeUnwrap();

const passedResult = { status: 'passed', errors: [], attachments: [] };
const T1 = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] 請求書を作成できる';
const T2 = '[QA-invoice.create-B02][B2B:tax-floor] 税額を切り捨てる @pending:A3';

describe('verifyPostRunGuard (d)', () => {
  const cwd = DirectoryPathSchema.parse('/repo');
  const listed = report([{ title: T1 }, { title: T2 }]);

  it('executed === listed かつ skip 0 かつ全 passed なら通過する', () => {
    const ran = report([
      { title: T1, status: 'expected', results: [passedResult] },
      { title: T2, status: 'expected', results: [passedResult] },
    ]);
    expect(verifyPostRunGuard({ list: listed, test: ran, qaSha: null, cwd })).toEqual({
      summary: {
        listed: 2,
        executed: 2,
        skipped: 0,
        executedEqualsListed: true,
        allExpectedPassed: true,
        violations: [],
      },
      failure: null,
    });
  });

  it('executed !== listed を exit 6 で検出する', () => {
    const ran = report([{ title: T1, status: 'expected', results: [passedResult] }]);
    const result = verifyPostRunGuard({ list: listed, test: ran, qaSha: null, cwd });
    expect(result.summary.violations).toEqual(['executed_not_equal_listed']);
    expect(result.failure).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'post_run_guard_failed',
      phase: 'GUARD',
    });
  });

  it('skip アノテーションと skipped > 0 を検出する', () => {
    const ran = report([
      { title: T1, status: 'expected', results: [passedResult] },
      {
        title: T2,
        status: 'skipped',
        annotations: [{ type: 'skip' }],
        results: [{ status: 'skipped' }],
      },
    ]);
    expect(verifyPostRunGuard({ list: listed, test: ran, qaSha: null, cwd }).summary).toEqual({
      listed: 2,
      executed: 1,
      skipped: 1,
      executedEqualsListed: false,
      allExpectedPassed: true,
      violations: ['executed_not_equal_listed', 'skipped_tests', 'forbidden_annotations'],
    });
  });

  it('test.fail による expectedStatus: failed を検出する', () => {
    const ran = report([
      { title: T1, status: 'expected', results: [passedResult] },
      {
        title: T2,
        expectedStatus: 'failed',
        status: 'expected',
        annotations: [{ type: 'fail' }],
        results: [{ status: 'failed', errors: [{ message: 'x' }] }],
      },
    ]);
    const result = verifyPostRunGuard({ list: listed, test: ran, qaSha: null, cwd });
    expect(result.summary.violations).toEqual([
      'expected_status_not_passed',
      'forbidden_annotations',
    ]);
    expect(result.summary.allExpectedPassed).toBe(false);
    expect(result.failure?.exitCode).toBe(6);
  });

  it('結果に付いた fixme アノテーションを検出する', () => {
    const ran = report([
      { title: T1, status: 'expected', results: [passedResult] },
      {
        title: T2,
        status: 'expected',
        results: [{ ...passedResult, annotations: [{ type: 'fixme' }] }],
      },
    ]);
    expect(
      verifyPostRunGuard({ list: listed, test: ran, qaSha: null, cwd }).summary.violations,
    ).toEqual(['forbidden_annotations']);
  });

  it('--qa-sha 指定時に 0 件 listed は違反、未指定なら許容する', () => {
    const empty = report([]);
    expect(
      verifyPostRunGuard({ list: empty, test: empty, qaSha: QaShaSchema.parse(FULL_SHA), cwd })
        .summary.violations,
    ).toEqual(['no_tests_listed']);
    expect(verifyPostRunGuard({ list: empty, test: empty, qaSha: null, cwd }).failure).toBeNull();
  });

  it.each([
    ['malformed_title', 'タイトル規約違反のテスト'],
    ['unknown_b2b_oracle', '[QA-invoice.create-R03][B2B:made-up] 閲覧者は作成不可'],
    ['invalid_oracle', '[QA-invoice.create-R03][TODO] 閲覧者は作成不可'],
    ['invalid_pending', '[QA-invoice.create-R03][A4] 閲覧者は作成不可 @pending:a4'],
    ['invalid_pending (全角 ＠)', '[QA-invoice.create-R03][A4] 閲覧者は作成不可 ＠pending:A4'],
    ['invalid_pending (@ なし)', '[QA-invoice.create-R03][A4] 閲覧者は作成不可 pending:A4'],
    ['invalid_pending (列挙)', '[QA-invoice.create-R03][A4] 閲覧者は作成不可 @pending:A4,A5'],
  ])(
    'LIST に %s があると --qa-sha 未指定でも title_contract_violated で exit 6 にする',
    (_reason, badTitle) => {
      const badList = report([{ title: T1 }, { title: badTitle }]);
      const badRan = report([
        { title: T1, status: 'expected', results: [passedResult] },
        { title: badTitle, status: 'expected', results: [passedResult] },
      ]);
      const result = verifyPostRunGuard({ list: badList, test: badRan, qaSha: null, cwd });
      expect(result.summary.violations).toEqual(['title_contract_violated']);
      expect(result.failure).toMatchObject({
        exitCode: 6,
        category: 'guard_violation',
        code: 'post_run_guard_failed',
        phase: 'GUARD',
      });
      expect(result.failure?.message).toContain('titleWarnings=1');
    },
  );

  it('LIST のタグに不正な pending があると title_contract_violated で exit 6 にする', () => {
    const taggedTitle = '[QA-invoice.create-R03][A4] 閲覧者は作成不可';
    const badList = report([{ title: T1 }, { title: taggedTitle, tags: ['@pending:A4x'] }]);
    const badRan = report([
      { title: T1, status: 'expected', results: [passedResult] },
      { title: taggedTitle, tags: ['@pending:A4x'], status: 'expected', results: [passedResult] },
    ]);
    const result = verifyPostRunGuard({ list: badList, test: badRan, qaSha: null, cwd });
    expect(result.summary.violations).toEqual(['title_contract_violated']);
    expect(result.failure).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'post_run_guard_failed',
      phase: 'GUARD',
    });
    expect(result.failure?.message).toContain('titleWarnings=1');
  });

  it('LIST に同じ testId を使う別 spec が 2 件以上あると title_contract_violated になり件数を含める', () => {
    const dupA = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] ケース A';
    const dupB = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] ケース B';
    const dupList = report([
      { title: dupA, line: 10 },
      { title: dupB, line: 20 },
    ]);
    const dupRan = report([
      { title: dupA, line: 10, status: 'expected', results: [passedResult] },
      { title: dupB, line: 20, status: 'expected', results: [passedResult] },
    ]);
    const result = verifyPostRunGuard({
      list: dupList,
      test: dupRan,
      qaSha: QaShaSchema.parse(FULL_SHA),
      cwd,
    });
    expect(result.summary.violations).toEqual(['title_contract_violated']);
    expect(result.failure).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      code: 'post_run_guard_failed',
      phase: 'GUARD',
    });
    expect(result.failure?.message).toContain('titleWarnings=2');
  });

  it('ループ生成で file・line・title が同一でも spec.id が異なれば duplicate_test_id で違反にする', () => {
    const loopList = report([
      { id: 'spec-1', title: T1, line: 10 },
      { id: 'spec-2', title: T1, line: 10 },
    ]);
    const loopRan = report([
      { id: 'spec-1', title: T1, line: 10, status: 'expected', results: [passedResult] },
      { id: 'spec-2', title: T1, line: 10, status: 'expected', results: [passedResult] },
    ]);
    const result = verifyPostRunGuard({ list: loopList, test: loopRan, qaSha: null, cwd });
    expect(result.summary.violations).toEqual(['title_contract_violated']);
    expect(result.failure?.message).toContain('titleWarnings=2');
  });

  it('同一 spec（同じ spec.id、または id 無しで同じ file・line・title）の重複出現は duplicate_test_id にしない', () => {
    const sameIdList = report([
      { id: 'spec-1', title: T1, line: 10 },
      { id: 'spec-1', title: T1, line: 10 },
    ]);
    const sameIdRan = report([
      { id: 'spec-1', title: T1, line: 10, status: 'expected', results: [passedResult] },
      { id: 'spec-1', title: T1, line: 10, status: 'expected', results: [passedResult] },
    ]);
    expect(
      verifyPostRunGuard({ list: sameIdList, test: sameIdRan, qaSha: null, cwd }).summary
        .violations,
    ).toEqual([]);

    const noIdList = report([
      { title: T1, line: 10 },
      { title: T1, line: 10 },
    ]);
    const noIdRan = report([
      { title: T1, line: 10, status: 'expected', results: [passedResult] },
      { title: T1, line: 10, status: 'expected', results: [passedResult] },
    ]);
    expect(
      verifyPostRunGuard({ list: noIdList, test: noIdRan, qaSha: null, cwd }).summary.violations,
    ).toEqual([]);
  });
});

describe('parsePlaywrightJsonReport', () => {
  it('入れ子の suite を平坦化し、前置きのノイズを無視する', () => {
    const parsed = parsePlaywrightJsonReport(`noise\n${newReportJson([{ title: T1 }])}`, 'LIST');
    expect(parsed._unsafeUnwrap()).toMatchObject({
      rootDir: '/repo/e2e',
      errors: [],
      specs: [{ title: T1, file: 'qa/invoice.qa.spec.ts', line: 10 }],
    });
  });

  it('JSON でない出力は playwright_report_invalid', () => {
    expect(parsePlaywrightJsonReport('no json here', 'LIST')._unsafeUnwrapErr()).toMatchObject({
      exitCode: 3,
      code: 'playwright_report_invalid',
      phase: 'LIST',
    });
    expect(
      parsePlaywrightJsonReport('{"suites":[{"specs":[{"title":1}]}]}', 'TEST')._unsafeUnwrapErr(),
    ).toMatchObject({ code: 'playwright_report_invalid', phase: 'TEST' });
  });

  it('壊れた JSON のメッセージに、パスの断片になり得る出力の抜粋を含めない', () => {
    const failure = parsePlaywrightJsonReport(
      '{"suites":[] /home/tester/work/app/e2e/a.spec.ts',
      'TEST',
    )._unsafeUnwrapErr();

    expect(failure.message).toBe(
      'Playwright JSON レポートを解釈できません: JSON として解釈できない出力です',
    );
  });
});

describe('parseQaTestTitle', () => {
  it('ID・カテゴリ・SPEC オラクル・期待挙動を抽出する', () => {
    expect(parseQaTestTitle(T1)._unsafeUnwrap()).toEqual({
      testId: 'QA-invoice.create-H01',
      featureId: 'invoice.create',
      category: 'H',
      oracle: 'SPEC:"請求書を作成できる"',
      oracleKind: 'spec',
      expectation: '請求書を作成できる',
      pending: [],
      warnings: [],
    });
  });

  it('B2B 閉集合・A<n> オラクルと @pending を抽出する', () => {
    expect(parseQaTestTitle(T2, ['pending:A1'])._unsafeUnwrap()).toMatchObject({
      testId: 'QA-invoice.create-B02',
      oracleKind: 'b2b',
      pending: ['A1', 'A3'],
      warnings: [],
    });
    expect(parseQaTestTitle('[QA-a-b-T07][A12] 他テナント不可')._unsafeUnwrap()).toMatchObject({
      testId: 'QA-a-b-T07',
      featureId: 'a-b',
      oracleKind: 'assumption',
    });
  });

  it('B2B:idempotency を既定の b2b オラクルとして警告なしで解釈する', () => {
    expect(
      parseQaTestTitle(
        '[QA-clients.list-C07][B2B:idempotency] 同じキーの再送では取引先が 1 件だけ作成される',
      )._unsafeUnwrap(),
    ).toEqual({
      testId: 'QA-clients.list-C07',
      featureId: 'clients.list',
      category: 'C',
      oracle: 'B2B:idempotency',
      oracleKind: 'b2b',
      expectation: '同じキーの再送では取引先が 1 件だけ作成される',
      pending: [],
      warnings: [],
    });
  });

  it('未知の B2B ID と不正なオラクルを警告として返す', () => {
    expect(parseQaTestTitle('[QA-x-V01][B2B:made-up] 検証')._unsafeUnwrap()).toMatchObject({
      oracleKind: 'unknown',
      warnings: ['unknown_b2b_oracle'],
    });
    expect(parseQaTestTitle('[QA-x-V01][TODO] 検証')._unsafeUnwrap().warnings).toEqual([
      'invalid_oracle',
    ]);
  });

  it('接頭辞つき Assumption ID を oracle・タイトル @pending・タグで受け入れる', () => {
    expect(
      parseQaTestTitle('[QA-a-b-T07][P2A1-A1] 接頭辞つき仮決定 @pending:P2A1-A1', [
        '@pending:W3-A12',
        'pending:A4',
      ])._unsafeUnwrap(),
    ).toMatchObject({
      testId: 'QA-a-b-T07',
      oracle: 'P2A1-A1',
      oracleKind: 'assumption',
      pending: ['A4', 'P2A1-A1', 'W3-A12'],
      warnings: [],
    });
    expect(
      parseQaTestTitle('[QA-a-b-T08][W3-A12] 接頭辞つき（@pending:W3-A12）')._unsafeUnwrap(),
    ).toMatchObject({
      oracle: 'W3-A12',
      oracleKind: 'assumption',
      pending: ['W3-A12'],
      warnings: [],
    });
  });

  it.each([
    ['（@pending:P2A1-A1）', '[QA-a-b-T07][P2A1-A1] 検証（@pending:P2A1-A1）', 'P2A1-A1'],
    ['(@pending:W3-A12)', '[QA-a-b-T07][W3-A12] 検証 (@pending:W3-A12)', 'W3-A12'],
    ['@pending:P2A1-A1 の検証', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1 の検証', 'P2A1-A1'],
  ])('接頭辞つき %s も Playwright 由来タグ込みで警告なしで通る', (_label, title, expectedId) => {
    expect(parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap()).toMatchObject(
      {
        pending: [expectedId],
        warnings: [],
      },
    );
    const list = report([{ title }]);
    const ran = report([{ title, status: 'expected', results: [passedResult] }]);
    expect(
      verifyPostRunGuard({
        list,
        test: ran,
        qaSha: null,
        cwd: DirectoryPathSchema.parse('/repo'),
      }).summary.violations,
    ).toEqual([]);
  });

  it.each([
    ['＠pending:P2A1-A1', '[QA-a-b-T07][P2A1-A1] 検証 ＠pending:P2A1-A1'],
    ['pending:P2A1-A1', '[QA-a-b-T07][P2A1-A1] 検証 pending:P2A1-A1'],
    ['@ｐending:P2A1-A1', '[QA-a-b-T07][P2A1-A1] 検証 @ｐending:P2A1-A1'],
    ['@ + U+200B', '[QA-a-b-T07][P2A1-A1] 検証 @\u200Bpending:P2A1-A1'],
    ['pending 途中 U+200B', '[QA-a-b-T07][P2A1-A1] 検証 @pen\u200Bding:P2A1-A1'],
    ['@ + U+00AD', '[QA-a-b-T07][P2A1-A1] 検証 @\u00ADpending:P2A1-A1'],
    ['pending 途中 U+00AD', '[QA-a-b-T07][P2A1-A1] 検証 @pen\u00ADding:P2A1-A1'],
    ['pending 途中 U+200E', '[QA-a-b-T07][P2A1-A1] 検証 @pen\u200Eding:P2A1-A1'],
    ['pending 途中 U+200F', '[QA-a-b-T07][P2A1-A1] 検証 @pen\u200Fding:P2A1-A1'],
    ['@ pending:P2A1-A1', '[QA-a-b-T07][P2A1-A1] 検証 @ pending:P2A1-A1'],
  ])(
    '接頭辞つきの書き損じ %s を invalid_pending として警告し pending に入れない',
    (_label, title) => {
      expect(
        parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap(),
      ).toMatchObject({
        pending: [],
        warnings: ['invalid_pending'],
      });
    },
  );

  it.each([
    ['@pending:P2A1-A1,P2A1-A2', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1,P2A1-A2'],
    ['@pending:P2A1-A1、W3-A12', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1、W3-A12'],
    ['@pending:A4,P2A1-A1', '[QA-a-b-T07][A4] 検証 @pending:A4,P2A1-A1'],
    ['@pending:P2A1-A1２', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1２'],
    ['@pending:P2A1-A1 + U+200B + 2', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1\u200B2'],
    ['@pending:P2A1-A1 + U+00AD + 2', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1\u00AD2'],
  ])('接頭辞つきの列挙や末尾異常 %s を invalid_pending として警告する', (_label, title) => {
    expect(
      parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap().warnings,
    ).toEqual(['invalid_pending']);
  });

  it.each([
    ['一覧 ＠pending:P2A1-A1', ['一覧 ＠pending:P2A1-A1']],
    ['一覧 pending:P2A1-A1', ['一覧 pending:P2A1-A1']],
    ['一覧 @ pending:P2A1-A1', ['一覧 @ pending:P2A1-A1']],
    ['一覧 @pending:P2A1-A1, W3-A12', ['一覧 @pending:P2A1-A1, W3-A12']],
    ['一覧 @pending:P2A1-A1２', ['一覧 @pending:P2A1-A1２']],
  ])(
    'test.describe の接頭辞つき書き損じ %s を verifyPostRunGuard で invalid_pending にする',
    (_label, describeTitles) => {
      const title = '[QA-a-b-T07][P2A1-A1] 検証';
      const cwd = DirectoryPathSchema.parse('/repo');
      const list = report([{ title }], describeTitles);
      const ran = report([{ title, status: 'expected', results: [passedResult] }], describeTitles);
      const guard = verifyPostRunGuard({ list, test: ran, qaSha: null, cwd });
      expect(guard.summary.violations).toEqual(['title_contract_violated']);
      expect(guard.failure?.exitCode).toBe(6);
      const meta = extractQaSuiteMetadata({ list, test: ran, cwd, localPaths: LOCAL_PATHS });
      expect(meta.titleWarnings).toEqual([
        expect.objectContaining({ title, reason: 'invalid_pending' }),
      ]);
    },
  );

  it('test.describe の有効な接頭辞つき @pending 印は承認待ちとして数える', () => {
    const title = '[QA-a-b-T07][P2A1-A1] 検証';
    const cwd = DirectoryPathSchema.parse('/repo');
    const list = report([{ title }], ['一覧（@pending:P2A1-A1）']);
    const ran = report(
      [{ title, status: 'expected', results: [passedResult] }],
      ['一覧（@pending:P2A1-A1）'],
    );
    expect(verifyPostRunGuard({ list, test: ran, qaSha: null, cwd }).summary.violations).toEqual(
      [],
    );
    const meta = extractQaSuiteMetadata({ list, test: ran, cwd, localPaths: LOCAL_PATHS });
    expect(meta.pending).toEqual(['P2A1-A1']);
    expect(meta.titleWarnings).toEqual([]);
  });

  it.each(['p2-A1', 'P2-', 'P2-A', '-A1', 'P2--A1', 'P2-A1-A2'])(
    '不正な接頭辞つき Assumption ID %s を oracle・@pending・タグ・スキーマすべてで拒否する',
    (badId) => {
      expect(QaAssumptionIdSchema.safeParse(badId).success).toBe(false);
      expect(parseQaTestTitle(`[QA-x-V01][${badId}] 検証`)._unsafeUnwrap()).toMatchObject({
        oracleKind: 'unknown',
        warnings: ['invalid_oracle'],
      });
      expect(
        parseQaTestTitle(`[QA-x-V01][A4] 検証 @pending:${badId}`)._unsafeUnwrap(),
      ).toMatchObject({
        pending: [],
        warnings: ['invalid_pending'],
      });
      expect(
        parseQaTestTitle('[QA-x-V01][A4] 検証', [`@pending:${badId}`])._unsafeUnwrap(),
      ).toMatchObject({
        pending: [],
        warnings: ['invalid_pending'],
      });
    },
  );

  it.each([
    ['@pending:a4', '[QA-x-V01][A4] 検証 @pending:a4'],
    ['@pending: A4', '[QA-x-V01][A4] 検証 @pending: A4'],
    ['@pending:A4x', '[QA-x-V01][A4] 検証 @pending:A4x'],
    ['@pending:P2-A1-A2', '[QA-x-V01][A4] 検証 @pending:P2-A1-A2'],
    ['@pending', '[QA-x-V01][A4] 検証 @pending'],
    ['@Pending:A4', '[QA-x-V01][A4] 検証 @Pending:A4'],
    ['＠pending:A4', '[QA-x-V01][A4] 検証 ＠pending:A4'],
    ['pending:A4', '[QA-x-V01][A4] 検証 pending:A4'],
    ['pending: A4', '[QA-x-V01][A4] 検証 pending: A4'],
    ['@ｐending:A4', '[QA-x-V01][A4] 検証 @ｐending:A4'],
    ['@ pending:A4', '[QA-x-V01][A4] 検証 @ pending:A4'],
    ['@ + U+200B', '[QA-x-V01][A4] 検証 @\u200Bpending:A4'],
    ['@ + U+200C', '[QA-x-V01][A4] 検証 @\u200Cpending:A4'],
    ['@ + U+200D', '[QA-x-V01][A4] 検証 @\u200Dpending:A4'],
    ['@ + U+2060', '[QA-x-V01][A4] 検証 @\u2060pending:A4'],
    ['@ + U+FEFF', '[QA-x-V01][A4] 検証 @\uFEFFpending:A4'],
    ['pending 途中 U+200B', '[QA-x-V01][A4] 検証 @pen\u200Bding:A4'],
    ['pending 途中 U+200C', '[QA-x-V01][A4] 検証 @pen\u200Cding:A4'],
    ['pending 途中 U+200D', '[QA-x-V01][A4] 検証 @pen\u200Dding:A4'],
    ['pending 途中 U+2060', '[QA-x-V01][A4] 検証 @pen\u2060ding:A4'],
    ['pending 途中 U+FEFF', '[QA-x-V01][A4] 検証 @pen\uFEFFding:A4'],
    ['@ + U+00AD', '[QA-x-V01][A4] 検証 @\u00ADpending:A4'],
    ['pending 途中 U+00AD', '[QA-x-V01][A4] 検証 @pen\u00ADding:A4'],
    ['@ + U+200E', '[QA-x-V01][A4] 検証 @\u200Epending:A4'],
    ['pending 途中 U+200E', '[QA-x-V01][A4] 検証 @pen\u200Eding:A4'],
    ['@ + U+200F', '[QA-x-V01][A4] 検証 @\u200Fpending:A4'],
    ['pending 途中 U+200F', '[QA-x-V01][A4] 検証 @pen\u200Fding:A4'],
  ])(
    'タイトル内の不正な %s を invalid_pending として警告し pending に入れない',
    (_label, title) => {
      expect(
        parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap(),
      ).toMatchObject({
        pending: [],
        warnings: ['invalid_pending'],
      });
    },
  );

  it.each([
    ['@pending:A4,A5', '[QA-x-V01][A4] 検証 @pending:A4,A5'],
    ['@pending:A4、A5', '[QA-x-V01][A4] 検証 @pending:A4、A5'],
    ['@pending:A4, A5', '[QA-x-V01][A4] 検証 @pending:A4, A5'],
    ['@pending:A4/A5', '[QA-x-V01][A4] 検証 @pending:A4/A5'],
    ['@pending:A4・A5', '[QA-x-V01][A4] 検証 @pending:A4・A5'],
    ['@pending:A4+A5', '[QA-x-V01][A4] 検証 @pending:A4+A5'],
    ['@pending:A4&A5', '[QA-x-V01][A4] 検証 @pending:A4&A5'],
    ['@pending:A4ｘ', '[QA-x-V01][A4] 検証 @pending:A4ｘ'],
    ['@pending:A4 + U+200B + x', '[QA-x-V01][A4] 検証 @pending:A4\u200Bx'],
    ['@pending:A4５', '[QA-x-V01][A4] 検証 @pending:A4５'],
    ['@pending:A4 + U+200B + 5', '[QA-x-V01][A4] 検証 @pending:A4\u200B5'],
    ['@pending:A4 + U+00AD + 5', '[QA-x-V01][A4] 検証 @pending:A4\u00AD5'],
  ])('タイトル内の列挙や末尾異常 %s を invalid_pending として警告する', (_label, title) => {
    expect(
      parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap().warnings,
    ).toEqual(['invalid_pending']);
  });

  it.each([
    ['@pending:A4〜A6', '[QA-x-V01][A4] 検証 @pending:A4〜A6'],
    ['@pending:A4～A6', '[QA-x-V01][A4] 検証 @pending:A4～A6'],
    ['@pending:A4~A6', '[QA-x-V01][A4] 検証 @pending:A4~A6'],
    ['@pending:A4;A5', '[QA-x-V01][A4] 検証 @pending:A4;A5'],
    ['@pending:A4→A5', '[QA-x-V01][A4] 検証 @pending:A4→A5'],
    ['@pending:A4|A5', '[QA-x-V01][A4] 検証 @pending:A4|A5'],
    ['@pending:A4..A6', '[QA-x-V01][A4] 検証 @pending:A4..A6'],
    ['@pending:A4のため', '[QA-x-V01][A4] 検証 @pending:A4のため'],
    ['（@pending:A4）のため', '[QA-x-V01][A4] 検証（@pending:A4）のため'],
    ['（（@pending:A4））', '[QA-x-V01][A4] 検証（（@pending:A4））'],
    ['@pending:A4@pending:A5', '[QA-x-V01][A4] 検証 @pending:A4@pending:A5'],
    ['（@pending:A4、@pending:A5）', '[QA-x-V01][A4] 検証（@pending:A4、@pending:A5）'],
    ['@pending:W3-A1〜W3-A3', '[QA-x-V01][W3-A1] 検証 @pending:W3-A1〜W3-A3'],
    ['@pending:A4」', '[QA-x-V01][A4] 検証「@pending:A4」'],
    ['@pending:A4。日本語', '[QA-x-V01][A4] 検証 @pending:A4。日本語'],
    ['@pending:A4、その他', '[QA-x-V01][A4] 検証 @pending:A4、その他'],
    ['@pending:P2A1-A1。日本語', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1。日本語'],
    ['@pending:P2A1-A1、その他', '[QA-a-b-T07][P2A1-A1] 検証 @pending:P2A1-A1、その他'],
  ])(
    '塊として不正な区切り・末尾の %s を invalid_pending として警告し pending に入れない',
    (_label, title) => {
      expect(
        parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap(),
      ).toMatchObject({
        pending: [],
        warnings: ['invalid_pending'],
      });
    },
  );

  it.each([
    'pending:A4〜A6',
    'pending:A4;A5',
    'pending:A4→A5',
    'pending:A4のため',
    '@pending:A4）のため',
    '@pending:A4))',
  ])('タグの塊として不正な %s を invalid_pending として警告し pending に入れない', (tag) => {
    expect(parseQaTestTitle('[QA-x-V01][A4] 検証', [tag])._unsafeUnwrap()).toMatchObject({
      pending: [],
      warnings: ['invalid_pending'],
    });
  });

  it('スキル（keel-qa）の @pending 記入例が Playwright 由来タグ込みで警告なしで通る', () => {
    const title =
      '[QA-clients.list-R03][A2] 請求書が紐づく取引先の論理削除可否が仮決定どおりに制御される @pending:A2';
    expect(parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap()).toMatchObject(
      {
        pending: ['A2'],
        warnings: [],
      },
    );
  });

  it.each([
    ['SPEC 引用内の pending:A4', '[QA-clients.list-H03][SPEC:"ステータス pending:A4 の扱い"] 本文'],
    ['SPEC 引用内の pending:', '[QA-clients.list-H04][SPEC:"pending: は保留を意味する"] 本文'],
    ['SPEC 引用内の小文字 @pending:a4', '[QA-clients.list-H07][SPEC:"@pending:a4"] 本文'],
    ['SPEC 引用内の ID なし @pending:', '[QA-clients.list-H31][SPEC:"@pending: の説明"] 本文'],
    ['SPEC 引用内の ID でない @pending:A4x', '[QA-clients.list-H32][SPEC:"@pending:A4x"] 本文'],
    ['SPEC 引用内のコロンなし @pending', '[QA-clients.list-H20][SPEC:"@pending の説明"] 本文'],
    ['SPEC 引用内の大文字始まり @Pending:A4', '[QA-clients.list-H21][SPEC:"@Pending:A4"] 本文'],
  ])(
    '%s は承認待ちとして数えず invalid_pending にもしない（Playwright 由来タグ込み）',
    (_label, title) => {
      const derivedTags = derivePlaywrightTitleTags(title);
      expect(parseQaTestTitle(title, derivedTags)._unsafeUnwrap()).toMatchObject({
        pending: [],
        warnings: [],
      });
      expect(extractPendingAssumptions(title, derivedTags)).toEqual([]);
      const list = report([{ title }]);
      const ran = report([{ title, status: 'expected', results: [passedResult] }]);
      expect(
        verifyPostRunGuard({
          list,
          test: ran,
          qaSha: null,
          cwd: DirectoryPathSchema.parse('/repo'),
        }).summary.violations,
      ).toEqual([]);
      const meta = extractQaSuiteMetadata({
        list,
        test: ran,
        cwd: DirectoryPathSchema.parse('/repo'),
        localPaths: LOCAL_PATHS,
      });
      expect(meta.pending).toEqual([]);
      expect(meta.titleWarnings).toEqual([]);
    },
  );

  it.each([
    [
      'SPEC 引用内の @pending:A4（末尾空白あり）',
      '[QA-clients.list-H01][SPEC:"x @pending:A4 "] 本文',
    ],
    [
      'SPEC 引用内の @pending:A4（末尾空白なし）',
      '[QA-clients.list-H02][SPEC:"x @pending:A4"] 本文',
    ],
    ['SPEC 引用内の全角 ＠pending:A4', '[QA-clients.list-H06][SPEC:"＠pending:A4 の記述"] 本文'],
    ['SPEC 引用内の @@pending:A4', '[QA-clients.list-H14][SPEC:"@@pending:A4"] 本文'],
    [
      'SPEC 引用末尾の @pending:A4',
      '[QA-clients.list-H16][SPEC:"請求書を作成できる @pending:A4"] 本文',
    ],
    [
      'SPEC 複数引用符内の @pending:A4',
      '[QA-clients.list-H17][SPEC:"請求書を作成できる" "@pending:A4"] 本文',
    ],
    [
      'SPEC 複数引用符の間の @pending:A4',
      '[QA-clients.list-H18][SPEC:"仕様A" @pending:A4 "仕様B"] 本文',
    ],
    ['SPEC 引用内の括弧付き（@pending:A4）', '[QA-clients.list-H19][SPEC:"x（@pending:A4）"] 本文'],
    [
      'SPEC 引用内で括弧と句点が続く（@pending:A4）。',
      '[QA-clients.list-H23][SPEC:"請求書を作成できる（@pending:A4）。"] 本文',
    ],
    [
      'SPEC 引用内で句点が続く @pending:A4。',
      '[QA-clients.list-H24][SPEC:"請求書を作成できる @pending:A4。"] 本文',
    ],
    [
      'SPEC 引用内でかぎ括弧の「@pending:A4」',
      '[QA-clients.list-H25][SPEC:"「@pending:A4」"] 本文',
    ],
    [
      'SPEC 引用内で読点で列挙した @pending:A4、A5',
      '[QA-clients.list-H26][SPEC:"x @pending:A4、A5"] 本文',
    ],
    [
      'SPEC 引用内で範囲の @pending:A4〜A6',
      '[QA-clients.list-H05][SPEC:"@pending:A4〜A6 の仕様記述"] 本文',
    ],
    [
      'SPEC 引用内で接頭辞つき @pending:W3-A12。',
      '[QA-clients.list-H27][SPEC:"x @pending:W3-A12。"] 本文',
    ],
    [
      'SPEC 引用内で日本語が続く @pending:A4のため',
      '[QA-clients.list-H28][SPEC:"x @pending:A4のため"] 本文',
    ],
    [
      'SPEC 引用内でゼロ幅文字を挟んだ @pend\u200bing:A4。',
      '[QA-clients.list-H29][SPEC:"x @pend\u200bing:A4。"] 本文',
    ],
    [
      'SPEC 引用内でゼロ幅文字で英字とつながる @pending:A4\u200bx',
      '[QA-clients.list-H30][SPEC:"x @pending:A4\u200bx"] 本文',
    ],
  ])(
    '%s は印が本文の外にあるため承認待ちに数えず invalid_pending とする（Playwright 由来タグ込み）',
    (_label, title) => {
      const derivedTags = derivePlaywrightTitleTags(title);
      expect(parseQaTestTitle(title, derivedTags)._unsafeUnwrap()).toMatchObject({
        pending: [],
        warnings: ['invalid_pending'],
      });
      expect(extractPendingAssumptions(title, derivedTags)).toEqual([]);
    },
  );

  it('SPEC 引用内の正規 @pending:A4 と本文の @pending:A5 の併用は本文側だけ数え invalid_pending を出す', () => {
    const title = '[QA-clients.list-H08][SPEC:"x @pending:A4"] 本文 @pending:A5';
    const derivedTags = derivePlaywrightTitleTags(title);
    expect(parseQaTestTitle(title, derivedTags)._unsafeUnwrap()).toMatchObject({
      pending: ['A5'],
      warnings: ['invalid_pending'],
    });
    expect(extractPendingAssumptions(title, derivedTags)).toEqual(['A5']);
  });

  it('SPEC 引用内の非印 pending: は無視し、本文の @pending:A5 だけを承認待ちとして数える', () => {
    const title = '[QA-clients.list-H22][SPEC:"pending: は保留"] 本文 @pending:A5';
    const derivedTags = derivePlaywrightTitleTags(title);
    expect(parseQaTestTitle(title, derivedTags)._unsafeUnwrap()).toMatchObject({
      pending: ['A5'],
      warnings: [],
    });
    expect(extractPendingAssumptions(title, derivedTags)).toEqual(['A5']);
  });

  it.each([
    [
      'B2B oracle 内の @pending:A4',
      '[QA-clients.list-H09][B2B:tax-floor @pending:A4] 本文',
      ['unknown_b2b_oracle', 'invalid_pending'],
    ],
    [
      'B2B:@pending:A4',
      '[QA-clients.list-H10][B2B:@pending:A4] 本文',
      ['unknown_b2b_oracle', 'invalid_pending'],
    ],
    [
      'B2B:pending:A4',
      '[QA-clients.list-H15][B2B:pending:A4] 本文',
      ['unknown_b2b_oracle', 'invalid_pending'],
    ],
    [
      'oracle 単独の @pending:A4',
      '[QA-clients.list-H11][@pending:A4] 本文',
      ['invalid_oracle', 'invalid_pending'],
    ],
    [
      'SPEC 引用の外に置いた @pending:A4',
      '[QA-clients.list-H12][SPEC:"仕様" @pending:A4] 本文',
      ['invalid_oracle', 'invalid_pending'],
    ],
    [
      'Assumption oracle に並べた @pending:A4',
      '[QA-clients.list-H13][A4 @pending:A4] 本文',
      ['invalid_oracle', 'invalid_pending'],
    ],
  ])(
    '本文の外の %s は承認待ちとして数えず invalid_pending として警告する',
    (_label, title, expectedWarnings) => {
      const derivedTags = derivePlaywrightTitleTags(title);
      expect(parseQaTestTitle(title, derivedTags)._unsafeUnwrap()).toMatchObject({
        pending: [],
        warnings: expectedWarnings,
      });
      expect(extractPendingAssumptions(title, derivedTags)).toEqual([]);
    },
  );

  it('SPEC 引用由来のタグだけを差し引き、明示タグと describe 由来の @pending はそのまま扱う', () => {
    const cwd = DirectoryPathSchema.parse('/repo');

    const titleWithSpace = '[QA-clients.list-H07][SPEC:"x @pending:a4 "] 本文';
    expect(
      parseQaTestTitle(titleWithSpace, ['pending:a4', 'pending:a4'])._unsafeUnwrap(),
    ).toMatchObject({
      pending: [],
      warnings: ['invalid_pending'],
    });

    const titleNoSpace = '[QA-clients.list-H07][SPEC:"x @pending:a4"] 本文';
    expect(
      parseQaTestTitle(titleNoSpace, ['pending:a4"]', 'pending:A5'])._unsafeUnwrap(),
    ).toMatchObject({
      pending: ['A5'],
      warnings: [],
    });

    expect(
      parseQaTestTitle(titleNoSpace, ['pending:a4"]', 'pending:a5'])._unsafeUnwrap(),
    ).toMatchObject({
      pending: [],
      warnings: ['invalid_pending'],
    });

    const withDescribePendingList = report([{ title: titleNoSpace }], ['親（@pending:A6）']);
    const withDescribePendingRan = report(
      [{ title: titleNoSpace, status: 'expected', results: [passedResult] }],
      ['親（@pending:A6）'],
    );
    expect(
      verifyPostRunGuard({
        list: withDescribePendingList,
        test: withDescribePendingRan,
        qaSha: null,
        cwd,
      }).summary.violations,
    ).toEqual([]);
    expect(
      extractQaSuiteMetadata({
        list: withDescribePendingList,
        test: withDescribePendingRan,
        cwd,
        localPaths: LOCAL_PATHS,
      }).pending,
    ).toEqual(['A6']);

    const withDescribeExplicitTagList = report(
      [{ title: titleNoSpace, tags: ['pending:A7'] }],
      ['親'],
    );
    const withDescribeExplicitTagRan = report(
      [{ title: titleNoSpace, tags: ['pending:A7'], status: 'expected', results: [passedResult] }],
      ['親'],
    );
    expect(
      verifyPostRunGuard({
        list: withDescribeExplicitTagList,
        test: withDescribeExplicitTagRan,
        qaSha: null,
        cwd,
      }).summary.violations,
    ).toEqual([]);
    expect(
      extractQaSuiteMetadata({
        list: withDescribeExplicitTagList,
        test: withDescribeExplicitTagRan,
        cwd,
        localPaths: LOCAL_PATHS,
      }).pending,
    ).toEqual(['A7']);
  });

  it('タイトルが規約の形に合わないときは fail-closed のまま全体を検査する', () => {
    expect(extractPendingAssumptions('SPEC:"x @pending:A4 " 規約外タイトル', [])).toEqual(['A4']);
  });

  it.each([
    ['@pending:A4 A5', '[QA-x-V01][A4] 検証 @pending:A4 A5'],
    ['@pending:A4 W3-A12', '[QA-x-V01][A4] 検証 @pending:A4 W3-A12'],
    ['@pending:A4 , A5', '[QA-x-V01][A4] 検証 @pending:A4 , A5'],
    ['@pending:A4 ,A5', '[QA-x-V01][A4] 検証 @pending:A4 ,A5'],
    ['@pending:A4 / A5', '[QA-x-V01][A4] 検証 @pending:A4 / A5'],
    ['@pending:A4 〜 A6', '[QA-x-V01][A4] 検証 @pending:A4 〜 A6'],
    ['@pending:A4 → A5', '[QA-x-V01][A4] 検証 @pending:A4 → A5'],
    ['@pending:A4 ; A5', '[QA-x-V01][A4] 検証 @pending:A4 ; A5'],
    ['@pending:A4 & A5', '[QA-x-V01][A4] 検証 @pending:A4 & A5'],
    ['@pending:A4 .. A6', '[QA-x-V01][A4] 検証 @pending:A4 .. A6'],
    ['（@pending:A4） A5', '[QA-x-V01][A4] 検証（@pending:A4） A5'],
    ['（@pending:A4） / A5', '[QA-x-V01][A4] 検証（@pending:A4） / A5'],
    ['@pending:A4 (A5)', '[QA-x-V01][A4] 検証 @pending:A4 (A5)'],
    ['@pending:A4 @pending:A5 A6', '[QA-x-V01][A4] 検証 @pending:A4 @pending:A5 A6'],
    ['@pending:A4 A4 サイズの用紙', '[QA-x-V01][A4] 検証 @pending:A4 A4 サイズの用紙'],
    ['@pending:A4 , a5', '[QA-x-V01][A4] 検証 @pending:A4 , a5'],
    ['@pending:A4 / a5', '[QA-x-V01][A4] 検証 @pending:A4 / a5'],
    ['@pending:A4 ・ w3-a12', '[QA-x-V01][A4] 検証 @pending:A4 ・ w3-a12'],
    ['@pending:A4 a5', '[QA-x-V01][A4] 検証 @pending:A4 a5'],
    ['@pending:A4 ー A6', '[QA-x-V01][A4] 検証 @pending:A4 ー A6'],
    ['@pending:A4 ｰ A6', '[QA-x-V01][A4] 検証 @pending:A4 ｰ A6'],
    ['@pending:A4 1 A5', '[QA-x-V01][A4] 検証 @pending:A4 1 A5'],
    ['@pending:A4 と A5', '[QA-x-V01][A4] 検証 @pending:A4 と A5'],
    ['@pending:A4 および A5', '[QA-x-V01][A4] 検証 @pending:A4 および A5'],
    ['@pending:A4 and A5', '[QA-x-V01][A4] 検証 @pending:A4 and A5'],
    ['@pending:A4 , 2 A5', '[QA-x-V01][A4] 検証 @pending:A4 , 2 A5'],
    ['@pending:A4 , / A5', '[QA-x-V01][A4] 検証 @pending:A4 , / A5'],
    ['@pending:A4 1/A5', '[QA-x-V01][A4] 検証 @pending:A4 1/A5'],
    ['@pending:A4 とA5', '[QA-x-V01][A4] 検証 @pending:A4 とA5'],
    ['@pending:A4 と a5', '[QA-x-V01][A4] 検証 @pending:A4 と a5'],
    ['@pending:A4 と W3-A12', '[QA-x-V01][A4] 検証 @pending:A4 と W3-A12'],
    [
      '@pending:A4 の検証で A5、も確かめる',
      '[QA-x-V01][A4] 検証 @pending:A4 の検証で A5、も確かめる',
    ],
    ['@pending:A4 の検証（A5）', '[QA-x-V01][A4] 検証 @pending:A4 の検証（A5）'],
    ['@pending:A4 帳票を A5。', '[QA-x-V01][A4] 検証 @pending:A4 帳票を A5。'],
    [
      '@pending:A4 帳票を A5 判で印刷する',
      '[QA-x-V01][A4] 検証 @pending:A4 帳票を A5 判で印刷する',
    ],
    ['@pending:A4 と @pending:A5 と A6', '[QA-x-V01][A4] 検証 @pending:A4 と @pending:A5 と A6'],
    ['@pending:W3-A12 と A5', '[QA-x-V01][A4] 検証 @pending:W3-A12 と A5'],
    ['@pending:A4]A5', '[QA-x-V01][A4] 検証 @pending:A4]A5'],
    ['（@pending:A4）と空けて A5', '[QA-x-V01][A4] 検証（@pending:A4） と A5'],
    ['@pending:A4 と A + U+200B + 5', '[QA-x-V01][A4] 検証 @pending:A4 と A\u200B5'],
    ['@pending:A4 と Ａ５', '[QA-x-V01][A4] 検証 @pending:A4 と Ａ５'],
  ])('正しい印より後ろに裸の ID がある %s を invalid_pending として警告する', (_label, title) => {
    expect(
      parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap().warnings,
    ).toEqual(['invalid_pending']);
  });

  it.each([
    ['印のない ID の繰り返し', 'A1 '.repeat(160_000), []],
    ['印の後ろの空白のない連なり', `@pending:A4 ${'x'.repeat(320_000)}`, []],
    ['印の後ろの ID に似た語の繰り返し', `@pending:A4 ${'A1x '.repeat(160_000)}`, []],
    ['印の繰り返し', '@pending:A1 '.repeat(40_000), []],
    [
      '印の後ろの長い文の末尾の裸の ID',
      `@pending:A4 ${'x '.repeat(240_000)}A5`,
      ['invalid_pending'],
    ],
  ])(
    'F1: 32 万文字以上の%sでも、長さに見合う時間で判定する',
    (_label, body, warnings) => {
      expect(parseQaTestTitle(`[QA-x-V01][A4] 検証 ${body}`)._unsafeUnwrap().warnings).toEqual(
        warnings,
      );
    },
    2_000,
  );

  it.each([
    '@pending:A4 A5',
    '@pending:A4 , A5',
    '@pending:A4 , a5',
    'pending:A4 A5',
    'pending:A4 , A5',
    'pending:A4 , a5',
    'pending:A4 ー A6',
    'pending:A4 1 A5',
    'pending:A4 と A5',
    '@pending:A4 and A5',
    'smoke pending:A4',
    '@smoke pending:A4',
  ])(
    'タグ文字列でも印の後ろに裸の ID やまがいものが続く %s を invalid_pending として警告する',
    (tag) => {
      expect(parseQaTestTitle('[QA-x-V01][A4] 検証', [tag])._unsafeUnwrap().warnings).toEqual([
        'invalid_pending',
      ]);
    },
  );

  it.each([
    ['@pending:A4 @pending:A5', '[QA-x-V01][A4] 検証 @pending:A4 @pending:A5', ['A4', 'A5']],
    [
      '（@pending:A4） （@pending:A5）',
      '[QA-x-V01][A4] 検証（@pending:A4） （@pending:A5）',
      ['A4', 'A5'],
    ],
    ['@pending:A4 / @pending:A5', '[QA-x-V01][A4] 検証 @pending:A4 / @pending:A5', ['A4', 'A5']],
    ['@pending:A4 A5x', '[QA-x-V01][A4] 検証 @pending:A4 A5x', ['A4']],
    ['@pending:A4 , A5x', '[QA-x-V01][A4] 検証 @pending:A4 , A5x', ['A4']],
    ['@pending:A4 - 権限は仮決定', '[QA-x-V01][A4] 検証 @pending:A4 - 権限は仮決定', ['A4']],
    ['@pending:A4 3 件まで', '[QA-x-V01][A4] 検証 @pending:A4 3 件まで', ['A4']],
    ['@pending:A4 と @pending:A5', '[QA-x-V01][A4] 検証 @pending:A4 と @pending:A5', ['A4', 'A5']],
    [
      '@pending:A4 と @pending:W3-A5',
      '[QA-x-V01][A4] 検証 @pending:A4 と @pending:W3-A5',
      ['A4', 'W3-A5'],
    ],
    ['@pending:A4 B2B 取引先の一覧', '[QA-x-V01][A4] 検証 @pending:A4 B2B 取引先の一覧', ['A4']],
    [
      '@pending:A4 S3 へのアップロード',
      '[QA-x-V01][A4] 検証 @pending:A4 S3 へのアップロード',
      ['A4'],
    ],
    [
      '@pending:A4 CSV と PDF を出力する',
      '[QA-x-V01][A4] 検証 @pending:A4 CSV と PDF を出力する',
      ['A4'],
    ],
    [
      '@pending:A4 ISO8601 形式で HTTP 404 を返す',
      '[QA-x-V01][A4] 検証 @pending:A4 ISO8601 形式で HTTP 404 を返す',
      ['A4'],
    ],
    ['@pending:A4 と 2A5 と A5x', '[QA-x-V01][A4] 検証 @pending:A4 と 2A5 と A5x', ['A4']],
    [
      '帳票を A5 判で印刷する @pending:A4',
      '[QA-x-V01][A4] 検証 帳票を A5 判で印刷する @pending:A4',
      ['A4'],
    ],
    ['oracle の引用にだけ A5 がある', '[QA-x-V01][SPEC:"A5 判"] 検証 @pending:A4', ['A4']],
  ])('印より後ろに裸の ID がない %s は警告なしで通る', (_label, title, expectedPending) => {
    expect(parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap()).toMatchObject(
      {
        pending: expectedPending,
        warnings: [],
      },
    );
  });

  it.each([
    '@pending:a4',
    'pending: A4',
    '@pending:A4x',
    '@pending:P2-A1-A2',
    '@pending',
    'pending',
    '@Pending:A4',
    'Pending:A4',
    '＠pending:A4',
    '@ｐending:A4',
    'ｐending:A4',
    '\u200Bpending:A4',
    ' pending:A4',
  ])('タグの不正な %s を invalid_pending として警告し pending に入れない', (tag) => {
    expect(parseQaTestTitle('[QA-x-V01][A4] 検証', [tag])._unsafeUnwrap()).toMatchObject({
      pending: [],
      warnings: ['invalid_pending'],
    });
  });

  it.each(['pending:A4,A5', 'pending:A4、A5', '@pending:A4,A5'])(
    'タグの列挙 %s を invalid_pending として警告する',
    (tag) => {
      expect(parseQaTestTitle('[QA-x-V01][A4] 検証', [tag])._unsafeUnwrap().warnings).toEqual([
        'invalid_pending',
      ]);
    },
  );

  it('明示タグ { tag: "@pending:A4" } 由来のタグはタイトルに @pending が無くても有効', () => {
    expect(parseQaTestTitle('[QA-x-V01][A4] 検証', ['pending:A4'])._unsafeUnwrap()).toMatchObject({
      pending: ['A4'],
      warnings: [],
    });
    expect(parseQaTestTitle('[QA-x-V01][A4] 検証', ['@pending:A4'])._unsafeUnwrap()).toMatchObject({
      pending: ['A4'],
      warnings: [],
    });
  });

  it.each([
    '[QA-x-V01][A4] pending 状態の請求書を一覧に出す',
    '[QA-x-V01][A4] status が pending のときは編集できる',
    '[QA-x-V01][A4] status: pending の請求書を表示する',
  ])('承認待ちの印でない普通の語 %s は警告しない', (title) => {
    expect(parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap()).toMatchObject(
      {
        pending: [],
        warnings: [],
      },
    );
  });

  it('複数の有効な @pending（重複・空白区切りを含む）は警告なしで抽出する', () => {
    const title = '[QA-x-V01][A4] 複数（@pending:A4 @pending:A5） @pending:A4';
    expect(parseQaTestTitle(title, derivePlaywrightTitleTags(title))._unsafeUnwrap()).toMatchObject(
      {
        pending: ['A4', 'A5'],
        warnings: [],
      },
    );
  });

  it.each([
    ['（@pending:A4）', '[QA-x-V01][A4] 検証（@pending:A4）'],
    ['(@pending:A4)', '[QA-x-V01][A4] 検証 (@pending:A4)'],
    ['@pending:A4 の検証', '[QA-x-V01][A4] 検証 @pending:A4 の検証'],
  ])(
    '閉じ括弧や空白が直後に続く %s は Playwright 由来タグ込みでも警告なしで通る',
    (_label, title) => {
      const derivedTags = derivePlaywrightTitleTags(title);
      expect(
        parseQaTestTitle(title, [...derivedTags, 'smoke', '@regression'])._unsafeUnwrap(),
      ).toMatchObject({
        pending: ['A4'],
        warnings: [],
      });
      const list = report([{ title }]);
      const ran = report([{ title, status: 'expected', results: [passedResult] }]);
      expect(
        verifyPostRunGuard({
          list,
          test: ran,
          qaSha: null,
          cwd: DirectoryPathSchema.parse('/repo'),
        }).summary.violations,
      ).toEqual([]);
    },
  );

  it('有効な @pending と不正な @pending が混在する場合、有効分を抽出しつつ invalid_pending を 1 件だけ警告する', () => {
    expect(
      parseQaTestTitle('[QA-x-V01][A4] 検証 @pending:A4 @pending:a5', [
        '@Pending:A6',
      ])._unsafeUnwrap(),
    ).toMatchObject({
      pending: ['A4'],
      warnings: ['invalid_pending'],
    });
  });

  it('不正なオラクルと不正な @pending が同時にある場合は両方の警告を返す', () => {
    expect(parseQaTestTitle('[QA-x-V01][TODO] 検証 @pending:a4')._unsafeUnwrap()).toMatchObject({
      oracleKind: 'unknown',
      pending: [],
      warnings: ['invalid_oracle', 'invalid_pending'],
    });
  });

  it.each([
    '請求書を作成できる',
    '[QA-x-Z01][A1] 不正カテゴリ',
    '[QA-x-H1][A1] 桁不足',
    '[QA-x-H01] オラクルなし',
  ])('形式違反 %s は malformed_title', (title) => {
    expect(parseQaTestTitle(title)._unsafeUnwrapErr()).toBe('malformed_title');
  });

  it.each([
    ['一覧 ＠pending:A4', ['一覧 ＠pending:A4']],
    ['一覧 pending:A4', ['一覧 pending:A4']],
    ['一覧 @ pending:A4', ['一覧 @ pending:A4']],
    ['一覧 @pending:A4, A5', ['一覧 @pending:A4, A5']],
    ['一覧 @pending:A4〜A6', ['一覧 @pending:A4〜A6']],
    ['一覧 @pending:A4;A5', ['一覧 @pending:A4;A5']],
    ['一覧 @pending:A4のため', ['一覧 @pending:A4のため']],
    ['一覧 @pending:A4 A5', ['一覧 @pending:A4 A5']],
    ['一覧 @pending:A4 , A5', ['一覧 @pending:A4 , A5']],
    ['一覧 @pending:A4 / A5', ['一覧 @pending:A4 / A5']],
    ['一覧 @pending:A4 , a5', ['一覧 @pending:A4 , a5']],
    ['一覧 @pending:A4 / a5', ['一覧 @pending:A4 / a5']],
    ['一覧 @pending:A4 a5', ['一覧 @pending:A4 a5']],
    ['一覧 @pending:A4 ー A6', ['一覧 @pending:A4 ー A6']],
    ['一覧 @pending:A4 1 A5', ['一覧 @pending:A4 1 A5']],
    ['一覧 @pending:A4 と A5', ['一覧 @pending:A4 と A5']],
    ['一覧 @pending:A4 と + 改行 + A5', ['一覧 @pending:A4 と\nA5']],
    ['入れ子の親 ＠pending:A4', ['親 ＠pending:A4', '子']],
  ])(
    'test.describe のタイトルの書き損じ %s を verifyPostRunGuard で invalid_pending にする',
    (_label, describeTitles) => {
      const title = '[QA-x-V01][A4] 検証';
      const list = report([{ title }], describeTitles);
      const ran = report([{ title, status: 'expected', results: [passedResult] }], describeTitles);
      const guard = verifyPostRunGuard({
        list,
        test: ran,
        qaSha: null,
        cwd: DirectoryPathSchema.parse('/repo'),
      });
      expect(guard.summary.violations).toEqual(['title_contract_violated']);
      expect(guard.failure?.exitCode).toBe(6);
      const meta = extractQaSuiteMetadata({
        list,
        test: ran,
        cwd: DirectoryPathSchema.parse('/repo'),
        localPaths: LOCAL_PATHS,
      });
      expect(meta.titleWarnings).toEqual([
        expect.objectContaining({ title, reason: 'invalid_pending' }),
      ]);
    },
  );

  it('test.describe の有効な @pending 印は承認待ちとして数え、普通の語やファイル名 suite は誤検知しない', () => {
    const title = '[QA-x-V01][A4] 検証';
    const cwd = DirectoryPathSchema.parse('/repo');
    const validList = report([{ title }], ['一覧（@pending:A4）']);
    const validRan = report(
      [{ title, status: 'expected', results: [passedResult] }],
      ['一覧（@pending:A4）'],
    );
    expect(
      verifyPostRunGuard({ list: validList, test: validRan, qaSha: null, cwd }).summary.violations,
    ).toEqual([]);
    const validMeta = extractQaSuiteMetadata({
      list: validList,
      test: validRan,
      cwd,
      localPaths: LOCAL_PATHS,
    });
    expect(validMeta.pending).toEqual(['A4']);
    expect(validMeta.titleWarnings).toEqual([]);

    const normalList = report([{ title }], ['pending 状態の一覧'], 'qa/pending:a4.qa.spec.ts');
    const normalRan = report(
      [{ title, status: 'expected', results: [passedResult] }],
      ['pending 状態の一覧'],
      'qa/pending:a4.qa.spec.ts',
    );
    expect(
      verifyPostRunGuard({ list: normalList, test: normalRan, qaSha: null, cwd }).summary
        .violations,
    ).toEqual([]);
    expect(
      extractQaSuiteMetadata({ list: normalList, test: normalRan, cwd, localPaths: LOCAL_PATHS })
        .pending,
    ).toEqual([]);
  });
});

describe('extractPendingAssumptions', () => {
  it('タイトルとタグから重複なく数値順に抽出する', () => {
    expect(
      extractPendingAssumptions('x @pending:A10 @pending:A2 @pending:A2', [
        '@pending:A3',
        'smoke',
        'pending:A10',
      ]),
    ).toEqual(['A2', 'A3', 'A10']);
  });

  it('接頭辞なしが先（番号順）、次に接頭辞の文字列順、同じ接頭辞の中は番号順で並べる', () => {
    expect(
      extractPendingAssumptions(
        'x @pending:W3-A12 @pending:P2A1-A10 @pending:A10 @pending:P2A1-A2 @pending:A2',
        ['@pending:W3-A2', 'pending:P1-A1', '@pending:A1', '@pending:P2A1-A2'],
      ),
    ).toEqual(['A1', 'A2', 'A10', 'P1-A1', 'P2A1-A2', 'P2A1-A10', 'W3-A2', 'W3-A12']);
  });

  it('番号が同じ ID は文字列昇順（A01 が A1 より先）で決定的に並べる', () => {
    expect(extractPendingAssumptions('x @pending:A1 @pending:A01', [])).toEqual(['A01', 'A1']);
    expect(extractPendingAssumptions('x @pending:P2-A1 @pending:P2-A01', [])).toEqual([
      'P2-A01',
      'P2-A1',
    ]);
  });

  it('文法に合わない @pending（@pending:A4x を含む）を拾わず、全角記号の直前の @pending:A4 は拾う', () => {
    expect(
      extractPendingAssumptions(
        '（@pending:A4） @pending:a5 @pending: A6 @pending:A7x @pending:P2-A1-A2 @pending @Pending:A8',
        ['@pending:A9x', 'Pending:A10', '@pending:A2'],
      ),
    ).toEqual(['A2', 'A4']);
  });
});

describe('truncateUtf8', () => {
  it('マルチバイト文字を途中で切らずにバイト上限へ収める', () => {
    const truncated = truncateUtf8('あ'.repeat(1000), 2048);
    expect(Buffer.byteLength(truncated, 'utf8')).toBe(2046);
    expect(truncateUtf8('abc', 2048)).toBe('abc');
  });
});

describe('extractQaSuiteMetadata', () => {
  const cwd = DirectoryPathSchema.parse('/repo');
  const disqualifiedBody = Buffer.from(
    JSON.stringify([{ kind: 'leak_detected', message: 'canary' }]),
    'utf8',
  ).toString('base64');

  it('件数・pending・タイトル警告・構造化 failures を集計する', () => {
    const list = report([
      { title: T1 },
      { title: T2, tags: ['pending:A1'] },
      { title: '[QA-invoice.create-R03][B2B:unknown-id] 閲覧者は作成不可', line: 44 },
      { title: 'タイトル規約違反' },
    ]);
    const ran = report([
      { title: T1, status: 'expected', results: [passedResult] },
      {
        title: T2,
        tags: ['pending:A1'],
        status: 'unexpected',
        results: [
          {
            status: 'failed',
            errors: [{ message: `\u001b[31mExpected 1234\u001b[39m\n${'x'.repeat(5000)}` }],
            attachments: [
              {
                name: 'trace',
                contentType: 'application/zip',
                path: '/repo/.keel/qa-runs/r/t.zip',
              },
              { name: 'screenshot', contentType: 'image/png', path: '/repo/.keel/qa-runs/r/s.png' },
            ],
          },
        ],
      },
      {
        title: '[QA-invoice.create-R03][B2B:unknown-id] 閲覧者は作成不可',
        line: 44,
        status: 'unexpected',
        results: [
          {
            status: 'failed',
            errors: [{ message: 'disqualified' }],
            attachments: [
              {
                name: 'keel-disqualified',
                contentType: 'application/json',
                body: disqualifiedBody,
              },
            ],
          },
        ],
      },
      {
        title: 'タイトル規約違反',
        status: 'unexpected',
        results: [
          { status: 'timedOut', errors: [{ message: 'Test timeout of 30000ms exceeded.' }] },
        ],
      },
    ]);
    const tests = QaTestsReportSchema.parse(
      extractQaSuiteMetadata({ list, test: ran, cwd, localPaths: LOCAL_PATHS }),
    );
    expect(tests).toMatchObject({
      listed: 4,
      executed: 4,
      passed: 1,
      failed: 3,
      skipped: 0,
      failedIds: ['QA-invoice.create-B02', 'QA-invoice.create-R03', 'タイトル規約違反'],
      pending: ['A1', 'A3'],
      titleWarnings: [
        {
          file: 'e2e/qa/invoice.qa.spec.ts',
          line: 44,
          title: '[QA-invoice.create-R03][B2B:unknown-id] 閲覧者は作成不可',
          reason: 'unknown_b2b_oracle',
        },
        {
          file: 'e2e/qa/invoice.qa.spec.ts',
          line: 13,
          title: 'タイトル規約違反',
          reason: 'malformed_title',
        },
      ],
    });
    const [assertion, disqualified, timedOut] = tests.failures;
    expect(assertion).toMatchObject({
      testId: 'QA-invoice.create-B02',
      oracle: 'B2B:tax-floor',
      file: 'e2e/qa/invoice.qa.spec.ts',
      line: 11,
      kind: 'assertion_failed',
      artifacts: { trace: '.keel/qa-runs/r/t.zip', screenshots: ['.keel/qa-runs/r/s.png'] },
      reproduce: 'keel qa run --spec e2e/qa/invoice.qa.spec.ts:11',
    });
    expect(assertion?.message.startsWith('Expected 1234\n')).toBe(true);
    expect(Buffer.byteLength(assertion?.message ?? '', 'utf8')).toBe(2048);
    expect(assertion?.fingerprint).toMatch(/^sha1:[0-9a-f]{12}$/);
    expect(disqualified).toMatchObject({
      testId: 'QA-invoice.create-R03',
      kind: 'disqualified_leak_detected',
      reproduce: 'keel qa run --spec e2e/qa/invoice.qa.spec.ts:44',
      artifacts: { trace: null, screenshots: [] },
    });
    expect(timedOut).toMatchObject({ testId: 'タイトル規約違反', kind: 'timed_out', oracle: null });
  });

  it('fingerprint はメッセージ中の数値に依存せず決定的', () => {
    const failing = (message: string) =>
      extractQaSuiteMetadata({
        list: null,
        test: report([
          {
            title: T1,
            status: 'unexpected',
            results: [{ status: 'failed', errors: [{ message }] }],
          },
        ]),
        cwd,
        localPaths: LOCAL_PATHS,
      }).failures[0]?.fingerprint;
    expect(failing('Expected 10 got 11')).toBe(failing('Expected 20 got 21'));
    expect(failing('Expected 10 got 11')).not.toBe(failing('Element not visible'));
  });

  const messageOf = (message: string): string | undefined =>
    extractQaSuiteMetadata({
      list: null,
      test: report([
        { title: T1, status: 'unexpected', results: [{ status: 'failed', errors: [{ message }] }] },
      ]),
      cwd,
      localPaths: LOCAL_PATHS,
    }).failures[0]?.message;

  it('失敗メッセージのローカルパスを伏せる', () => {
    expect(messageOf('Error\n  at /repo/e2e/a.ts:1:2\n  at /home/tester/work/lib/b.ts:3:4')).toBe(
      'Error\n  at ./e2e/a.ts:1:2\n  at ~/work/lib/b.ts:3:4',
    );
  });

  it.each([1, 6, 9, 13, 20])(
    '2,048 バイトの切れ目がパスの先頭から %i 文字目に来ても断片を残さない',
    (offset) => {
      const message = messageOf(`${'x'.repeat(2047 - offset)} /home/tester/work/app/a.ts:1:2`);

      expect(message).toMatch(/^x+ (?:~[\w/.:]*)?$/);
    },
  );

  it('fingerprint は実行した人のホームディレクトリに依存しない', () => {
    const fingerprintAt = (home: string): string | undefined =>
      extractQaSuiteMetadata({
        list: null,
        test: report([
          {
            title: T1,
            status: 'unexpected',
            results: [{ status: 'failed', errors: [{ message: `ENOENT: ${home}/work/a.json` }] }],
          },
        ]),
        cwd,
        localPaths: QaLocalPathsSchema.parse({ projects: [], homes: [home] }),
      }).failures[0]?.fingerprint;

    expect(fingerprintAt('/home/tester')).toBe(fingerprintAt('/home/reviewer'));
  });

  it('レポートがない場合は 0 件の集計を返す', () => {
    expect(
      extractQaSuiteMetadata({ list: null, test: null, cwd, localPaths: LOCAL_PATHS }),
    ).toEqual({
      listed: 0,
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      failedIds: [],
      pending: [],
      titleWarnings: [],
      failures: [],
      cases: [],
    });
  });

  it('同じ testId を使う別の spec すべてに duplicate_test_id を 1 件ずつ出す', () => {
    const dupA = '[QA-invoice.create-H01][B2B:made-up] ケース A';
    const dupB = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] ケース B';
    const list = report([
      { title: dupA, line: 10 },
      { title: T2, line: 20 },
      { title: dupB, line: 30 },
      { title: '解析不能 A', line: 40 },
      { title: '解析不能 B', line: 50 },
    ]);
    const tests = QaTestsReportSchema.parse(
      extractQaSuiteMetadata({ list, test: null, cwd, localPaths: LOCAL_PATHS }),
    );
    expect(tests.titleWarnings).toEqual([
      {
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 10,
        title: dupA,
        reason: 'unknown_b2b_oracle',
      },
      {
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 10,
        title: dupA,
        reason: 'duplicate_test_id',
      },
      {
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 30,
        title: dupB,
        reason: 'duplicate_test_id',
      },
      {
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 40,
        title: '解析不能 A',
        reason: 'malformed_title',
      },
      {
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 50,
        title: '解析不能 B',
        reason: 'malformed_title',
      },
    ]);
  });

  it('spec.id が異なる同一 file・line・title のループ生成 spec それぞれに duplicate_test_id を出す', () => {
    const list = report([
      { id: 'loop-1', title: T1, line: 10 },
      { id: 'loop-2', title: T1, line: 10 },
    ]);
    const tests = QaTestsReportSchema.parse(
      extractQaSuiteMetadata({ list, test: null, cwd, localPaths: LOCAL_PATHS }),
    );
    expect(tests.titleWarnings).toEqual([
      { file: 'e2e/qa/invoice.qa.spec.ts', line: 10, title: T1, reason: 'duplicate_test_id' },
      { file: 'e2e/qa/invoice.qa.spec.ts', line: 10, title: T1, reason: 'duplicate_test_id' },
    ]);
  });
});

describe('extractQaSuiteMetadata の cases', () => {
  const cwd = DirectoryPathSchema.parse('/repo');
  const T3 = '[QA-invoice.create-R03][A2] 閲覧者は作成できない';
  const listOnly = { status: 'skipped', results: [] };

  const casesOf = (params: {
    readonly list: readonly FakeTest[] | null;
    readonly test: readonly FakeTest[] | null;
  }): readonly QaTestCase[] =>
    QaTestsReportSchema.parse(
      extractQaSuiteMetadata({
        list: params.list === null ? null : report(params.list),
        test: params.test === null ? null : report(params.test),
        cwd,
        localPaths: LOCAL_PATHS,
      }),
    ).cases;

  it('タイトルを解析できるケースは解析結果・状態・所要時間を載せる', () => {
    expect(
      casesOf({
        list: [{ title: T2, tags: ['pending:A1'], ...listOnly }],
        test: [
          {
            title: T2,
            tags: ['pending:A1'],
            status: 'expected',
            results: [{ ...passedResult, duration: 1234 }],
          },
        ],
      }),
    ).toEqual([
      {
        testId: 'QA-invoice.create-B02',
        title: T2,
        featureId: 'invoice.create',
        category: 'B',
        oracle: 'B2B:tax-floor',
        oracleKind: 'b2b',
        expectation: '税額を切り捨てる @pending:A3',
        pending: ['A1', 'A3'],
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 10,
        status: 'passed',
        durationMs: 1234,
      },
    ]);
  });

  it('タイトルを解析できないケースは testId を file:line とし、解析項目を null にして pending は残す', () => {
    expect(
      casesOf({
        list: null,
        test: [
          {
            title: '請求書を作成できる @pending:A4',
            line: 21,
            status: 'expected',
            results: [{ ...passedResult, duration: 0 }],
          },
        ],
      }),
    ).toEqual([
      {
        testId: 'e2e/qa/invoice.qa.spec.ts:21',
        title: '請求書を作成できる @pending:A4',
        featureId: null,
        category: null,
        oracle: null,
        oracleKind: null,
        expectation: null,
        pending: ['A4'],
        file: 'e2e/qa/invoice.qa.spec.ts',
        line: 21,
        status: 'passed',
        durationMs: 0,
      },
    ]);
  });

  it('passed・failed・skipped・not_run を TEST の結果だけから判定する', () => {
    const titles = [T1, T2, T3, '[QA-invoice.create-T04][A2] 他テナントは参照できない'];
    const cases = casesOf({
      list: titles.map((title) => ({ title, ...listOnly })),
      test: [
        { title: T1, status: 'expected', results: [{ ...passedResult, duration: 5 }] },
        { title: T2, status: 'unexpected', results: [{ status: 'failed', duration: 7 }] },
        { title: T3, status: 'skipped', results: [{ status: 'skipped', duration: 0 }] },
      ],
    });
    expect(cases.map(({ testId, status, durationMs }) => [testId, status, durationMs])).toEqual([
      ['QA-invoice.create-H01', 'passed', 5],
      ['QA-invoice.create-B02', 'failed', 7],
      ['QA-invoice.create-R03', 'skipped', 0],
      ['QA-invoice.create-T04', 'not_run', null],
    ]);
  });

  it('TEST まで到達しなかった実行は LIST の全ケースを not_run にする', () => {
    expect(
      casesOf({ list: [{ title: T1, ...listOnly }], test: null }).map(({ status, durationMs }) => [
        status,
        durationMs,
      ]),
    ).toEqual([['not_run', null]]);
  });

  it('LIST に無く TEST にだけあるケースも載せる', () => {
    expect(
      casesOf({
        list: [{ title: T1, line: 10, ...listOnly }],
        test: [
          { title: T1, line: 10, status: 'expected', results: [passedResult] },
          { title: T2, line: 11, status: 'expected', results: [passedResult] },
        ],
      }).map(({ testId, status }) => [testId, status]),
    ).toEqual([
      ['QA-invoice.create-H01', 'passed'],
      ['QA-invoice.create-B02', 'passed'],
    ]);
  });

  it('file 昇順、同じ file では line の数値昇順に並べる', () => {
    const tests = [
      { title: T1, file: 'qa/b.qa.spec.ts', line: 3 },
      { title: T2, file: 'qa/a.qa.spec.ts', line: 100 },
      { title: T3, file: 'qa/a.qa.spec.ts', line: 20 },
    ];
    expect(casesOf({ list: tests, test: null }).map(({ file, line }) => [file, line])).toEqual([
      ['e2e/qa/a.qa.spec.ts', 20],
      ['e2e/qa/a.qa.spec.ts', 100],
      ['e2e/qa/b.qa.spec.ts', 3],
    ]);
  });

  it('durationMs は最後の result の値で、値が無い・計測前の -1 なら null', () => {
    const durationOf = (results: readonly unknown[]) =>
      casesOf({ list: null, test: [{ title: T1, status: 'flaky', results }] })[0]?.durationMs;
    expect(
      durationOf([
        { status: 'failed', duration: 900 },
        { status: 'passed', duration: 40 },
      ]),
    ).toBe(40);
    expect(durationOf([passedResult])).toBeNull();
    expect(durationOf([{ ...passedResult, duration: -1 }])).toBeNull();
  });

  it('describe のループで file・line・title が同じになる spec を id で区別する', () => {
    const generated = (id: string, rest: Omit<FakeTest, 'title' | 'id'>): FakeTest => ({
      title: T1,
      id,
      line: 10,
      ...rest,
    });
    expect(
      casesOf({
        list: [generated('spec-admin', listOnly), generated('spec-viewer', listOnly)],
        test: [
          generated('spec-admin', { status: 'expected', results: [passedResult] }),
          generated('spec-viewer', { status: 'unexpected', results: [{ status: 'failed' }] }),
        ],
      }).map(({ testId, status }) => [testId, status]),
    ).toEqual([
      ['QA-invoice.create-H01', 'passed'],
      ['QA-invoice.create-H01', 'failed'],
    ]);
  });

  it('同じ file・同じ line の複数 spec を逆順に入力しても cases の並び順が一致する', () => {
    const specA: FakeTest = {
      title: T1,
      id: 'spec-a',
      line: 10,
      status: 'expected',
      results: [passedResult],
    };
    const specB: FakeTest = {
      title: T2,
      id: 'spec-b',
      line: 10,
      status: 'unexpected',
      results: [{ status: 'failed' }],
    };
    const specAAlt: FakeTest = {
      title: T1,
      id: 'spec-z',
      line: 10,
      status: 'skipped',
      results: [{ status: 'skipped' }],
    };
    const forward = casesOf({ list: null, test: [specA, specAAlt, specB] });
    const reversed = casesOf({ list: null, test: [specB, specAAlt, specA] });
    expect(reversed).toEqual(forward);
    expect(forward.map(({ testId, status }) => [testId, status])).toEqual([
      ['QA-invoice.create-B02', 'failed'],
      ['QA-invoice.create-H01', 'passed'],
      ['QA-invoice.create-H01', 'skipped'],
    ]);
  });

  it('1 つの spec が複数 project で走ったら 1 件にまとめ、失敗を優先する', () => {
    const newMultiProjectReport = (statuses: readonly string[]): QaPlaywrightReport =>
      parsePlaywrightJsonReport(
        JSON.stringify({
          config: { rootDir: '/repo/e2e' },
          suites: [
            {
              specs: [
                {
                  title: T1,
                  file: 'qa/invoice.qa.spec.ts',
                  line: 10,
                  tests: statuses.map((status) => ({
                    expectedStatus: 'passed',
                    status,
                    results: [{ status: status === 'expected' ? 'passed' : 'failed' }],
                  })),
                },
              ],
            },
          ],
        }),
        'TEST',
      )._unsafeUnwrap();
    const statusesOf = (statuses: readonly string[]): readonly string[] =>
      extractQaSuiteMetadata({
        list: null,
        test: newMultiProjectReport(statuses),
        cwd,
        localPaths: LOCAL_PATHS,
      }).cases.map(({ status }) => status);
    expect(statusesOf(['unexpected', 'expected'])).toEqual(['failed']);
    expect(statusesOf(['expected', 'expected'])).toEqual(['passed']);
  });
});
