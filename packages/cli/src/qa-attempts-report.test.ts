import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { QaRunArgsSchema, QaRunIdSchema } from './qa.type.ts';
import { readQaReportAttempts } from './qa-attempts-report.ts';
import { type QaReportAttempts, QaReportAttemptsSchema } from './qa-attempts-report.type.ts';
import { QaGitShaSchema } from './qa-env.type.ts';
import { openQaRunDir } from './qa-run-store.ts';
import { runExec } from './runner.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const HEAD = 'a1'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const FIRST = 'qr_20261231_090001_00000001';
const CURRENT = 'qr_20261231_090009_00000009';
const TEST_ID = 'QA-invoices.list-H01';
const FILE = 'e2e/qa/invoices.list.qa.spec.ts';
const STARTED_AT = '2026-12-31T09:00:00.000Z';

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-attempts-report-')));
  tempDirs.push(dir);
  return dir;
};

type Workspace = { readonly cwd: string; readonly runsDir: string };

const createWorkspace = (): Workspace => ({ cwd: createDir(), runsDir: createDir() });

const startRun = async (
  { cwd, runsDir }: Workspace,
  params: { readonly runId?: string; readonly spec?: string } = {},
): Promise<DirectoryPath> =>
  (
    await openQaRunDir(
      {
        args: QaRunArgsSchema.parse({
          cwd,
          qaSha: QA_SHA,
          spec: params.spec ?? null,
          grep: null,
        }),
        runId: QaRunIdSchema.parse(params.runId ?? CURRENT),
        git: { sha: QaGitShaSchema.parse(HEAD), dirty: false },
      },
      {
        now: () => Date.parse(STARTED_AT),
        env: { KEEL_QA_RUNS_DIR: runsDir },
        homeDir: DirectoryPathSchema.parse(runsDir),
        exec: runExec,
      },
    )
  )._unsafeUnwrap();

const newReportJson = (runId: string, failed: boolean) => ({
  schema: 'keel.qa.run/v1',
  command: 'keel qa run',
  ok: !failed,
  exitCode: failed ? 1 : 0,
  category: failed ? 'check_failed' : 'ok',
  runId,
  git: { sha: HEAD, dirty: false },
  env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
  phases: [],
  guard: {
    ok: true,
    qaSha: QA_SHA,
    protectedDiff: [],
    executedEqualsListed: true,
    allExpectedPassed: !failed,
    skipped: 0,
  },
  tests: {
    listed: 1,
    executed: 1,
    passed: failed ? 0 : 1,
    failed: failed ? 1 : 0,
    skipped: 0,
    failedIds: failed ? [TEST_ID] : [],
    pending: [],
    titleWarnings: [],
    failures: failed
      ? [
          {
            testId: TEST_ID,
            oracle: null,
            file: FILE,
            line: 1,
            kind: 'assertion_failed',
            fingerprint: 'sha1:0123456789ab',
            message: '失敗しました',
            artifacts: { trace: null, screenshots: [] },
            reproduce: `keel qa run --spec ${FILE}:1`,
          },
        ]
      : [],
    cases: [
      {
        testId: TEST_ID,
        title: TEST_ID,
        featureId: null,
        category: null,
        oracle: null,
        oracleKind: null,
        expectation: null,
        pending: [],
        file: FILE,
        line: 1,
        status: failed ? 'failed' : 'passed',
        durationMs: 1,
      },
    ],
  },
  coverage: {
    status: 'evaluated',
    total: 1,
    covered: [{ id: 'role_allow:GET /api/invoices:viewer', testIds: [TEST_ID] }],
    mismatched: [],
    untested: [],
    unreadable: [],
  },
  error: failed ? { phase: 'TEST', code: 'test_failed', message: '失敗しました' } : null,
  teardown: { ok: true },
});

const finishRun = async (
  workspace: Workspace,
  params: { readonly runId?: string; readonly spec?: string; readonly failed?: boolean } = {},
): Promise<DirectoryPath> => {
  const runDir = await startRun(workspace, params);
  writeFileSync(
    join(runDir, 'report.json'),
    JSON.stringify(newReportJson(params.runId ?? CURRENT, params.failed ?? false)),
  );
  return runDir;
};

const read = (runDir: string): QaReportAttempts =>
  QaReportAttemptsSchema.parse(readQaReportAttempts(DirectoryPathSchema.parse(runDir)));

describe('readQaReportAttempts の保存先の探し方', () => {
  it('リンクの先の実体の親を保存先として読み、前の試行も数える', async () => {
    const workspace = createWorkspace();
    await finishRun(workspace, { runId: FIRST, failed: true });

    expect(read(await finishRun(workspace))).toStrictEqual({
      status: 'evaluated',
      mark: { attempts: 2, flaky: 1, firstFailRunId: FIRST },
      attempts: [
        { runId: FIRST, startedAt: STARTED_AT, outcome: 'failed', failedTestIds: [TEST_ID] },
        { runId: CURRENT, startedAt: STARTED_AT, outcome: 'passed', failedTestIds: [] },
      ],
      flakyTestIds: [TEST_ID],
      unfinished: 0,
      outOfScope: { otherProject: 0, partial: 0, withoutQaSha: 0, dirty: 0, stoppedBeforeTest: 0 },
      laterRuns: { counted: 0, failed: 0 },
      brokenRuns: [],
    });
  });

  it('リンクでない実ディレクトリは、中身がそろっていても、保存先に無い実行として返す', async () => {
    const runDir = await finishRun(createWorkspace());
    const copied = join(createDir(), CURRENT);
    renameSync(realpathSync(runDir), copied);

    expect(read(copied)).toStrictEqual({ status: 'unavailable', code: 'run_not_in_store' });
  });

  it('リンクの先の名前が実行 ID でなければ、記録が無いとして返す', () => {
    const store = join(createDir(), 'not-a-run-id');
    mkdirSync(store);
    const link = join(createDir(), CURRENT);
    symlinkSync(store, link, 'dir');

    expect(read(link)).toStrictEqual({ status: 'unavailable', code: 'current_run_missing' });
  });

  it('リンクの先が消えていれば、保存先を読めないとして返す', async () => {
    const runDir = await finishRun(createWorkspace());
    rmSync(realpathSync(runDir), { recursive: true });

    expect(read(runDir)).toStrictEqual({ status: 'unavailable', code: 'store_unreadable' });
  });

  it('実行のディレクトリ自体が無ければ、保存先を読めないとして返す', () => {
    expect(read(join(createDir(), CURRENT))).toStrictEqual({
      status: 'unavailable',
      code: 'store_unreadable',
    });
  });
});

describe('readQaReportAttempts の返す項目', () => {
  it('保存先の一覧を読めなければ、cause を除いて理由だけを返す', async () => {
    const runDir = await finishRun(createWorkspace());
    const repoRunsDir = dirname(realpathSync(runDir));
    chmodSync(repoRunsDir, 0o300);

    const attempts = readQaReportAttempts(runDir);
    chmodSync(repoRunsDir, 0o700);

    expect(attempts).toStrictEqual({ status: 'unavailable', code: 'store_unreadable' });
  });

  it('壊れた記録は、ディレクトリ名を除いて、実行 ID と理由だけを返す', async () => {
    const workspace = createWorkspace();
    const first = await finishRun(workspace, { runId: FIRST, failed: true });
    writeFileSync(join(first, 'report.json'), '{');
    const runDir = await finishRun(workspace);
    mkdirSync(join(dirname(realpathSync(runDir)), '@octocat <b>'));

    const attempts = readQaReportAttempts(runDir);

    expect(attempts).toMatchObject({
      status: 'evaluated',
      mark: { attempts: 2, flaky: 0, firstFailRunId: null },
      attempts: [{ runId: FIRST, outcome: 'unreadable' }, { runId: CURRENT }],
    });
    expect(attempts).toHaveProperty('brokenRuns', [
      { runId: null, reason: 'start_missing' },
      { runId: FIRST, reason: 'report_unreadable' },
    ]);
    expect(JSON.stringify(attempts)).not.toContain('octocat');
  });

  it('今回の開始の記録が無ければ、壊れた理由も返す', async () => {
    const runDir = await finishRun(createWorkspace());
    rmSync(join(runDir, 'started.json'));

    expect(read(runDir)).toStrictEqual({
      status: 'unavailable',
      code: 'current_run_broken',
      reason: 'start_missing',
    });
  });

  it('今回の報告がまだ無ければ、終わっていないとして返す', async () => {
    expect(read(await startRun(createWorkspace()))).toStrictEqual({
      status: 'unavailable',
      code: 'current_run_unfinished',
    });
  });

  it('部分実行なら、数える対象でないとして返す', async () => {
    expect(read(await finishRun(createWorkspace(), { spec: FILE }))).toStrictEqual({
      status: 'unavailable',
      code: 'current_run_out_of_scope',
    });
  });
});
