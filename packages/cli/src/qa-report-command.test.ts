import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { runCli } from './cli.ts';
import { type QaEnv, QaRunArgsSchema, QaRunIdSchema, type QaRunReport } from './qa.type.ts';
import type { QaDelta } from './qa-delta.type.ts';
import { QaGitShaSchema } from './qa-env.type.ts';
import { checkQaEvidence } from './qa-evidence.ts';
import { parseQaMark } from './qa-mark.ts';
import { QaCommentBodySchema } from './qa-mark.type.ts';
import { redactLocalPaths } from './qa-redact.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import type { QaReportMarkdown, QaReportTarget, QaTriageNotes } from './qa-report.type.ts';
import { parseQaReportUsageFailure, runQaReport } from './qa-report-command.ts';
import {
  type QaPostContent,
  type QaReportOptionsInput,
  type QaReportResult,
  QaReportResultSchema,
} from './qa-report-command.type.ts';
import { openQaRunDir } from './qa-run-store.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';
import { createFakeGitHub } from './testing/qa-gh-fake.ts';
import type { FakeGitHub } from './testing/qa-gh-fake.type.ts';

const RUN_ID = 'qr_20261229_101500_ab12cd34';
const OLDER_RUN_ID = 'qr_20261228_235959_ffffffff';
const SHA = '1111111111111111111111111111111111111111';
const QA_SHA = '2222222222222222222222222222222222222222';
const HEAD_SHA = '3333333333333333333333333333333333333333';
const COMMENT_URL = 'https://github.com/example/app/pull/53#issuecomment-1';
const FAILED_ID = 'QA-clients.list-R03';
const AHEAD_SHA = '4444444444444444444444444444444444444444';
const OBLIGATION_ID = 'role_deny:DELETE /api/clients/{id}:viewer';
const WAIVER = `### 未実施: ${OBLIGATION_ID}\n- 判定案: ESCALATE\n- 理由: 仕様に書かれていない\n`;
const EVIDENCE_TAG = 'qa-evidence-2026-12';
const EVIDENCE_NAME = `keel-qa-evidence_${RUN_ID}.tar`;
const EVIDENCE_COMMANDS = [
  'gh api',
  'gh repo view',
  'gh repo view',
  'gh release view',
  'gh api',
  'gh release create',
  'gh release view',
  'gh release upload',
  'gh release view',
];
const SECRET = 'fake-secret-value';
const NOTES = `所見の本文\n\n### ${FAILED_ID}\n- 判定案: BUG\n- 実際: 201 が返った\n`;

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const createProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-report-'));
  tempDirs.push(dir);
  return dir;
};

const newUntested = (id: string) => ({
  id,
  featureIds: ['clients.list'],
  apiFeature: 'clients',
  method: 'DELETE',
  route: '/api/clients/{id}',
  kind: 'role_deny',
  category: 'R',
  role: 'viewer',
  expect: { status: 403, code: 'PERMISSION_DENIED' },
});

const newCoverage = (untestedIds: readonly string[], unreadable: readonly unknown[] = []) => ({
  status: 'evaluated',
  total: untestedIds.length + 1,
  covered: [{ id: 'role_allow:GET /api/clients:viewer', testIds: ['QA-clients.list-R01'] }],
  mismatched: [],
  untested: untestedIds.map(newUntested),
  unreadable,
});

const UNREADABLE = [
  { caseKey: 'a.spec.ts:1:a', testId: 'QA-clients.list-R09', reason: 'invalid_json' },
  { caseKey: 'a.spec.ts:9:規約外の題名', testId: null, reason: 'schema_mismatch' },
];

const UNAVAILABLE = {
  status: 'unavailable',
  reason: 'featuremap_unavailable',
  message: 'Feature Map を抽出できません',
};

type ReportParams = {
  readonly runId?: string;
  readonly category?: string;
  readonly exitCode?: number;
  readonly sha?: string | null;
  readonly dirty?: boolean;
  readonly qaSha?: string | null;
  readonly failed?: boolean;
  readonly message?: string;
  readonly coverage?: unknown;
};

const newReportJson = (params: ReportParams = {}) => {
  const failed = params.failed ?? false;
  const category = params.category ?? (failed ? 'check_failed' : 'ok');
  const passed = category === 'ok';
  const file = 'e2e/qa/clients.list.qa.spec.ts';
  return {
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: passed,
    exitCode: params.exitCode ?? (passed ? 0 : 1),
    category,
    runId: params.runId ?? RUN_ID,
    git: { sha: params.sha === undefined ? SHA : params.sha, dirty: params.dirty ?? false },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: [{ name: 'PREFLIGHT', ok: true, durationMs: 29 }],
    guard: {
      ok: category !== 'guard_violation',
      qaSha: params.qaSha === undefined ? QA_SHA : params.qaSha,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: passed,
      skipped: 0,
    },
    tests: {
      listed: 1,
      executed: 1,
      passed: failed ? 0 : 1,
      failed: failed ? 1 : 0,
      skipped: 0,
      failedIds: failed ? [FAILED_ID] : [],
      pending: [],
      titleWarnings: [],
      failures: failed
        ? [
            {
              testId: FAILED_ID,
              oracle: 'B2B:error-order-401-403-400-404',
              file,
              line: 42,
              kind: 'assertion_failed',
              fingerprint: 'sha1:0123456789ab',
              message: params.message ?? 'Error: 201',
              artifacts: { trace: null, screenshots: [] },
              reproduce: `keel qa run --spec ${file}:42`,
            },
          ]
        : [],
      cases: [
        {
          testId: FAILED_ID,
          title: `[${FAILED_ID}][B2B:error-order-401-403-400-404] viewer は登録できない`,
          featureId: 'clients.list',
          category: 'R',
          oracle: 'B2B:error-order-401-403-400-404',
          oracleKind: 'b2b',
          expectation: 'viewer は登録できない',
          pending: [],
          file,
          line: 42,
          status: failed ? 'failed' : 'passed',
          durationMs: 1200,
        },
      ],
    },
    coverage: params.coverage ?? newCoverage([]),
    error: passed ? null : { phase: 'TEST', code: 'test_failed', message: '失敗しました' },
    teardown: { ok: true },
  };
};

const writeRun = (cwd: string, runId: string, content: unknown): string => {
  const runDir = join(cwd, '.keel', 'qa-runs', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, 'report.json'),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
  return runDir;
};

const createRun = (params: ReportParams = {}, notes?: string): string => {
  const cwd = createProject();
  writeRun(cwd, params.runId ?? RUN_ID, newReportJson(params));
  if (notes !== undefined) {
    writeFileSync(join(cwd, 'notes.md'), notes);
  }
  return cwd;
};

const moveRunToStore = (cwd: string, report: ReturnType<typeof newReportJson>): void => {
  const link = join(cwd, '.keel', 'qa-runs', report.runId);
  const stored = join(realpathSync(createProject()), report.runId);
  renameSync(link, stored);
  symlinkSync(stored, link, 'dir');
  writeFileSync(
    join(stored, 'started.json'),
    JSON.stringify({
      schema: 'keel.qa.start/v1',
      runId: report.runId,
      startedAt: '2026-12-29T01:15:00.000Z',
      headSha: report.git.sha,
      dirty: report.git.dirty,
      qaSha: report.guard.qaSha,
      spec: null,
      grep: null,
      projectPath: '.',
    }),
  );
};

const createPostableRun = (params: ReportParams = {}, notes?: string): string => {
  const cwd = createRun(params, notes);
  moveRunToStore(cwd, newReportJson(params));
  return cwd;
};

const newCheck = (
  params: ExecParams,
  output: { readonly exitCode?: number; readonly stdout?: string; readonly stderr?: string } = {},
): CheckResult =>
  CheckResultSchema.parse({
    status: (output.exitCode ?? 0) === 0 ? 'passed' : 'failed',
    ok: (output.exitCode ?? 0) === 0,
    name: params.name,
    durationMs: 1,
    exitCode: output.exitCode ?? 0,
    stdout: output.stdout ?? '',
    stderr: output.stderr ?? '',
  });

const newRawDiff = (...paths: readonly string[]): string =>
  paths.map((path) => `:100644 100644 ${SHA} ${HEAD_SHA} M\0${path}\0`).join('');

type FakeOutputs = Readonly<Record<string, Parameters<typeof newCheck>[1]>>;

const createExec = (
  outputs: FakeOutputs = {},
  github: FakeGitHub = createFakeGitHub(),
): { readonly exec: ExecRunner; readonly calls: ExecParams[]; readonly github: FakeGitHub } => {
  const calls: ExecParams[] = [];
  const defaults: FakeOutputs = {
    'gh pr view': {
      stdout: JSON.stringify({
        number: 53,
        url: 'https://github.com/example/app/pull/53',
        headRefOid: HEAD_SHA,
      }),
    },
    'log --format': { stdout: `${SHA}\tfix: 2 つ目\n${AHEAD_SHA}\tqa: 1 つ目\t続き` },
    'rev-parse': { stdout: `${HEAD_SHA}\n${SHA}` },
    'diff-tree': { stdout: newRawDiff('e2e/qa/clients.list.qa.spec.ts') },
    'gh pr comment': { stdout: COMMENT_URL },
  };
  return {
    calls,
    github,
    exec: (params) => {
      calls.push(params);
      const line = [params.command, ...params.args].join(' ');
      const key = [
        'gh pr view',
        'gh pr comment',
        'merge-base',
        'log --format',
        'rev-parse',
        'diff-tree',
      ].find((name) => line.includes(name));
      return key === undefined
        ? github.exec(params)
        : okAsync(newCheck(params, { ...defaults, ...outputs }[key]));
    },
  };
};

const run = async (
  cwd: string,
  options: Omit<QaReportOptionsInput, 'cwd'> = {},
  exec: ExecRunner = createExec().exec,
  env: QaEnv = {},
): Promise<QaReportResult> => {
  const result = await runQaReport(
    { cwd, ...options },
    { exec, env, homeDir: DirectoryPathSchema.parse(homedir()) },
  );
  return QaReportResultSchema.parse(result._unsafeUnwrap());
};

const createRepository = () => {
  const cwd = createProject();
  const runGit = (params: { readonly args: readonly string[]; readonly input?: string }): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...params.args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      input: params.input,
    });
  const commit = (subject: string): string => {
    runGit({ args: ['commit', '--quiet', '--allow-empty', '-m', subject] });
    return runGit({ args: ['rev-parse', 'HEAD'] }).trim();
  };
  const home = createProject();
  const withRealGit =
    (exec: ExecRunner): ExecRunner =>
    (params) => {
      if (!params.name.startsWith('git')) {
        return exec(params);
      }
      vi.stubEnv('HOME', home);
      return runExec(params);
    };
  runGit({ args: ['init', '--quiet'] });
  return { cwd, runGit, commit, withRealGit };
};

const describeCall = (call: ExecParams | undefined): string =>
  [call?.command, ...(call?.args ?? [])].join(' ');

describe('runQaReport のプレビュー', () => {
  it('markdown は、描画の関数が返したブランド付きの型のまま返す', () => {
    expectTypeOf<QaReportResult['markdown']>().toEqualTypeOf<QaReportMarkdown | null>();
  });

  it('描画した Markdown を返し、同じ内容を qa-report.md に保存し、外部コマンドを呼ばない', async () => {
    const cwd = createRun({ failed: true }, NOTES);
    const { exec, calls } = createExec();

    const result = await run(cwd, { notes: 'notes.md' }, exec);

    const markdownPath = `.keel/qa-runs/${RUN_ID}/qa-report.md`;
    expect(result).toMatchObject({
      schema: 'keel.qa.report/v1',
      command: 'keel qa report',
      ok: true,
      exitCode: 0,
      runId: RUN_ID,
      verdict: 'failed',
      markdownPath,
      posted: null,
      error: null,
    });
    expect(readFileSync(join(cwd, markdownPath), 'utf8')).toBe(result.markdown);
    expect(result.markdown).toContain('- 判定案: **BUG**');
    expect(result.markdown).toContain('所見の本文');
    expect(calls).toHaveLength(0);
  });

  it('本文に印を付けず、JSON の mark も null にする', async () => {
    const { mark, markdown } = await run(createPostableRun());

    expect(mark).toBeNull();
    expect(markdown?.startsWith('## keel QA — ')).toBe(true);
    expect(markdown).not.toContain('<!--');
  });

  it('投稿の前提条件を満たさない実行でもエラーにせず描画する', async () => {
    const cwd = createRun({
      category: 'infra_error',
      exitCode: 3,
      sha: null,
      dirty: true,
      qaSha: null,
    });

    expect(await run(cwd)).toMatchObject({ ok: true, verdict: 'not_run' });
  });

  it('判定案の無い失敗はエラーにせず（未記入）と描画する', async () => {
    const result = await run(createRun({ failed: true }));

    expect(result.ok).toBe(true);
    expect(result.markdown).toContain('- 判定案: （未記入）');
  });
});

describe('runQaReport のローカルパスの秘匿', () => {
  it('プロジェクト（リンク経由と実パス）とホームの絶対パスを、返り値・保存・投稿のどれにも残さない', async () => {
    const project = realpathSync(createProject());
    const cwd = join(realpathSync(createProject()), 'linked');
    symlinkSync(project, cwd);
    const message = `at ${cwd}/e2e/a.ts:1:2\nat ${project}/e2e/b.ts:3:4\nat ${homedir()}/lib/c.ts:5:6`;
    const report = newReportJson({ failed: true, message });
    writeRun(cwd, RUN_ID, report);
    moveRunToStore(cwd, report);
    writeFileSync(join(cwd, 'notes.md'), `${project}/e2e/d.ts を確認\n\n${NOTES}`);
    const { exec } = createExec();
    const postedBodies: string[] = [];

    const result = await run(cwd, { notes: 'notes.md', postPr: '53' }, (params) => {
      const bodyFile = params.args[params.args.findIndex((arg) => arg === '--body-file') + 1];
      if (params.args.some((arg) => arg === 'comment') && bodyFile !== undefined) {
        postedBodies.push(readFileSync(bodyFile, 'utf8'));
      }
      return exec(params);
    });

    ['e2e/a.ts:1:2', 'e2e/b.ts:3:4', '/lib/c.ts:5:6', 'e2e/d.ts を確認'].forEach((rest) => {
      expect(result.markdown).toContain(rest);
    });
    [cwd, project, homedir()].forEach((path) => {
      expect(result.markdown).not.toContain(path);
    });
    expect(postedBodies).toEqual([result.markdown]);
  });
});

describe('runQaReport の error.message のローカルパスと秘密の秘匿', () => {
  const HOME_FILE = `${homedir()}/work/app/.git/config`;
  const HOME_PATHS = QaLocalPathsSchema.parse({ projects: [], homes: [homedir()] });

  it.each([
    { label: 'gh pr view', key: 'gh pr view', exitCode: 1 },
    { label: 'git merge-base', key: 'merge-base', exitCode: 128 },
    { label: 'git log', key: 'log --format', exitCode: 128 },
    { label: 'gh pr comment', key: 'gh pr comment', exitCode: 1 },
  ])('$label の標準エラー出力のパスを伏せる', async ({ key, exitCode }) => {
    const { exec } = createExec({ [key]: { exitCode, stderr: `fatal: ${HOME_FILE}` } });

    const { error } = await run(createPostableRun(), { postPr: '53' }, exec);

    expect(error?.message).toContain('/work/app/.git/config');
    expect(error?.message).not.toContain(homedir());
  });

  it.each([
    { key: 'gh pr view', exitCode: 1 },
    { key: 'merge-base', exitCode: 128 },
    { key: 'log --format', exitCode: 128 },
    { key: 'gh pr comment', exitCode: 1 },
  ])('$key の標準エラー出力から、環境変数の秘密を伏せる', async ({ key, exitCode }) => {
    const { exec } = createExec({ [key]: { exitCode, stderr: `fatal: ${SECRET} rejected` } });

    const { error } = await run(createPostableRun(), { postPr: '53' }, exec, {
      API_TOKEN: SECRET,
    });

    expect(error?.message).toContain(' rejected');
    expect(error?.message).not.toContain(SECRET);
  });

  it('keel qa report は、動いている環境の変数にある秘密を伏せる', async () => {
    vi.stubEnv('KEEL_TEST_API_TOKEN', SECRET);
    const { exec } = createExec({ 'gh pr view': { exitCode: 1, stderr: `${SECRET} rejected` } });
    const outputs: string[] = [];
    const write = (text: string): void => {
      outputs.push(text);
    };

    await runCli(['qa', 'report', '--json', '--cwd', createPostableRun(), '--post-pr', '53'], {
      stdout: write,
      stderr: write,
      setExitCode: () => undefined,
      exec,
    });
    vi.unstubAllEnvs();

    expect(outputs.join('')).toContain(' rejected');
    expect(outputs.join('')).not.toContain(SECRET);
  });

  it.each([
    { key: 'gh pr view', exitCode: 1 },
    { key: 'merge-base', exitCode: 128 },
  ])('$key の出力の切れ目がホームのパスの途中に来ても断片を残さない', async ({ key, exitCode }) => {
    const tail = 'y'.repeat(1_000 - (HOME_FILE.length - 2) - 1);
    const { exec } = createExec({ [key]: { exitCode, stderr: `${HOME_FILE} ${tail}` } });

    const { error } = await run(createPostableRun(), { postPr: '53' }, exec);

    expect(error?.message).toContain(`: ${redactLocalPaths(HOME_FILE, HOME_PATHS)} ${tail}`);
  });

  it('外部コマンドの起動エラーのパスを伏せる', async () => {
    const { error } = await run(createPostableRun(), { postPr: '53' }, () =>
      errAsync(newInternalError(new Error(`spawn ${homedir()}/bin/gh ENOENT`))),
    );

    expect(error?.message).toContain('/bin/gh ENOENT');
    expect(error?.message).not.toContain(homedir());
  });

  it('見つからなかった実行・notes・壊れた report.json のパスはプロジェクト相対にする', async () => {
    const empty = createProject();
    const broken = createProject();
    writeRun(broken, RUN_ID, '{');
    const project = createRun();

    const results = [
      { cwd: empty, result: await run(empty) },
      { cwd: broken, result: await run(broken) },
      { cwd: project, result: await run(project, { notes: 'missing.md' }) },
    ];

    expect(results.map(({ result }) => result.error?.code)).toEqual([
      'run_not_found',
      'report_invalid',
      'notes_unreadable',
    ]);
    results.forEach(({ cwd, result }) => {
      expect(result.error?.message).not.toContain(cwd);
    });
  });

  it('相対パスの cwd でも、見つからなかったパスに親ディレクトリをたどる表記を残さない', async () => {
    const empty = createProject();
    const broken = createProject();
    writeRun(broken, RUN_ID, '{');
    const fromWorkingDirectory = (path: string): string => relative(process.cwd(), path);

    const results = [
      await run(fromWorkingDirectory(empty)),
      await run(fromWorkingDirectory(broken)),
      await run(fromWorkingDirectory(createRun()), { notes: 'missing.md' }),
      await run(fromWorkingDirectory(join(empty, 'missing'))),
    ];

    expect(results.map((result) => result.error?.code)).toEqual([
      'run_not_found',
      'report_invalid',
      'notes_unreadable',
      'invalid_options',
    ]);
    results.forEach((result) => {
      expect(result.error?.message).not.toContain('../');
    });
    expect(results[0]?.error?.message).toContain('.keel/qa-runs に');
    expect(results[0]?.error?.message).not.toContain(empty);
    expect(results[1]?.error?.message).toContain('.keel/qa-runs/');
    expect(results[1]?.error?.message).not.toContain(broken);
  });

  it('存在しない --cwd のパスもホームを伏せる', async () => {
    const { error } = await run(join(homedir(), 'keel-qa-report-missing'));

    expect(error?.message).toContain('/keel-qa-report-missing');
    expect(error?.message).not.toContain(homedir());
  });
});

describe('runQaReport の実行の選択', () => {
  it('--run を省略すると report.json を持つ最後の実行を選ぶ', async () => {
    const cwd = createRun();
    writeRun(cwd, OLDER_RUN_ID, newReportJson({ runId: OLDER_RUN_ID }));
    mkdirSync(join(cwd, '.keel', 'qa-runs', 'qr_20261230_000000_00000000'));

    expect((await run(cwd)).runId).toBe(RUN_ID);
  });

  it('--run で指定した実行を選ぶ', async () => {
    const cwd = createRun();
    writeRun(cwd, OLDER_RUN_ID, newReportJson({ runId: OLDER_RUN_ID }));

    const result = await run(cwd, { run: OLDER_RUN_ID });

    expect(result.runId).toBe(OLDER_RUN_ID);
    expect(result.markdownPath).toBe(`.keel/qa-runs/${OLDER_RUN_ID}/qa-report.md`);
  });

  it.each([
    { label: '実行が 1 つも無い', prepare: createProject, options: {} },
    { label: '--run の実行が無い', prepare: createRun, options: { run: OLDER_RUN_ID } },
  ])('$label 場合は run_not_found と終了コード 2 を返す', async ({ prepare, options }) => {
    expect(await run(prepare(), options)).toEqual({
      schema: 'keel.qa.report/v1',
      command: 'keel qa report',
      ok: false,
      exitCode: 2,
      runId: null,
      verdict: null,
      markdownPath: null,
      markdown: null,
      posted: null,
      evidence: null,
      mark: null,
      error: { code: 'run_not_found', message: expect.stringContaining('keel qa run') },
    });
  });
});

describe('runQaReport の入力検証', () => {
  it('cases を持たない古い report.json は report_invalid とし、足りない項目を示す', async () => {
    const cwd = createProject();
    const current = newReportJson();
    const { cases: _cases, ...tests } = current.tests;
    writeRun(cwd, RUN_ID, { ...current, tests });

    const result = await run(cwd);

    expect(result).toMatchObject({ ok: false, exitCode: 2, runId: RUN_ID, verdict: null });
    expect(result.error?.code).toBe('report_invalid');
    expect(result.error?.message).toContain('tests.cases');
  });

  it('coverage を持たない古い report.json は report_invalid とし、足りない項目を示す', async () => {
    const cwd = createProject();
    const { coverage: _coverage, ...legacy } = newReportJson();
    writeRun(cwd, RUN_ID, legacy);

    const result = await run(cwd);

    expect(result).toMatchObject({ ok: false, exitCode: 2, error: { code: 'report_invalid' } });
    expect(result.error?.message).toContain('coverage');
  });

  it('coverage.unreadable を持たない古い report.json は report_invalid とし、足りない項目を示す', async () => {
    const cwd = createProject();
    const { unreadable: _unreadable, ...legacy } = newCoverage([]);
    writeRun(cwd, RUN_ID, newReportJson({ coverage: legacy }));

    const result = await run(cwd);

    expect(result).toMatchObject({ ok: false, exitCode: 2, error: { code: 'report_invalid' } });
    expect(result.error?.message).toContain('coverage.unreadable');
  });

  it('JSON として読めない report.json は、中身の抜粋を含めずに report_invalid を返す', async () => {
    const cwd = createProject();
    writeRun(cwd, RUN_ID, '{ secret');

    const { error } = await run(cwd);

    expect(error?.code).toBe('report_invalid');
    expect(error?.message).toContain('JSON として解釈できません');
    expect(error?.message).not.toContain('secret');
  });

  it('notes のファイルが無い場合は notes_unreadable を返す', async () => {
    const result = await run(createRun(), { notes: 'missing.md' });

    expect(result).toMatchObject({ exitCode: 2, runId: RUN_ID, verdict: 'passed', markdown: null });
    expect(result.error?.code).toBe('notes_unreadable');
    expect(result.error?.message).toContain('missing.md');
  });

  it.each([
    { code: 'triage_invalid', notes: `### ${FAILED_ID}\n- 判定案: FLAKY` },
    { code: 'triage_duplicate', notes: `${NOTES}\n${NOTES}` },
    { code: 'triage_unknown_test', notes: '### QA-clients.list-H01\n- 判定案: BUG' },
  ])('notes が不正なら投稿しない場合でも $code を返す', async ({ code, notes }) => {
    const cwd = createRun({ failed: true }, notes);

    const result = await run(cwd, { notes: 'notes.md' });

    expect(result).toMatchObject({ ok: false, exitCode: 2, error: { code } });
    expect(existsSync(join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md'))).toBe(false);
  });

  it.each([
    { options: { postPr: '' }, flag: '--post-pr' },
    { options: { postPr: '0' }, flag: '--post-pr' },
    { options: { postPr: '53abc' }, flag: '--post-pr' },
    { options: { run: '../../etc' }, flag: '--run' },
    { options: { notes: '' }, flag: '--notes' },
    { options: { repo: 'app' }, flag: '--repo' },
    { options: { repo: '--web/x' }, flag: '--repo' },
    { options: { noEvidence: true }, flag: '--no-evidence は --post-pr と' },
    { options: { repo: 'example/..' }, flag: '--repo' },
  ])('$options は invalid_options とし、$flag を示す', async ({ options, flag }) => {
    const { exec, calls } = createExec();

    const result = await run(createRun(), options, exec);

    expect(result).toMatchObject({ exitCode: 2, error: { code: 'invalid_options' } });
    expect(result.error?.message).toContain(flag);
    expect(calls).toHaveLength(0);
  });

  it('--cwd がディレクトリでない場合は invalid_options を返す', async () => {
    const result = await run(join(createProject(), 'missing'));

    expect(result.error?.code).toBe('invalid_options');
    expect(result.error?.message).toContain('--cwd');
  });

  it('プレビューの qa-report.md を保存できない場合は InternalError を返す', async () => {
    const cwd = createPostableRun();
    mkdirSync(join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md'));
    const { exec, calls } = createExec();

    const result = await runQaReport(
      { cwd },
      { exec, env: {}, homeDir: DirectoryPathSchema.parse(homedir()) },
    );

    expect(result._unsafeUnwrapErr().kind).toBe('Internal');
    expect(calls).toHaveLength(0);
  });
});

describe('runQaReport の投稿', () => {
  it('PR の情報取得・祖先判定・コメント投稿の順に呼び、コメント URL を返す', async () => {
    const cwd = createPostableRun({ failed: true }, NOTES);
    const { exec, calls } = createExec();

    const result = await run(cwd, { notes: 'notes.md', postPr: '53', repo: 'example/app' }, exec);

    const markdownFile = join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md');
    const lines = calls.map(describeCall);
    expect(lines.slice(0, 3)).toEqual([
      'env GH_PAGER=cat gh pr view 53 --repo example/app --json number,url,headRefOid',
      `git --no-pager merge-base --is-ancestor ${HEAD_SHA} ${SHA}`,
      `git --no-pager log --format=%H%x09%s --no-show-signature --encoding=UTF-8 ${HEAD_SHA}..${SHA}`,
    ]);
    expect(calls.slice(3, -1).map(({ name }) => name)).toEqual([
      'git',
      'git',
      'git',
      ...EVIDENCE_COMMANDS,
    ]);
    expect(lines[3]).toContain(` rev-parse ${HEAD_SHA}^{commit} ${SHA}^{commit}`);
    expect(lines[5]).toContain(` ${HEAD_SHA} ${SHA} --`);
    expect(lines.at(-1)).toBe(
      `env GH_PAGER=cat gh pr comment 53 --repo example/app --body-file ${markdownFile}`,
    );
    expect([...calls.slice(0, 8), ...calls.slice(-1)].map((call) => call.cwd)).toEqual(
      Array.from({ length: 9 }, () => cwd),
    );
    expect(result).toMatchObject({ ok: true, posted: { pr: 53, url: COMMENT_URL } });
    expect(result.markdown).toContain(`| 対象 PR | #53（head \`${HEAD_SHA}\`） |`);
    expect(readFileSync(markdownFile, 'utf8')).toBe(result.markdown);
  });

  it('相対パスの cwd でも、gh と git に絶対パスを渡し、保存した qa-report.md を投稿する', async () => {
    const cwd = createPostableRun({ failed: true }, NOTES);
    const { exec, calls } = createExec();

    const result = await run(
      relative(process.cwd(), cwd),
      { notes: 'notes.md', postPr: '53' },
      exec,
    );

    const markdownPath = `.keel/qa-runs/${RUN_ID}/qa-report.md`;
    expect(calls.every((call) => isAbsolute(call.cwd))).toBe(true);
    expect([...calls.slice(0, 3), ...calls.slice(-1)].map((call) => call.cwd)).toEqual([
      cwd,
      cwd,
      cwd,
      cwd,
    ]);
    expect(calls.at(-1)?.args.slice(-2)).toEqual(['--body-file', join(cwd, markdownPath)]);
    expect(result).toMatchObject({ ok: true, markdownPath, posted: { pr: 53 } });
    expect(readFileSync(join(cwd, markdownPath), 'utf8')).toBe(result.markdown);
  });

  it('PR head より先のコミットを古い順にコメントへ載せる', async () => {
    const { markdown } = await run(createPostableRun(), { postPr: '53' });

    expect(markdown).toContain('PR head より **2 コミット先**を検証');
    expect(markdown).toContain('> - `4444444` qa\\: 1 つ目\t続き\n> - `1111111` fix\\: 2 つ目\n');
  });

  it('スイートのテスト以外も変わっていれば、変わったファイルをコメントに載せる', async () => {
    const { exec } = createExec({
      'diff-tree': { stdout: newRawDiff('e2e/qa/a.qa.spec.ts', 'apps/api/src/index.ts') },
    });

    const { markdown } = await run(createPostableRun(), { postPr: '53' }, exec);

    expect(markdown).toContain('（`e2e/qa/`）のテスト以外も変わっています（1 件）');
    expect(markdown).toContain('> - `apps/api/src/index.ts`');
    expect(markdown).not.toContain('a.qa.spec.ts`');
  });

  it('スイートだけが変わっていれば、変わったファイルを載せない', async () => {
    const { markdown } = await run(createPostableRun(), { postPr: '53' });

    expect(markdown).not.toContain('のテスト以外も変わっています');
  });

  it.each([
    { label: '差が無い', stdout: '', expected: 'なし（PR head そのものを検証）' },
    { label: '件名が空', stdout: SHA, expected: 'PR head より **1 コミット先**を検証' },
  ])('git log の出力で $label 場合も投稿できる', async ({ stdout, expected }) => {
    const { exec } = createExec({ 'log --format': { stdout } });

    const result = await run(createPostableRun(), { postPr: '53' }, exec);

    expect(result.ok).toBe(true);
    expect(result.markdown).toContain(expected);
  });

  const SIGNATURE_HEADER = [
    'gpgsig -----BEGIN PGP SIGNATURE-----',
    ' ',
    ' dGVzdA==',
    ' -----END PGP SIGNATURE-----',
  ].join('\n');

  it.each([
    { label: '既定の設定', config: [] },
    { label: '署名の検証結果を表示する設定', config: ['log.showSignature', 'true'] },
    { label: 'ログを UTF-8 以外で出力する設定', config: ['i18n.logOutputEncoding', 'Shift_JIS'] },
  ])(
    '実際の git リポジトリで、$label でも祖先の判定とコミットの列挙が成り立つ',
    async ({ config }) => {
      const { cwd, runGit, commit, withRealGit } = createRepository();
      const sign = (sha: string): string =>
        runGit({
          args: ['hash-object', '-t', 'commit', '-w', '--stdin'],
          input: runGit({ args: ['cat-file', 'commit', sha] }).replace(
            '\n\n',
            `\n${SIGNATURE_HEADER}\n\n`,
          ),
        }).trim();
      const verifier = join(createProject(), 'gpg');
      writeFileSync(verifier, '#!/bin/sh\necho "gpg: Good signature" >&2\n', { mode: 0o755 });
      runGit({ args: ['config', 'gpg.program', verifier] });
      if (config.length > 0) {
        runGit({ args: ['config', ...config] });
      }
      const head = commit('feat: PR の head');
      const first = commit('qa: 1 つ目');
      const sha = sign(commit('fix: 2 つ目'));
      const report = newReportJson({ sha });
      writeRun(cwd, RUN_ID, report);
      moveRunToStore(cwd, report);
      const fake = createExec({
        'gh pr view': {
          stdout: JSON.stringify({
            number: 53,
            url: 'https://github.com/example/app/pull/53',
            headRefOid: head,
          }),
        },
      });

      const result = await run(cwd, { postPr: '53' }, withRealGit(fake.exec));

      expect(result.error).toBeNull();
      expect(result.markdown).toContain(
        `> - \`${first.slice(0, 7)}\` qa\\: 1 つ目\n> - \`${sha.slice(0, 7)}\` fix\\: 2 つ目\n`,
      );
      expect(result.markdown).not.toContain('feat: PR の head');
    },
  );

  it.each([
    {
      label: 'git replace',
      hide: ({ runGit }: ReturnType<typeof createRepository>, sha: string, head: string): void => {
        runGit({ args: ['replace', '--graft', sha, head] });
      },
    },
    {
      label: '置き換えを見ない設定がホームにあるときの git replace',
      hide: ({ runGit }: ReturnType<typeof createRepository>, sha: string, head: string): void => {
        runGit({ args: ['replace', '--graft', sha, head] });
        const home = createProject();
        writeFileSync(join(home, '.gitconfig'), '[core]\n\tuseReplaceRefs = false\n');
        vi.stubEnv('HOME', home);
      },
    },
    {
      label: 'grafts',
      hide: ({ cwd }: ReturnType<typeof createRepository>, sha: string, head: string): void => {
        writeFileSync(join(cwd, '.git', 'info', 'grafts'), `${sha} ${head}\n`);
      },
    },
  ])(
    '実際の git リポジトリで、$label が PR の head を祖先に見せていても、含んでいなければ投稿しない',
    async ({ hide }) => {
      const repository = createRepository();
      const { cwd, runGit, commit, withRealGit } = repository;
      const base = commit('土台');
      const head = commit('feat: PR の head');
      runGit({ args: ['checkout', '--quiet', '--detach', base] });
      const sha = commit('fix: 別の枝');
      hide(repository, sha, head);
      const report = newReportJson({ sha });
      writeRun(cwd, RUN_ID, report);
      moveRunToStore(cwd, report);
      const fake = createExec({
        'gh pr view': {
          stdout: JSON.stringify({
            number: 53,
            url: 'https://github.com/example/app/pull/53',
            headRefOid: head,
          }),
        },
      });

      const result = await run(cwd, { postPr: '53' }, withRealGit(fake.exec));

      expect(runGit({ args: ['merge-base', head, sha] }).trim()).toBe(head);
      expect(result).toMatchObject({
        ok: false,
        exitCode: 2,
        markdown: null,
        posted: null,
        error: { code: 'pr_head_not_tested' },
      });
      [head, sha, 'git replace', 'grafts', '--qa-sha'].forEach((text) => {
        expect(result.error?.message).toContain(text);
      });
      expect(fake.calls.map(({ name }) => name)).toEqual(['gh pr view']);
    },
  );

  it.each([
    {
      code: 'git_unavailable',
      outputs: { 'rev-parse': { exitCode: 127 } },
      advice: 'git を実行できる',
      fetches: false,
    },
    {
      code: 'commits_not_comparable',
      outputs: { 'rev-parse': { exitCode: 128 } },
      advice: 'git fetch',
      fetches: true,
    },
    {
      code: 'diff_unavailable',
      outputs: { 'diff-tree': { exitCode: 128 } },
      advice: 'git fetch',
      fetches: true,
    },
    {
      code: 'diff_malformed',
      outputs: { 'diff-tree': { stdout: 'broken' } },
      advice: 'git を新しくして',
      fetches: false,
    },
  ])(
    '差分を $code で調べられないときは、理由に合う直し方を出す',
    async ({ code, outputs, advice, fetches }) => {
      const { exec } = createExec(outputs);

      const { error } = await run(createPostableRun(), { postPr: '53' }, exec);

      expect(error?.code).toBe('pr_lookup_failed');
      expect(error?.message).toContain(code);
      expect(error?.message).toContain(advice);
      expect(error?.message.includes('git fetch')).toBe(fetches);
    },
  );

  it('GitHub の認証情報と gh の設定の場所は gh にだけ環境変数名で引き継ぎ、git には渡さない', async () => {
    const { exec, calls } = createExec();

    await run(createPostableRun(), { postPr: '53' }, exec);

    const githubEnv = [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_ENTERPRISE_TOKEN',
      'GITHUB_ENTERPRISE_TOKEN',
      'GH_HOST',
      'GH_CONFIG_DIR',
      'XDG_CONFIG_HOME',
    ];
    expect(calls.map((call) => ({ name: call.name, passEnv: call.passEnv }))).toEqual([
      { name: 'gh pr view', passEnv: githubEnv },
      { name: 'git merge-base', passEnv: undefined },
      { name: 'git log', passEnv: undefined },
      { name: 'git', passEnv: undefined },
      { name: 'git', passEnv: undefined },
      { name: 'git', passEnv: undefined },
      ...EVIDENCE_COMMANDS.map((name) => ({ name, passEnv: githubEnv })),
      { name: 'gh pr comment', passEnv: githubEnv },
    ]);
    expect(calls.map(describeCall).join('\n')).not.toMatch(/TOKEN|GH_CONFIG_DIR|XDG_CONFIG_HOME/);
    expect(
      calls.map(({ name, args }) => ({ name, host: args.filter((arg) => /GH_HOST/.test(arg)) })),
    ).toEqual([
      { name: 'gh pr view', host: [] },
      { name: 'git merge-base', host: [] },
      { name: 'git log', host: [] },
      { name: 'git', host: [] },
      { name: 'git', host: [] },
      { name: 'git', host: [] },
      ...EVIDENCE_COMMANDS.map((name) => ({ name, host: ['GH_HOST=github.com'] })),
      { name: 'gh pr comment', host: [] },
    ]);
  });

  it('--repo を省略すると gh pr にリポジトリを渡さず、証跡は PR の URL のリポジトリに上げる', async () => {
    const { exec, calls } = createExec();

    await run(createPostableRun(), { postPr: '53' }, exec);

    const withRepository = calls.filter((call) => describeCall(call).includes('--repo'));
    expect(new Set(withRepository.map(({ name }) => name))).toEqual(
      new Set(['gh release view', 'gh release create', 'gh release upload']),
    );
    expect(withRepository.every((call) => describeCall(call).includes('--repo example/app'))).toBe(
      true,
    );
  });

  it('投稿する時点で qa-report.md は保存済みである', async () => {
    const cwd = createPostableRun();
    const markdownFile = join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md');
    const { exec } = createExec();
    const savedAtComment: boolean[] = [];

    await run(cwd, { postPr: '53' }, (params) => {
      if (params.args.some((arg) => arg === 'comment')) {
        savedAtComment.push(existsSync(markdownFile));
      }
      return exec(params);
    });

    expect(savedAtComment).toEqual([true]);
  });

  it('ガード違反の実行も投稿できる', async () => {
    const cwd = createPostableRun({ category: 'guard_violation', exitCode: 6 });

    expect(await run(cwd, { postPr: '53' })).toMatchObject({
      ok: true,
      verdict: 'guard_violation',
      posted: { pr: 53 },
    });
  });

  it.each([
    { code: 'run_not_reportable', params: { category: 'infra_error', exitCode: 3 } },
    { code: 'run_not_reportable', params: { category: 'interrupted', exitCode: 130 } },
    { code: 'run_dirty', params: { dirty: true } },
    { code: 'run_dirty', params: { sha: null } },
    { code: 'run_dirty', params: { sha: 'HEAD' } },
    { code: 'run_dirty', params: { sha: 'main' } },
    { code: 'run_dirty', params: { sha: '--all' } },
    { code: 'run_dirty', params: { sha: SHA.slice(0, 7) } },
    { code: 'qa_sha_required', params: { qaSha: null } },
    { code: 'triage_missing', params: { failed: true } },
    { code: 'coverage_incomplete', params: { coverage: newCoverage([OBLIGATION_ID]) } },
    { code: 'coverage_incomplete', params: { coverage: UNAVAILABLE } },
    { code: 'coverage_incomplete', params: { coverage: newCoverage([], UNREADABLE) } },
  ])('$params は $code とし、gh も git も呼ばない', async ({ code, params }) => {
    const { exec, calls } = createExec();

    const result = await run(createPostableRun(params), { postPr: '53' }, exec);

    expect(result).toMatchObject({
      ok: false,
      exitCode: 2,
      runId: RUN_ID,
      markdown: null,
      posted: null,
      error: { code },
    });
    expect(calls).toHaveLength(0);
  });

  it('PR の head が QA 実行コミットの祖先でなければ pr_head_not_tested とし投稿しない', async () => {
    const { exec, calls } = createExec({ 'merge-base': { exitCode: 1 } });

    const result = await run(createPostableRun(), { postPr: '53' }, exec);

    expect(result).toMatchObject({ exitCode: 2, error: { code: 'pr_head_not_tested' } });
    expect(result.error?.message).toContain(HEAD_SHA);
    expect(result.error?.message).toContain(SHA);
    expect(calls).toHaveLength(2);
  });

  it.each([
    {
      label: 'gh pr view の失敗',
      outputs: { 'gh pr view': { exitCode: 1, stderr: 'no pull requests' } },
      fragment: 'no pull requests',
      callCount: 1,
    },
    {
      label: 'gh pr view の想定外の出力',
      outputs: { 'gh pr view': { stdout: '{}' } },
      fragment: 'gh pr view',
      callCount: 1,
    },
    ...['HEAD', '--all', HEAD_SHA.slice(0, 7)].map((headRefOid) => ({
      label: `headRefOid が ${headRefOid} の gh pr view`,
      outputs: {
        'gh pr view': {
          stdout: JSON.stringify({
            number: 53,
            url: 'https://github.com/example/app/pull/53',
            headRefOid,
          }),
        },
      },
      fragment: 'gh pr view',
      callCount: 1,
    })),
    {
      label: '祖先判定そのものの失敗',
      outputs: { 'merge-base': { exitCode: 128, stderr: 'Not a valid commit name' } },
      fragment: 'git fetch',
      callCount: 2,
    },
    {
      label: 'git log の失敗',
      outputs: { 'log --format': { exitCode: 128, stderr: 'bad revision' } },
      fragment: 'bad revision',
      callCount: 3,
    },
    {
      label: 'git log の想定外の出力',
      outputs: { 'log --format': { stdout: 'not a commit' } },
      fragment: 'git log',
      callCount: 3,
    },
    {
      label: '別のコミットを指す ID の答え',
      outputs: { 'rev-parse': { stdout: `${AHEAD_SHA}\n${SHA}` } },
      fragment: 'commits_not_comparable',
      callCount: 4,
    },
    {
      label: '差分の取得の失敗',
      outputs: { 'diff-tree': { exitCode: 128 } },
      fragment: 'diff_unavailable',
      callCount: 6,
    },
    {
      label: '差分の想定外の出力',
      outputs: { 'diff-tree': { stdout: 'broken' } },
      fragment: 'diff_malformed',
      callCount: 6,
    },
  ])(
    '$label は pr_lookup_failed と終了コード 3 とし投稿しない',
    async ({ outputs, fragment, callCount }) => {
      const { exec, calls } = createExec(outputs);

      const result = await run(createPostableRun(), { postPr: '53' }, exec);

      expect(result).toMatchObject({ exitCode: 3, error: { code: 'pr_lookup_failed' } });
      expect(result.error?.message).toContain(fragment);
      expect(calls).toHaveLength(callCount);
    },
  );

  it.each([
    { label: '投稿の失敗', output: { exitCode: 1, stderr: 'HTTP 403' }, fragment: 'HTTP 403' },
    { label: 'コメント URL の無い出力', output: { stdout: 'done' }, fragment: '投稿済み' },
  ])(
    '$label は post_failed と終了コード 3 とし、保存した Markdown は結果に残す',
    async ({ output, fragment }) => {
      const cwd = createPostableRun();
      const { exec } = createExec({ 'gh pr comment': output });

      const result = await run(cwd, { postPr: '53' }, exec);

      expect(result).toMatchObject({
        ok: false,
        exitCode: 3,
        verdict: 'passed',
        markdownPath: `.keel/qa-runs/${RUN_ID}/qa-report.md`,
        posted: null,
        error: { code: 'post_failed' },
      });
      expect(result.error?.message).toContain(fragment);
      expect(result.markdown).toContain('## keel QA — ✅ 合格');
    },
  );

  it('外部コマンドを起動できない場合は pr_lookup_failed と終了コード 3 を返す', async () => {
    const result = await run(createPostableRun(), { postPr: '53' }, () =>
      errAsync(newInternalError(new Error('spawn failed'))),
    );

    expect(result).toMatchObject({ exitCode: 3, error: { code: 'pr_lookup_failed' } });
    expect(result.error?.message).toContain('spawn failed');
  });
});

describe('runQaReport の印', () => {
  const GUARD_VIOLATION = { category: 'guard_violation', exitCode: 6 };

  const post = async (
    params: ReportParams,
    options: Partial<QaReportOptionsInput> = {},
    outputs: FakeOutputs = {},
  ) => {
    const github = createFakeGitHub();
    const { exec } = createExec(outputs, github);
    const bodies: string[] = [];
    const cwd = createPostableRun(params, params.failed === true ? NOTES : '');
    const result = await run(cwd, { notes: 'notes.md', postPr: '53', ...options }, (call) => {
      if (call.name === 'gh pr comment') {
        bodies.push(readFileSync(call.args.at(-1) ?? '', 'utf8'));
      }
      return exec(call);
    });
    const [body = ''] = bodies;
    return { result, github, body, mark: parseQaMark(QaCommentBodySchema.parse(body)) };
  };

  it.each([
    { params: {}, verdict: 'passed', firstFailRunId: null },
    { params: { failed: true }, verdict: 'failed', firstFailRunId: RUN_ID },
    { params: GUARD_VIOLATION, verdict: 'guard_violation', firstFailRunId: null },
  ])(
    '$verdict のコメントの 1 行目は、上げた証跡との照合を通る',
    async ({ params, verdict, firstFailRunId }) => {
      const { result, github, body, mark } = await post(params);

      const archive = github.uploads.get(EVIDENCE_NAME) ?? new Uint8Array();
      const value = mark._unsafeUnwrap();
      expect(value).toMatchObject({
        runId: RUN_ID,
        testedSha: SHA,
        qaSha: QA_SHA,
        pr: 53,
        prHeadSha: HEAD_SHA,
        unverifiedDelta: 'suite',
        verdict,
        attempts: 1,
        flaky: 0,
        firstFailRunId,
      });
      expect(checkQaEvidence({ mark: value, archive })._unsafeUnwrap().facts.verdict).toBe(verdict);
      expect(result.evidence).toMatchObject({ sha256: value.evidence });
      expect(result.mark).toBe(body.split('\n')[0]);
    },
  );

  it.each([
    { params: { failed: true }, verdict: 'failed', firstFailRunId: RUN_ID },
    { params: GUARD_VIOLATION, verdict: 'guard_violation', firstFailRunId: null },
  ])(
    '--no-evidence の $verdict は、証跡なしの印にする',
    async ({ params, verdict, firstFailRunId }) => {
      const { result, body, mark } = await post(params, { noEvidence: true });

      expect(mark._unsafeUnwrap()).toMatchObject({
        runId: RUN_ID,
        testedSha: SHA,
        qaSha: QA_SHA,
        pr: 53,
        prHeadSha: HEAD_SHA,
        unverifiedDelta: 'suite',
        verdict,
        firstFailRunId,
        evidence: null,
        dropped: 0,
      });
      expect(result.mark).toBe(body.split('\n')[0]);
    },
  );

  const DELTAS = [
    { delta: 'none', prHeadSha: SHA, outputs: {} },
    {
      delta: 'other',
      prHeadSha: HEAD_SHA,
      outputs: { 'diff-tree': { stdout: newRawDiff('apps/api/src/index.ts') } },
    },
  ];

  it.each([
    ...DELTAS.map((row) => ({ ...row, noEvidence: false })),
    ...DELTAS.map((row) => ({ ...row, noEvidence: true })),
  ])(
    'PR の head との差が $delta なら、印にもそう書く（noEvidence: $noEvidence）',
    async ({ delta, prHeadSha, outputs, noEvidence }) => {
      const view = JSON.stringify({
        number: 53,
        url: 'https://github.com/example/app/pull/53',
        headRefOid: prHeadSha,
      });

      const { mark } = await post(
        { failed: true },
        { noEvidence },
        { 'gh pr view': { stdout: view }, ...outputs },
      );

      expect(mark._unsafeUnwrap()).toMatchObject({ unverifiedDelta: delta, prHeadSha });
    },
  );

  const UNMARKABLE_PULL_REQUEST = {
    'gh pr view': {
      stdout: JSON.stringify({
        number: 2 ** 53,
        url: 'https://github.com/example/app/pull/53',
        headRefOid: HEAD_SHA,
      }),
    },
  };
  const MISCOUNTED = { failed: true, coverage: { ...newCoverage([]), total: 9 } };

  it.each([
    { label: '報告の件数が合わない', params: MISCOUNTED, noEvidence: false, outputs: {} },
    { label: '報告の件数が合わない', params: MISCOUNTED, noEvidence: true, outputs: {} },
    {
      label: 'PR の番号を印に書けない',
      params: { failed: true },
      noEvidence: false,
      outputs: UNMARKABLE_PULL_REQUEST,
    },
    {
      label: 'PR の番号を印に書けない',
      params: { failed: true },
      noEvidence: true,
      outputs: UNMARKABLE_PULL_REQUEST,
    },
  ])(
    '$label（noEvidence: $noEvidence）なら、何も上げずに evidence_invalid とし、コメントしない',
    async ({ params, noEvidence, outputs }) => {
      const { result, github, body } = await post(params, { noEvidence }, outputs);

      expect(result).toMatchObject({
        ok: false,
        exitCode: 2,
        markdown: null,
        posted: null,
        error: { code: 'evidence_invalid' },
        evidence: null,
        mark: null,
      });
      expect(body).toBe('');
      expect(github.uploads.size).toBe(0);
      expect(github.listCommands()).not.toContain('release create');
      expect(github.listCommands()).not.toContain('release upload');
    },
  );

  it.each([
    { item: 'pr', params: { failed: true }, noEvidence: false, outputs: UNMARKABLE_PULL_REQUEST },
    { item: 'pr', params: { failed: true }, noEvidence: true, outputs: UNMARKABLE_PULL_REQUEST },
    { item: 'verdict', params: MISCOUNTED, noEvidence: true, outputs: {} },
  ])(
    '印の $item を作れなければ、その項目の名前と直し方を、失敗の文面に出す（noEvidence: $noEvidence）',
    async ({ item, params, noEvidence, outputs }) => {
      const { result } = await post(params, { noEvidence }, outputs);

      expect(result.error?.message).toContain(`（mark_malformed: ${item}）`);
      expect(result.error?.message).toContain('--qa-sha');
    },
  );

  it('コメントに失敗したら、書いた本文と同じ印を返し、その前に止まれば null を返す', async () => {
    const failed = await post({}, {}, { 'gh pr comment': { exitCode: 1 } });
    const stopped = await post({}, {}, { 'gh pr view': { exitCode: 1 } });

    expect(failed.result).toMatchObject({ error: { code: 'post_failed' } });
    expect(failed.result.mark).toBe(failed.body.split('\n')[0]);
    expect(stopped.result).toMatchObject({ error: { code: 'pr_lookup_failed' }, mark: null });
  });
});

describe('runQaReport の証跡', () => {
  const EVIDENCE_URL = `https://github.com/example/app/releases/download/${EVIDENCE_TAG}/${EVIDENCE_NAME}`;

  const evidencePathOf = (cwd: string): string =>
    join(cwd, '.keel', 'qa-runs', RUN_ID, 'evidence', 'full', EVIDENCE_NAME);

  const listCalls = (calls: readonly ExecParams[], name: string): readonly ExecParams[] =>
    calls.filter((call) => call.name === name);

  it('上げて確かめた証跡へのリンクを本文に書き、JSON にも同じ証跡を出す', async () => {
    const cwd = createPostableRun();

    const result = await run(cwd, { postPr: '53' });

    const content = readFileSync(evidencePathOf(cwd));
    expect(result.evidence).toEqual({
      status: 'published',
      method: 'uploaded',
      kind: 'full',
      tag: EVIDENCE_TAG,
      assetName: EVIDENCE_NAME,
      url: EVIDENCE_URL,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
      dropped: [],
    });
    expect(result.markdown).toContain(`(<${EVIDENCE_URL}>)`);
    expect(result.markdown).toContain('| 証跡 |');
  });

  it('証跡に入れなかったものを、本文と JSON に出す', async () => {
    const cwd = createPostableRun();
    const log = join(cwd, '.keel', 'qa-runs', RUN_ID, 'web.log');
    writeFileSync(log, '');
    truncateSync(log, 20_000_000);

    const result = await run(cwd, { postPr: '53' });

    expect(result.evidence).toMatchObject({ dropped: [{ reason: 'too_large' }] });
    expect(result.markdown).toContain('証跡に入れなかったもの: 1 件');
  });

  it('プレビューでは証跡を作らず、JSON の evidence を null にする', async () => {
    const cwd = createPostableRun();

    const result = await run(cwd);

    expect(result.evidence).toBeNull();
    expect(result.markdown).not.toContain('| 証跡 |');
    expect(existsSync(join(cwd, '.keel', 'qa-runs', RUN_ID, 'evidence'))).toBe(false);
  });

  it.each([
    {
      label: '公開の設定を読めない',
      github: { setting: '{' },
      expected: { exitCode: 3, code: 'evidence_failed' },
      last: 'gh api',
    },
    {
      label: '公開範囲を調べられない',
      github: { outputs: { 'repo view': { exitCode: 1, stderr: 'HTTP 500' } } },
      expected: { exitCode: 3, code: 'evidence_failed' },
      last: 'gh repo view',
    },
    {
      label: '公開のリポジトリで設定が無い',
      github: { visibility: 'PUBLIC' },
      expected: { exitCode: 2, code: 'evidence_withheld' },
      last: 'gh repo view',
    },
    {
      label: 'アップロードに失敗した',
      github: { outputs: { 'release upload': { exitCode: 1, stderr: 'HTTP 500' } } },
      expected: { exitCode: 3, code: 'evidence_failed' },
      last: 'gh release view',
    },
    {
      label: '上がったものを確かめられない',
      github: { store: () => [] },
      expected: { exitCode: 3, code: 'evidence_failed' },
      last: 'gh release view',
    },
  ])('$labelときは、コメントせずに止まる', async ({ github, expected, last }) => {
    const { exec, calls } = createExec({}, createFakeGitHub(github));

    const result = await run(createPostableRun(), { postPr: '53' }, exec);

    expect(result).toMatchObject({
      ok: false,
      exitCode: expected.exitCode,
      verdict: 'passed',
      markdown: null,
      posted: null,
      evidence: null,
      mark: null,
      error: { code: expected.code },
      attemptHistory: { status: 'evaluated' },
    });
    expect(calls.at(-1)?.name).toBe(last);
    expect(listCalls(calls, 'gh pr comment')).toHaveLength(0);
  });

  it('置いてあるまとめが壊れていれば evidence_invalid とし、上げずコメントもしない', async () => {
    const cwd = createPostableRun();
    mkdirSync(dirname(evidencePathOf(cwd)), { recursive: true });
    writeFileSync(evidencePathOf(cwd), 'broken');
    const { exec, calls } = createExec();

    const result = await run(cwd, { postPr: '53' }, exec);

    expect(result).toMatchObject({
      exitCode: 2,
      evidence: null,
      error: { code: 'evidence_invalid' },
    });
    expect(calls.at(-1)?.name).toBe('gh repo view');
  });

  it('コメントだけ失敗したときは上げた証跡を出し、やり直しでは上げ直さずにコメントする', async () => {
    const cwd = createPostableRun();
    const github = createFakeGitHub();
    const failing = createExec({ 'gh pr comment': { exitCode: 1 } }, github);
    const retrying = createExec({}, github);

    const failed = await run(cwd, { postPr: '53' }, failing.exec);
    const retried = await run(cwd, { postPr: '53' }, retrying.exec);

    expect(failed).toMatchObject({
      error: { code: 'post_failed' },
      evidence: { status: 'published', method: 'uploaded' },
    });
    expect(retried).toMatchObject({ ok: true, posted: { pr: 53 }, evidence: { method: 'reused' } });
    expect(listCalls(retrying.calls, 'gh release upload')).toHaveLength(0);
    expect(listCalls(retrying.calls, 'gh pr comment')).toHaveLength(1);
    expect(retried.markdown).toBe(failed.markdown);
  });

  it('投稿に失敗した結果の試行は、上げたまとめの中の履歴から出す', async () => {
    const cwd = createPostableRun();
    const store = dirname(realpathSync(join(cwd, '.keel', 'qa-runs', RUN_ID)));
    const { exec } = createExec({ 'gh pr comment': { exitCode: 1 } });
    const first = await run(cwd, { postPr: '53' }, exec);
    mkdirSync(join(store, OLDER_RUN_ID));

    const second = await run(cwd, { run: RUN_ID, postPr: '53' }, exec);

    expect(second).toMatchObject({
      error: { code: 'post_failed' },
      evidence: { method: 'reused' },
      attemptHistory: { status: 'evaluated', brokenRuns: [] },
    });
    expect(second.attemptHistory).toEqual(first.attemptHistory);
  });

  it('上げた後に本文を保存できなければ、証跡の控えを出してコメントせず、やり直しでは上げ直さない', async () => {
    const cwd = createPostableRun();
    const markdownFile = join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md');
    mkdirSync(markdownFile);
    const github = createFakeGitHub();
    const failing = createExec({}, github);
    const retrying = createExec({}, github);

    const failed = await run(cwd, { postPr: '53' }, failing.exec);
    rmSync(markdownFile, { recursive: true });
    const retried = await run(cwd, { postPr: '53' }, retrying.exec);

    expect(failed).toMatchObject({
      ok: false,
      exitCode: 3,
      verdict: 'passed',
      markdown: null,
      markdownPath: null,
      posted: null,
      error: { code: 'post_failed', message: expect.stringContaining('証跡は上げてあります') },
      evidence: { status: 'published', method: 'uploaded', url: EVIDENCE_URL },
      attemptHistory: { status: 'evaluated' },
      mark: null,
    });
    expect(failed.error?.message).toContain('EISDIR');
    expect(failed.error?.message).not.toContain(cwd);
    expect(listCalls(failing.calls, 'gh pr comment')).toHaveLength(0);
    expect(retried).toMatchObject({ ok: true, posted: { pr: 53 }, evidence: { method: 'reused' } });
    expect(listCalls(retrying.calls, 'gh release upload')).toHaveLength(0);
    expect(listCalls(retrying.calls, 'gh pr comment')).toHaveLength(1);
  });

  it('プロジェクトとホームの絶対パスを、上げる証跡に残さない', async () => {
    const cwd = createPostableRun();
    writeFileSync(
      join(cwd, '.keel', 'qa-runs', RUN_ID, 'api.log'),
      `open ${cwd}/src/a.ts ${homedir()}/x`,
    );
    const github = createFakeGitHub();

    await run(cwd, { postPr: '53' }, createExec({}, github).exec);

    const uploaded = Buffer.from(github.uploads.get(EVIDENCE_NAME) ?? []).toString('utf8');
    expect(uploaded).toContain('/src/a.ts');
    [cwd, homedir()].forEach((path) => {
      expect(uploaded).not.toContain(path);
    });
  });

  it('伏せていない判定案・対象・報告は、投稿する本文の材料の型に入らない', () => {
    expectTypeOf<QaTriageNotes>().not.toExtend<QaPostContent['notes']>();
    expectTypeOf<QaReportTarget>().not.toExtend<QaPostContent['target']>();
    expectTypeOf<QaRunReport>().not.toExtend<QaPostContent['report']>();
    expectTypeOf<QaDelta>().not.toExtend<QaPostContent['delta']>();
    expectTypeOf<{
      readonly kind: 'other';
      readonly reason: 'not_descendant';
    }>().not.toExtend<QaPostContent['delta']>();
  });

  it.each([
    {
      label: '--notes の所見',
      params: { failed: true },
      notes: `接続先は ${SECRET} で確認\n\n${NOTES}`,
      kept: 'で確認',
    },
    {
      label: '--notes の失敗の判定案',
      params: { failed: true },
      notes: `${NOTES}- 手順: ${SECRET} を送る\n`,
      kept: 'を送る',
    },
    {
      label: '--notes の未実施の申告',
      params: { coverage: newCoverage([OBLIGATION_ID]) },
      notes: `${WAIVER}- 補足: ${SECRET} が要る\n`,
      kept: 'が要る',
    },
    {
      label: 'PR の head より先のコミットの件名',
      params: {},
      notes: '',
      outputs: { 'log --format': { stdout: `${SHA}\tfix: ${SECRET} を消す` } },
      kept: 'を消す',
    },
    {
      label: 'スイートの外で変わったファイルの名前',
      params: {},
      notes: '',
      outputs: {
        'diff-tree': { stdout: newRawDiff(`apps/${SECRET}/a.ts`, `apps/${SECRET}/b.ts`) },
      },
      kept: '/b.ts',
    },
  ])(
    '$labelにある環境変数の秘密を、投稿する本文と JSON に残さない',
    async ({ params, notes, outputs, kept }) => {
      const cwd = createPostableRun(params, notes);

      const result = await run(cwd, { notes: 'notes.md', postPr: '53' }, createExec(outputs).exec, {
        API_TOKEN: SECRET,
      });

      expect(result).toMatchObject({ ok: true, posted: { pr: 53 } });
      expect(result.markdown).toContain(kept);
      expect(JSON.stringify(result).replaceAll('\\', '')).not.toContain(SECRET);
      expect(readFileSync(join(cwd, result.markdownPath ?? ''), 'utf8')).toBe(result.markdown);
    },
  );

  it('未実施の必須ケースの ID にある秘密を伏せても、申告を本文に残す', async () => {
    const cwd = createPostableRun({ coverage: newCoverage([OBLIGATION_ID]) }, WAIVER);

    const result = await run(cwd, { notes: 'notes.md', postPr: '53' }, createExec().exec, {
      API_TOKEN: OBLIGATION_ID,
    });

    expect(result).toMatchObject({ ok: true, verdict: 'passed_with_pending' });
    expect(result.markdown).toContain('- 理由: 仕様に書かれていない');
    expect(result.markdown).not.toContain(OBLIGATION_ID);
  });

  it('環境変数の秘密を、本文にも JSON にも証跡にも残さない', async () => {
    const cwd = createPostableRun({ failed: true, message: `Error: ${SECRET} が返った` }, NOTES);

    const result = await run(cwd, { notes: 'notes.md', postPr: '53' }, createExec().exec, {
      API_TOKEN: SECRET,
    });

    expect(result).toMatchObject({ ok: true, verdict: 'failed' });
    expect(result.markdown).toContain('が返った');
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(readFileSync(evidencePathOf(cwd), 'utf8')).not.toContain(SECRET);
  });

  it('証跡で止まった文面と JSON に、プロジェクトと保存先とホームの絶対パスを出さない', async () => {
    const cwd = createPostableRun();
    const store = realpathSync(join(cwd, '.keel', 'qa-runs', RUN_ID));
    const stderr = `open ${store}/evidence: ${homedir()}/x`;
    const { exec } = createExec(
      {},
      createFakeGitHub({ outputs: { 'release upload': { exitCode: 1, stderr } } }),
    );

    const text = JSON.stringify(await run(cwd, { postPr: '53' }, exec));

    [cwd, store, homedir()].forEach((path) => {
      expect(text).not.toContain(path);
    });
  });

  it('証跡を使い回したときは、本文と JSON の試行を、まとめの中の履歴から出す', async () => {
    const cwd = createPostableRun();
    const store = dirname(realpathSync(join(cwd, '.keel', 'qa-runs', RUN_ID)));
    const { exec } = createExec();
    const first = await run(cwd, { postPr: '53' }, exec);
    mkdirSync(join(store, OLDER_RUN_ID));

    const preview = await run(cwd, { run: RUN_ID });
    const second = await run(cwd, { run: RUN_ID, postPr: '53' }, exec);

    expect(preview.attemptHistory).toMatchObject({
      brokenRuns: [{ runId: OLDER_RUN_ID, reason: 'start_missing' }],
    });
    expect(second.evidence).toMatchObject({ method: 'reused' });
    expect(second.attemptHistory).toEqual(first.attemptHistory);
    expect(second.markdown).toBe(first.markdown);
  });

  it.each([
    { label: '不合格', params: { failed: true }, notes: NOTES, verdict: 'failed' },
    {
      label: 'ガード違反',
      params: { category: 'guard_violation', exitCode: 6 },
      notes: '',
      verdict: 'guard_violation',
    },
  ])(
    '--no-evidence なら、$label を、証跡なしと書いて Release に触らず投稿する',
    async ({ params, notes, verdict }) => {
      const cwd = createPostableRun(params, notes);
      const { exec, calls, github } = createExec(
        { 'diff-tree': { stdout: newRawDiff('apps/api/src/index.ts') } },
        createFakeGitHub({ visibility: 'PUBLIC' }),
      );

      const result = await run(cwd, { notes: 'notes.md', postPr: '53', noEvidence: true }, exec);

      expect(result).toMatchObject({
        ok: true,
        verdict,
        posted: { pr: 53 },
        evidence: { status: 'omitted' },
      });
      expect(result.markdown).toContain('証跡なしで投稿しています。');
      expect(result.markdown).toContain('> - `apps/api/src/index.ts`');
      expect(github.calls).toHaveLength(0);
      expect(calls.map(({ name }) => name)).toEqual([
        'gh pr view',
        'git merge-base',
        'git log',
        'git',
        'git',
        'git',
        'gh pr comment',
      ]);
      expect(existsSync(evidencePathOf(cwd))).toBe(false);
    },
  );

  it.each([
    { label: '合格', params: {}, notes: '' },
    {
      label: '合格（要承認）',
      params: { coverage: newCoverage([OBLIGATION_ID]) },
      notes: WAIVER,
    },
  ])('--no-evidence で$labelは投稿できず、gh も git も呼ばない', async ({ params, notes }) => {
    const { exec, calls } = createExec();

    const result = await run(
      createPostableRun(params, notes),
      { notes: 'notes.md', postPr: '53', noEvidence: true },
      exec,
    );

    expect(result).toMatchObject({ exitCode: 2, error: { code: 'invalid_options' } });
    expect(result.error?.message).toContain('--no-evidence');
    expect(calls).toHaveLength(0);
  });

  it('--no-evidence でも、試行の数を確かめられなければ投稿しない', async () => {
    const { exec, calls } = createExec();

    const result = await run(
      createRun({ failed: true }, NOTES),
      { notes: 'notes.md', postPr: '53', noEvidence: true },
      exec,
    );

    expect(result.error?.code).toBe('attempts_unverifiable');
    expect(calls).toHaveLength(0);
  });

  it('--no-evidence でも、環境変数の秘密を本文と JSON に残さない', async () => {
    const cwd = createPostableRun({ failed: true, message: `Error: ${SECRET} が返った` }, NOTES);

    const result = await run(
      cwd,
      { notes: 'notes.md', postPr: '53', noEvidence: true },
      createExec().exec,
      { API_TOKEN: SECRET },
    );

    expect(result).toMatchObject({ ok: true, verdict: 'failed' });
    expect(result.markdown).toContain('が返った');
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('--no-evidence でも、--notes とコミットの件名にある環境変数の秘密を、本文と JSON に残さない', async () => {
    const cwd = createPostableRun(
      { failed: true },
      `接続先は ${SECRET} で確認\n\n${NOTES}- 手順: ${SECRET} を送る\n`,
    );
    const { exec } = createExec({
      'log --format': { stdout: `${SHA}\tfix: ${SECRET} を消す` },
    });

    const result = await run(cwd, { notes: 'notes.md', postPr: '53', noEvidence: true }, exec, {
      API_TOKEN: SECRET,
    });

    expect(result).toMatchObject({ ok: true, evidence: { status: 'omitted' } });
    ['で確認', 'を送る', 'を消す'].forEach((kept) => {
      expect(result.markdown).toContain(kept);
    });
    expect(JSON.stringify(result).replaceAll('\\', '')).not.toContain(SECRET);
  });

  it('--no-evidence で本文を保存できなければ、証跡に触れずに post_failed とし、コメントしない', async () => {
    const cwd = createPostableRun({ failed: true }, NOTES);
    mkdirSync(join(cwd, '.keel', 'qa-runs', RUN_ID, 'qa-report.md'));
    const { exec, calls } = createExec();

    const result = await run(cwd, { notes: 'notes.md', postPr: '53', noEvidence: true }, exec);

    expect(result).toMatchObject({
      exitCode: 3,
      error: { code: 'post_failed', message: expect.stringContaining('本文（qa-report.md）') },
      evidence: { status: 'omitted' },
    });
    expect(result.error?.message).not.toContain('証跡');
    expect(listCalls(calls, 'gh pr comment')).toHaveLength(0);
  });

  it.each([
    { label: '実行 ID', secret: RUN_ID, params: { failed: true }, notes: NOTES },
    { label: 'QA を実行したコミット', secret: SHA, params: { failed: true }, notes: NOTES },
    { label: 'QA_SHA', secret: QA_SHA, params: { failed: true }, notes: NOTES },
    {
      label: '合格したテストの ID',
      secret: FAILED_ID,
      params: { category: 'guard_violation', exitCode: 6 },
      notes: '',
    },
  ])(
    '--no-evidence で、秘密を伏せると $label が変わるなら、投稿しない',
    async ({ secret, params, notes }) => {
      const { exec, calls } = createExec();

      const result = await run(
        createPostableRun(params, notes),
        { notes: 'notes.md', postPr: '53', noEvidence: true },
        exec,
        { API_TOKEN: secret },
      );

      expect(result).toMatchObject({ exitCode: 2, error: { code: 'evidence_invalid' } });
      expect(listCalls(calls, 'gh pr comment')).toHaveLength(0);
    },
  );

  it('--no-evidence で、秘密を伏せるとテスト ID が変わるなら、投稿しない', async () => {
    const { exec, calls } = createExec();

    const result = await run(
      createPostableRun({ failed: true }, NOTES),
      { notes: 'notes.md', postPr: '53', noEvidence: true },
      exec,
      { API_TOKEN: FAILED_ID },
    );

    expect(result).toMatchObject({ exitCode: 2, error: { code: 'evidence_invalid' } });
    expect(result.error?.message).toContain('秘密の値');
    expect(calls.map(({ name }) => name)).not.toContain('gh pr comment');
  });

  it('証跡の無い以前の出力も読める', async () => {
    const { evidence: _evidence, ...previous } = await run(createPostableRun());

    expect(QaReportResultSchema.parse(previous)).toEqual(previous);
  });
});

describe('runQaReport の未実施の申告', () => {
  const UNTESTED = { coverage: newCoverage([OBLIGATION_ID]) };

  it('すべての未実施に申告があれば、合格（要承認）として投稿できる', async () => {
    const result = await run(createPostableRun(UNTESTED, WAIVER), {
      notes: 'notes.md',
      postPr: '53',
    });

    expect(result).toMatchObject({
      ok: true,
      verdict: 'passed_with_pending',
      posted: { pr: 53 },
    });
    expect(result.markdown).toContain('- 理由: 仕様に書かれていない');
  });

  it('申告の無い未実施の件数と先頭 5 件の id を示して投稿を止める', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map(
      (name) => `role_deny:DELETE /api/${name}:viewer`,
    );
    const cwd = createPostableRun({ coverage: newCoverage([OBLIGATION_ID, ...ids]) }, WAIVER);

    const result = await run(cwd, { notes: 'notes.md', postPr: '53' });

    expect(result.error?.code).toBe('coverage_incomplete');
    expect(result.error?.message).toContain('6 件');
    expect(result.error?.message).toContain(ids.slice(0, 5).join(', '));
    expect(result.error?.message).not.toContain('/api/f');
    expect(result.error?.message).not.toContain(OBLIGATION_ID);
  });

  it('未実施にすべて申告があっても、観測を読めないテストがあれば件数と理由を示して投稿を止める', async () => {
    const cwd = createPostableRun({ coverage: newCoverage([OBLIGATION_ID], UNREADABLE) }, WAIVER);

    const result = await run(cwd, { notes: 'notes.md', postPr: '53' });

    expect(result.error?.code).toBe('coverage_incomplete');
    expect(result.error?.message).toContain('2 件');
    expect(result.error?.message).toContain('QA-clients.list-R09（invalid_json）');
    expect(result.error?.message).toContain('a.spec.ts:9:規約外の題名（schema_mismatch）');
  });

  it('必須ケースが 0 件でも投稿は止めず、判定見出しで示す', async () => {
    const coverage = { ...newCoverage([]), total: 0, covered: [] };

    const result = await run(createPostableRun({ coverage }), { postPr: '53' });

    expect(result).toMatchObject({
      ok: true,
      verdict: 'passed_with_pending',
      posted: { pr: 53 },
    });
    expect(result.markdown).toContain('権限マトリクス必須 0 件');
  });

  it('網羅を判定できなかった場合は理由とメッセージを示して投稿を止める', async () => {
    const result = await run(createPostableRun({ coverage: UNAVAILABLE }), { postPr: '53' });

    expect(result.error?.code).toBe('coverage_incomplete');
    expect(result.error?.message).toContain('featuremap_unavailable');
    expect(result.error?.message).toContain('Feature Map を抽出できません');
  });

  it.each([
    { label: 'テスト失敗', params: { failed: true, ...UNTESTED }, notes: NOTES },
    {
      label: '観測を読めないテストのある失敗',
      params: { failed: true, coverage: newCoverage([], UNREADABLE) },
      notes: NOTES,
    },
    {
      label: 'ガード違反',
      params: { category: 'guard_violation', exitCode: 6, coverage: UNAVAILABLE },
      notes: '',
    },
  ])('$label の報告は、未実施が残っていても投稿できる', async ({ params, notes }) => {
    const result = await run(createPostableRun(params, notes), { notes: 'notes.md', postPr: '53' });

    expect(result).toMatchObject({ ok: true, posted: { pr: 53 } });
  });

  it('プレビューでは、申告の無い未実施があっても描画する', async () => {
    const result = await run(createRun(UNTESTED));

    expect(result).toMatchObject({ ok: true, verdict: 'passed_with_pending' });
    expect(result.markdown).toContain('（未記入）');
  });

  it.each([{}, { postPr: '53' }])(
    '未実施ではない id の申告は、オプション %o によらず triage_unknown_obligation とする',
    async (options) => {
      const { exec, calls } = createExec();

      const result = await run(
        createPostableRun({}, WAIVER),
        { notes: 'notes.md', ...options },
        exec,
      );

      expect(result).toMatchObject({
        ok: false,
        exitCode: 2,
        error: { code: 'triage_unknown_obligation' },
      });
      expect(result.error?.message).toContain(OBLIGATION_ID);
      expect(calls).toHaveLength(0);
    },
  );

  it('網羅を判定できなかった実行では申告を照合しない', async () => {
    const cwd = createRun({ coverage: UNAVAILABLE }, WAIVER);

    expect((await run(cwd, { notes: 'notes.md' })).ok).toBe(true);
  });
});

describe('runQaReport のやり直しの履歴', () => {
  const WARNING = '同じコミットで QA の結果が変わっています。';
  const HEADING = '### 同じ案件・同じコミットでの QA のやり直し';
  const UNCOUNTED = '> 同じコミットでのやり直しは数えていません: ';
  const OTHER_SHA = '5555555555555555555555555555555555555555';
  const NO_RUNS = { otherProject: 0, partial: 0, withoutQaSha: 0, dirty: 0, stoppedBeforeTest: 0 };

  type StoredRunParams = ReportParams & { readonly spec?: string; readonly startSha?: string };

  type Workspace = { readonly cwd: string; readonly runsDir: string };

  const createWorkspace = (): Workspace => ({
    cwd: createProject(),
    runsDir: realpathSync(createProject()),
  });

  const linkOf = ({ cwd }: Workspace, runId = RUN_ID): string =>
    join(cwd, '.keel', 'qa-runs', runId);

  const repoRunsDirOf = (workspace: Workspace): string => dirname(realpathSync(linkOf(workspace)));

  const storeRun = async (workspace: Workspace, params: StoredRunParams = {}): Promise<void> => {
    const report = newReportJson(params);
    const runDir = await openQaRunDir(
      {
        args: QaRunArgsSchema.parse({
          cwd: workspace.cwd,
          qaSha: report.guard.qaSha,
          spec: params.spec ?? null,
          grep: null,
        }),
        runId: QaRunIdSchema.parse(report.runId),
        git: {
          sha: QaGitShaSchema.parse(params.startSha ?? report.git.sha),
          dirty: report.git.dirty,
        },
      },
      {
        now: () => Date.UTC(2026, 11, 29, 1, 15, 0),
        env: { KEEL_QA_RUNS_DIR: workspace.runsDir },
        homeDir: DirectoryPathSchema.parse(workspace.runsDir),
        exec: runExec,
      },
    );
    writeFileSync(join(runDir._unsafeUnwrap(), 'report.json'), JSON.stringify(report));
  };

  const createStoredRun = async (params: StoredRunParams = {}): Promise<Workspace> => {
    const workspace = createWorkspace();
    await storeRun(workspace, params);
    return workspace;
  };

  const createRetriedRun = async (): Promise<Workspace> => {
    const workspace = createWorkspace();
    await storeRun(workspace, { runId: OLDER_RUN_ID, failed: true });
    await storeRun(workspace);
    return workspace;
  };

  const expectNoStorePath = ({ runsDir }: Workspace, result: QaReportResult): void => {
    expect(JSON.stringify(result)).not.toContain(runsDir);
  };

  it('前に落ちて今回通った実行は、判定と終了コードを変えずに、本文と JSON に履歴を出す', async () => {
    const workspace = await createRetriedRun();

    const result = await run(workspace.cwd);

    expect(result).toMatchObject({ ok: true, exitCode: 0, verdict: 'passed', error: null });
    expect(result.markdown).toContain(WARNING);
    expect(result.markdown).toContain(HEADING);
    expect(readFileSync(join(linkOf(workspace), 'qa-report.md'), 'utf8')).toBe(result.markdown);
    expect(result.attemptHistory).toEqual({
      status: 'evaluated',
      mark: { attempts: 2, flaky: 1, firstFailRunId: OLDER_RUN_ID },
      attempts: [
        {
          runId: OLDER_RUN_ID,
          startedAt: '2026-12-29T01:15:00.000Z',
          outcome: 'failed',
          failedTestIds: [FAILED_ID],
        },
        {
          runId: RUN_ID,
          startedAt: '2026-12-29T01:15:00.000Z',
          outcome: 'passed',
          failedTestIds: [],
        },
      ],
      flakyTestIds: [FAILED_ID],
      unfinished: 0,
      outOfScope: NO_RUNS,
      laterRuns: { counted: 0, failed: 0 },
      brokenRuns: [],
    });
    expectNoStorePath(workspace, result);
  });

  it('1 回目の実行は、本文を古い形式の実行と同じにし、JSON にだけ 1 回目と入れる', async () => {
    const { cwd } = await createStoredRun();

    const result = await run(cwd);

    expect(result.markdown).toBe((await run(createRun())).markdown);
    expect(result.attemptHistory).toMatchObject({
      status: 'evaluated',
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
    });
  });

  it('後の実行が落ちた古い合格を選ぶと、判定と終了コードを変えずに、最新でないと警告する', async () => {
    const workspace = createWorkspace();
    await storeRun(workspace, { runId: OLDER_RUN_ID });
    await storeRun(workspace, { failed: true });

    const result = await run(workspace.cwd, { run: OLDER_RUN_ID });

    expect(result).toMatchObject({
      ok: true,
      exitCode: 0,
      runId: OLDER_RUN_ID,
      verdict: 'passed',
      attemptHistory: { mark: { attempts: 1 }, laterRuns: { counted: 1, failed: 1 } },
    });
    expect(result.markdown).toContain('**この報告は、最新の実行のものではありません。**');
    expect(result.markdown).not.toContain(WARNING);
  });

  it('リンクでない実ディレクトリの実行は、保存先に無い実行として JSON にだけ入れる', async () => {
    const result = await run(createRun());

    expect(result.ok).toBe(true);
    expect(result.attemptHistory).toEqual({ status: 'unavailable', code: 'run_not_in_store' });
    expect(result.markdown).not.toContain(UNCOUNTED);
    expect(result.markdown).not.toContain(HEADING);
  });

  it('保存先の今回の開始の記録を消しても、やり直しを数えていないことが本文に残る', async () => {
    const workspace = await createRetriedRun();
    rmSync(join(linkOf(workspace), 'started.json'));

    const result = await run(workspace.cwd);

    expect(result).toMatchObject({ ok: true, exitCode: 0, verdict: 'passed' });
    expect(result.markdown).toContain(
      `${UNCOUNTED}この実行の記録が壊れている（開始の記録が無い）\n`,
    );
    expect(result.attemptHistory).toEqual({
      status: 'unavailable',
      code: 'current_run_broken',
      reason: 'start_missing',
    });
  });

  it('落ちた前の試行の報告を壊しても、結果を確かめられないという警告が本文に残る', async () => {
    const workspace = await createRetriedRun();
    writeFileSync(join(linkOf(workspace, OLDER_RUN_ID), 'report.json'), '{');

    const result = await run(workspace.cwd);

    expect(result).toMatchObject({
      ok: true,
      exitCode: 0,
      verdict: 'passed',
      attemptHistory: { mark: { attempts: 2, flaky: 0, firstFailRunId: null } },
    });
    expect(result.markdown).not.toContain(WARNING);
    expect(result.markdown?.split('\n\n')[1]).toBe(
      '> ⚠️ **前の試行のうち 1 回は、合格か不合格かを確かめられません。** 同じ案件・同じコミットで前に流した実行の内訳: 報告を読めない 1 回',
    );
  });

  it.each([
    { label: '部分実行', params: { spec: 'a.spec.ts' }, code: 'current_run_out_of_scope' },
    { label: '--qa-sha なし', params: { qaSha: null }, code: 'current_run_out_of_scope' },
    { label: '未コミットの変更あり', params: { dirty: true }, code: 'current_run_out_of_scope' },
    {
      label: '開始の記録との食い違い',
      params: { startSha: OTHER_SHA },
      code: 'current_run_broken',
      reason: 'report_inconsistent',
    },
  ])('$label なら、成功のまま理由を 1 行だけ出す', async ({ params, code, reason }) => {
    const workspace = await createStoredRun(params);

    const result = await run(workspace.cwd);

    const plain = await run(createRun(params));
    expect(result).toMatchObject({ ok: true, exitCode: 0, verdict: plain.verdict });
    expect(result.attemptHistory).toEqual({
      status: 'unavailable',
      code,
      ...(reason === undefined ? {} : { reason }),
    });
    const blocks = result.markdown?.split('\n\n') ?? [];
    expect(blocks.filter((block) => block.startsWith(UNCOUNTED))).toHaveLength(1);
    expect(blocks.filter((block) => !block.startsWith(UNCOUNTED)).join('\n\n')).toBe(
      plain.markdown,
    );
    expectNoStorePath(workspace, result);
  });

  it('リンクの先の名前が実行 ID でなければ、記録が無いとして扱う', async () => {
    const workspace = await createStoredRun();
    const renamed = join(repoRunsDirOf(workspace), '@octocat');
    renameSync(realpathSync(linkOf(workspace)), renamed);
    rmSync(linkOf(workspace));
    symlinkSync(renamed, linkOf(workspace), 'dir');

    const result = await run(workspace.cwd);

    expect(result.ok).toBe(true);
    expect(result.attemptHistory).toEqual({ status: 'unavailable', code: 'current_run_missing' });
    expect(JSON.stringify(result)).not.toContain('octocat');
    expectNoStorePath(workspace, result);
  });

  it('保存先の一覧を読めなくても報告を作り、保存先のパスをどこにも出さない', async () => {
    const workspace = await createRetriedRun();
    const repoRunsDir = repoRunsDirOf(workspace);
    chmodSync(repoRunsDir, 0o300);

    const result = await run(workspace.cwd);
    chmodSync(repoRunsDir, 0o700);

    expect(result).toMatchObject({
      ok: true,
      verdict: 'passed',
      attemptHistory: { status: 'unavailable', code: 'store_unreadable' },
    });
    expect(result.attemptHistory).not.toHaveProperty('cause');
    expect(result.markdown).toContain(`${UNCOUNTED}実行記録の保存先を読めない\n`);
    expectNoStorePath(workspace, result);
  });

  it('壊れた記録のディレクトリ名を、本文にも JSON にも出さない', async () => {
    const workspace = await createStoredRun();
    mkdirSync(join(repoRunsDirOf(workspace), '@octocat <b>'));

    const result = await run(workspace.cwd);

    expect(result.attemptHistory).toMatchObject({
      status: 'evaluated',
      brokenRuns: [{ runId: null, reason: 'start_missing' }],
    });
    expect(result.markdown).toContain('  - 実行 ID 不明: 1 件（開始の記録が無い 1 件）');
    expect(JSON.stringify(result)).not.toContain('octocat');
  });

  it('投稿するコメントにも同じ本文を使い、呼ぶ外部コマンドを変えず、印に試行の回数を入れる', async () => {
    const workspace = await createRetriedRun();
    const plain = createExec();
    const retried = createExec();
    const postedBodies: string[] = [];

    await run(createPostableRun(), { postPr: '53' }, plain.exec);
    const result = await run(workspace.cwd, { postPr: '53' }, (params) => {
      if (params.args.some((arg) => arg === 'comment')) {
        postedBodies.push(readFileSync(params.args.at(-1) ?? '', 'utf8'));
      }
      return retried.exec(params);
    });

    expect(result).toMatchObject({ ok: true, posted: { pr: 53, url: COMMENT_URL } });
    expect(result.markdown).toContain(WARNING);
    expect(postedBodies).toEqual([result.markdown]);
    expect(result.mark).toContain(
      ` verdict=passed attempts=2 flaky=1 first-fail=${OLDER_RUN_ID} evidence=github-release:`,
    );
    expect(retried.calls.map(({ name }) => name)).toEqual(plain.calls.map(({ name }) => name));
  });

  const breakReport = (workspace: Workspace, runId: string): void => {
    writeFileSync(join(linkOf(workspace, runId), 'report.json'), '{');
  };

  it.each([
    {
      label: '保存先に無い実行',
      prepare: async () => ({ cwd: createRun(), runsDir: 'なし' }),
      code: 'run_not_in_store',
      reason: '実行の記録が保存先に無い',
    },
    {
      label: '開始の記録が無い実行',
      prepare: async () => {
        const workspace = await createStoredRun();
        rmSync(join(linkOf(workspace), 'started.json'));
        return workspace;
      },
      code: 'current_run_broken',
      reason: 'この実行の記録が壊れている（開始の記録が無い）',
    },
    {
      label: '報告が開始の記録と食い違う実行',
      prepare: () => createStoredRun({ startSha: OTHER_SHA }),
      code: 'current_run_broken',
      reason: 'この実行の記録が壊れている（報告の内容が食い違う）',
    },
    {
      label: '部分実行',
      prepare: () => createStoredRun({ spec: 'a.spec.ts' }),
      code: 'current_run_out_of_scope',
      reason: 'この実行が数える対象でない（部分実行、',
    },
    {
      label: '保存先での名前が違う実行',
      prepare: async () => {
        const workspace = await createStoredRun();
        const renamed = join(repoRunsDirOf(workspace), '@octocat');
        renameSync(realpathSync(linkOf(workspace)), renamed);
        rmSync(linkOf(workspace));
        symlinkSync(renamed, linkOf(workspace), 'dir');
        return workspace;
      },
      code: 'current_run_missing',
      reason: '保存先に、この実行の記録が無い',
    },
  ])('$label は、試行を数えられないので投稿を断る', async ({ prepare, code, reason }) => {
    const workspace = await prepare();
    const { exec, calls } = createExec();

    const result = await run(workspace.cwd, { postPr: '53' }, exec);

    expect(result).toMatchObject({
      ok: false,
      exitCode: 2,
      runId: RUN_ID,
      verdict: 'passed',
      markdown: null,
      posted: null,
      error: { code: 'attempts_unverifiable' },
      attemptHistory: { status: 'unavailable', code },
    });
    expect(result.error?.message).toContain(`: ${reason}`);
    expect(result.error?.message).toContain('--qa-sha を付けて keel qa run を実行し直して');
    expect(result.error?.message).not.toContain('octocat');
    expectNoStorePath(workspace, result);
    expect(calls).toHaveLength(0);
  });

  const RERUN_ID = 'qr_20261230_000000_00000000';
  const LAST_RUN_ID = 'qr_20261231_000000_00000000';
  const RERUN_ADVICE = '--qa-sha を付けて keel qa run を実行し直してください';
  const NEW_COMMIT_ADVICE =
    '記録は消さずに残し、新しいコミットで、--qa-sha を付けて keel qa run を実行してください';

  const rewriteStart = (workspace: Workspace, fields: Readonly<Record<string, string>>): void => {
    const path = join(linkOf(workspace), 'started.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...fields }));
  };

  const rewriteReport = (workspace: Workspace, report: Readonly<Record<string, unknown>>): void => {
    writeFileSync(join(linkOf(workspace), 'report.json'), JSON.stringify(report));
  };

  const STARTS_BROKEN = [
    {
      label: '開始の記録が無い',
      reason: 'start_missing',
      breakRun: (workspace: Workspace) => {
        rmSync(join(linkOf(workspace), 'started.json'));
      },
    },
    {
      label: '開始の記録を読めない',
      reason: 'start_unreadable',
      breakRun: (workspace: Workspace) => {
        writeFileSync(join(linkOf(workspace), 'started.json'), '{');
      },
    },
    {
      label: '開始の記録のコミットが不正',
      reason: 'head_sha_invalid',
      breakRun: (workspace: Workspace) => {
        rewriteStart(workspace, { headSha: 'HEAD' });
      },
    },
  ];

  const REPORTS_INCONSISTENT = [
    {
      label: '凍結したコミットが開始の記録と違う',
      breakRun: (workspace: Workspace) => {
        rewriteStart(workspace, { qaSha: OTHER_SHA });
      },
    },
    {
      label: '落ちた件数と一覧が合わない',
      breakRun: (workspace: Workspace) => {
        const report = newReportJson({ sha: OTHER_SHA });
        rewriteReport(workspace, { ...report, tests: { ...report.tests, failed: 1 } });
      },
    },
  ];

  it.each(STARTS_BROKEN)(
    '今回の$label実行は流し直しを案内し、同じコミットで流し直すと投稿できる',
    async ({ breakRun, reason }) => {
      const workspace = await createStoredRun();
      breakRun(workspace);

      const refused = await run(workspace.cwd, { postPr: '53' });
      await storeRun(workspace, { runId: RERUN_ID });
      const rerun = await run(workspace.cwd, { run: RERUN_ID, postPr: '53' });

      expect(refused).toMatchObject({
        error: { code: 'attempts_unverifiable' },
        attemptHistory: { code: 'current_run_broken', reason },
      });
      expect(refused.error?.message.endsWith(`）。${RERUN_ADVICE}`)).toBe(true);
      expect(rerun).toMatchObject({ ok: true, posted: { pr: 53 } });
    },
  );

  it.each(REPORTS_INCONSISTENT)(
    '今回の報告が食い違う（$label）実行は、同じコミットで流し直しても断られるので、新しいコミットを案内する',
    async ({ breakRun }) => {
      const workspace = await createStoredRun({ sha: OTHER_SHA });
      breakRun(workspace);

      const refused = await run(workspace.cwd, { postPr: '53' });
      await storeRun(workspace, { runId: RERUN_ID, sha: OTHER_SHA });
      const rerun = await run(workspace.cwd, { run: RERUN_ID, postPr: '53' });
      await storeRun(workspace, { runId: LAST_RUN_ID });
      const renewed = await run(workspace.cwd, { run: LAST_RUN_ID, postPr: '53' });

      expect(refused).toMatchObject({
        error: { code: 'attempts_unverifiable' },
        attemptHistory: { code: 'current_run_broken', reason: 'report_inconsistent' },
      });
      expect(rerun).toMatchObject({
        error: { code: 'attempts_unverifiable' },
        attemptHistory: { status: 'evaluated', brokenRuns: [{ runId: RUN_ID }] },
      });
      expect(rerun.error?.message.endsWith(`）。${NEW_COMMIT_ADVICE}`)).toBe(true);
      expect(renewed).toMatchObject({ ok: true, posted: { pr: 53 } });
      expect(refused.error?.message.endsWith(`）。${NEW_COMMIT_ADVICE}`)).toBe(true);
    },
  );

  it('今回の報告のコミットが開始の記録と違う実行は、報告のコミットでの流し直しを案内し、そのとおりにすると投稿できる', async () => {
    const workspace = await createStoredRun({ startSha: OTHER_SHA });

    const refused = await run(workspace.cwd, { postPr: '53' });
    await storeRun(workspace, { runId: RERUN_ID });
    const rerun = await run(workspace.cwd, { run: RERUN_ID, postPr: '53' });
    await storeRun(workspace, { runId: LAST_RUN_ID, sha: OTHER_SHA });
    const onStartCommit = await run(workspace.cwd, { run: LAST_RUN_ID, postPr: '53' });

    expect(refused).toMatchObject({
      error: { code: 'attempts_unverifiable' },
      attemptHistory: { code: 'current_run_broken', reason: 'report_inconsistent' },
    });
    expect(rerun).toMatchObject({ ok: true, posted: { pr: 53 } });
    expect(onStartCommit).toMatchObject({ error: { code: 'attempts_unverifiable' } });
    expect(refused.error?.message.endsWith(`）。報告のコミット ${SHA} で、${RERUN_ADVICE}`)).toBe(
      true,
    );
  });

  it('今回の報告を読めない実行は、同じコミットで流し直しても投稿を断られるので、新しいコミットを案内する', async () => {
    const workspace = await createStoredRun({ sha: OTHER_SHA });
    breakReport(workspace, RUN_ID);

    const refused = await run(workspace.cwd, { postPr: '53' });
    await storeRun(workspace, { runId: RERUN_ID, sha: OTHER_SHA });
    const rerun = await run(workspace.cwd, { run: RERUN_ID, postPr: '53' });
    await storeRun(workspace, { runId: LAST_RUN_ID });
    const renewed = await run(workspace.cwd, { run: LAST_RUN_ID, postPr: '53' });

    expect(refused).toMatchObject({ exitCode: 2, error: { code: 'report_invalid' } });
    expect(rerun).toMatchObject({
      error: { code: 'attempts_unverifiable' },
      attemptHistory: {
        status: 'evaluated',
        brokenRuns: [{ runId: RUN_ID, reason: 'report_unreadable' }],
      },
    });
    expect(renewed).toMatchObject({ ok: true, posted: { pr: 53 } });
    expect(refused.error?.message).toContain(`読めません。${NEW_COMMIT_ADVICE}（`);
  });

  it.each([
    {
      label: '保存先に無い',
      prepare: async () => {
        const workspace = createWorkspace();
        writeRun(workspace.cwd, RUN_ID, '{');
        return workspace;
      },
    },
    {
      label: '部分実行の',
      prepare: async () => {
        const workspace = await createStoredRun({ spec: 'a.spec.ts' });
        breakReport(workspace, RUN_ID);
        return workspace;
      },
    },
    {
      label: '開始の記録も無い',
      prepare: async () => {
        const workspace = await createStoredRun();
        breakReport(workspace, RUN_ID);
        rmSync(join(linkOf(workspace), 'started.json'));
        return workspace;
      },
    },
  ])(
    '$label実行の報告を読めないときは、前の試行に数えないので流し直しを案内する',
    async ({ prepare }) => {
      const workspace = await prepare();

      const refused = await run(workspace.cwd, { postPr: '53' });
      await storeRun(workspace, { runId: RERUN_ID });
      const rerun = await run(workspace.cwd, { run: RERUN_ID, postPr: '53' });

      expect(refused.error?.code).toBe('report_invalid');
      expect(refused.error?.message).toContain(`読めません。${RERUN_ADVICE}（`);
      expect(rerun).toMatchObject({ ok: true, posted: { pr: 53 } });
    },
  );

  const followAdvice = async (
    workspace: Workspace,
    advice: string,
    refusedSha: string,
  ): Promise<QaReportResult> => {
    const reportSha = /報告のコミット ([0-9a-f]{40}) で/.exec(advice)?.[1];
    const withQaSha = /--qa-sha を付けて keel qa run|keel qa run --qa-sha <sha>/.test(advice);
    await storeRun(workspace, {
      runId: LAST_RUN_ID,
      sha: advice.includes('新しいコミットで') ? SHA : (reportSha ?? refusedSha),
      qaSha: withQaSha ? QA_SHA : null,
    });
    return run(workspace.cwd, { run: LAST_RUN_ID, postPr: '53' });
  };

  const prepareBroken =
    (breakRun: (workspace: Workspace) => void, params: StoredRunParams = {}) =>
    async (): Promise<Workspace> => {
      const workspace = await createStoredRun(params);
      breakRun(workspace);
      return workspace;
    };

  const preparePrior =
    (breakPrior: (workspace: Workspace) => void) => async (): Promise<Workspace> => {
      const workspace = createWorkspace();
      await storeRun(workspace, { runId: OLDER_RUN_ID, sha: OTHER_SHA });
      await storeRun(workspace, { sha: OTHER_SHA });
      breakPrior(workspace);
      return workspace;
    };

  const prepareOutsideStore = (content: unknown) => async (): Promise<Workspace> => {
    const workspace = createWorkspace();
    writeRun(workspace.cwd, RUN_ID, content);
    return workspace;
  };

  type RefusedCase = {
    readonly label: string;
    readonly prepare: () => Promise<Workspace>;
    readonly refusedSha?: string;
    readonly outputs?: FakeOutputs;
    readonly code: string;
    readonly advice: string;
  };

  it.each<RefusedCase>([
    {
      label: '今回の実行が保存先に無い',
      prepare: prepareOutsideStore(newReportJson()),
      code: 'attempts_unverifiable',
      advice: `。${RERUN_ADVICE}`,
    },
    {
      label: '保存先での名前が違う',
      prepare: prepareBroken((workspace) => {
        const renamed = join(repoRunsDirOf(workspace), 'renamed');
        renameSync(realpathSync(linkOf(workspace)), renamed);
        rmSync(linkOf(workspace));
        symlinkSync(renamed, linkOf(workspace), 'dir');
      }),
      code: 'attempts_unverifiable',
      advice: `。${RERUN_ADVICE}`,
    },
    {
      label: '部分実行',
      prepare: () => createStoredRun({ spec: 'a.spec.ts' }),
      code: 'attempts_unverifiable',
      advice: `。${RERUN_ADVICE}`,
    },
    ...STARTS_BROKEN.map(({ label, breakRun }) => ({
      label,
      prepare: prepareBroken(breakRun),
      code: 'attempts_unverifiable',
      advice: `。${RERUN_ADVICE}`,
    })),
    {
      label: '報告のコミットが開始の記録と違う',
      prepare: () => createStoredRun({ startSha: OTHER_SHA }),
      refusedSha: OTHER_SHA,
      code: 'attempts_unverifiable',
      advice: `。報告のコミット ${SHA} で、${RERUN_ADVICE}`,
    },
    ...REPORTS_INCONSISTENT.map(({ label, breakRun }) => ({
      label,
      prepare: prepareBroken(breakRun, { sha: OTHER_SHA }),
      refusedSha: OTHER_SHA,
      code: 'attempts_unverifiable',
      advice: `。${NEW_COMMIT_ADVICE}`,
    })),
    {
      label: '前の試行の報告を読めない',
      prepare: preparePrior((workspace) => {
        breakReport(workspace, OLDER_RUN_ID);
      }),
      refusedSha: OTHER_SHA,
      code: 'attempts_unverifiable',
      advice: `。${NEW_COMMIT_ADVICE}`,
    },
    {
      label: '前の試行の報告が食い違う',
      prepare: preparePrior((workspace) => {
        writeFileSync(
          join(linkOf(workspace, OLDER_RUN_ID), 'report.json'),
          JSON.stringify(newReportJson({ runId: OLDER_RUN_ID })),
        );
      }),
      refusedSha: OTHER_SHA,
      code: 'attempts_unverifiable',
      advice: `。${NEW_COMMIT_ADVICE}`,
    },
    {
      label: '今回の報告を読めない',
      prepare: prepareBroken(
        (workspace) => {
          breakReport(workspace, RUN_ID);
        },
        { sha: OTHER_SHA },
      ),
      refusedSha: OTHER_SHA,
      code: 'report_invalid',
      advice: `。${NEW_COMMIT_ADVICE}（`,
    },
    {
      label: '保存先に無い実行の報告を読めない',
      prepare: prepareOutsideStore('{'),
      code: 'report_invalid',
      advice: `。${RERUN_ADVICE}（`,
    },
    {
      label: '実行が無い',
      prepare: async () => createWorkspace(),
      code: 'run_not_found',
      advice: '。先に --qa-sha を付けて keel qa run を実行してください',
    },
    {
      label: '未コミットの変更がある',
      prepare: () => createStoredRun({ dirty: true }),
      code: 'run_dirty',
      advice: `。コミットしてから、${RERUN_ADVICE}`,
    },
    {
      label: '--qa-sha なし',
      prepare: () => createStoredRun({ qaSha: null }),
      code: 'qa_sha_required',
      advice: '。keel qa run --qa-sha <sha> を実行してください',
    },
    {
      label: '観測を読めないテストがある',
      prepare: () => createStoredRun({ coverage: newCoverage([], UNREADABLE) }),
      code: 'coverage_incomplete',
      advice: `。@keel/e2e のフィクスチャを確認して、${RERUN_ADVICE}: `,
    },
    {
      label: 'PR の head を含まない',
      prepare: () => createStoredRun(),
      outputs: { 'merge-base': { exitCode: 1 } },
      code: 'pr_head_not_tested',
      advice: `。head を取り込んで、${RERUN_ADVICE}`,
    },
  ])(
    '投稿を断られても（$label）、案内のとおりに QA を流すと、次は投稿できる',
    async ({ prepare, refusedSha = SHA, outputs = {}, code, advice }) => {
      const workspace = await prepare();

      const refused = await run(workspace.cwd, { postPr: '53' }, createExec(outputs).exec);
      const followed = await followAdvice(workspace, advice, refusedSha);

      expect(refused.error?.code).toBe(code);
      expect(refused.error?.message).toContain(advice);
      expect(followed).toMatchObject({ ok: true, posted: { pr: 53 }, error: null });
    },
  );

  it('新しいコミットで流しても、--qa-sha を付けなければ投稿を断られる', async () => {
    const workspace = await createStoredRun({ sha: OTHER_SHA });
    breakReport(workspace, RUN_ID);

    const followed = await followAdvice(
      workspace,
      NEW_COMMIT_ADVICE.replace('--qa-sha を付けて ', ''),
      OTHER_SHA,
    );

    expect(followed).toMatchObject({ ok: false, error: { code: 'qa_sha_required' } });
  });

  it('投稿しないときは、--qa-sha の要らない流し直しを案内する', async () => {
    const empty = await run(createWorkspace().cwd);
    const broken = await run((await prepareOutsideStore('{')()).cwd);

    expect(empty.error?.message).toContain('。先に keel qa run を実行してください');
    expect(broken.error?.message).toContain('。keel qa run を実行し直してください（');
  });

  it('保存先の一覧を読めなければ、パスを出さずに投稿を断る', async () => {
    const workspace = await createStoredRun();
    const repoRunsDir = repoRunsDirOf(workspace);
    const { exec, calls } = createExec();
    chmodSync(repoRunsDir, 0o300);

    const result = await run(workspace.cwd, { postPr: '53' }, exec);
    chmodSync(repoRunsDir, 0o700);
    const retried = await run(workspace.cwd, { postPr: '53' });

    expect(result).toMatchObject({ exitCode: 2, error: { code: 'attempts_unverifiable' } });
    expect(retried).toMatchObject({ ok: true, posted: { pr: 53 } });
    expect(result.error?.message).toContain(': 実行記録の保存先を読めない');
    expect(result.error?.message).toContain('読める権限');
    expect(result.error?.message).toContain('keel qa report を実行し直して');
    expect(result.error?.message).not.toContain('keel qa run');
    expectNoStorePath(workspace, result);
    expect(calls).toHaveLength(0);
  });

  it.each([
    {
      label: '読めない',
      breakPrior: (workspace: Workspace) => {
        breakReport(workspace, OLDER_RUN_ID);
      },
      reason: '報告を読めない',
    },
    {
      label: '開始の記録と食い違う',
      breakPrior: (workspace: Workspace) => {
        writeFileSync(
          join(linkOf(workspace, OLDER_RUN_ID), 'report.json'),
          JSON.stringify(newReportJson({ runId: OLDER_RUN_ID, sha: OTHER_SHA })),
        );
      },
      reason: '報告の内容が食い違う',
    },
  ])(
    '前の試行の報告が$labelなら、その実行と理由を示して投稿を断る',
    async ({ breakPrior, reason }) => {
      const workspace = await createRetriedRun();
      breakPrior(workspace);
      const { exec, calls } = createExec();

      const result = await run(workspace.cwd, { postPr: '53' }, exec);

      expect(result).toMatchObject({
        ok: false,
        exitCode: 2,
        verdict: 'passed',
        markdown: null,
        error: { code: 'attempts_unverifiable' },
        attemptHistory: { status: 'evaluated' },
      });
      expect(result.error?.message).toContain(`${OLDER_RUN_ID}（${reason}）`);
      expectNoStorePath(workspace, result);
      expect(calls).toHaveLength(0);
    },
  );

  it('後の実行の報告も壊れていれば、断る理由には前の試行だけを示す', async () => {
    const laterRunId = 'qr_20261230_000000_00000000';
    const workspace = await createRetriedRun();
    await storeRun(workspace, { runId: laterRunId });
    breakReport(workspace, OLDER_RUN_ID);
    breakReport(workspace, laterRunId);

    const { error } = await run(workspace.cwd, { run: RUN_ID, postPr: '53' });

    expect(error?.message).toContain('1 回');
    expect(error?.message).toContain(OLDER_RUN_ID);
    expect(error?.message).not.toContain(laterRunId);
  });

  it('報告が壊れた試行が 6 回あれば、件数と、はじめの 5 回だけを示す', async () => {
    const workspace = createWorkspace();
    const runIds = [1, 2, 3, 4, 5, 6].map((day) => `qr_2026120${day}_000000_00000000`);
    for (const runId of runIds) {
      await storeRun(workspace, { runId });
      breakReport(workspace, runId);
    }
    await storeRun(workspace);

    const { error } = await run(workspace.cwd, { postPr: '53' });

    expect(error?.message).toContain('6 回');
    expect(error?.message).toContain(`${runIds[4]}（報告を読めない） ほか`);
    expect(error?.message).not.toContain(runIds[5]);
  });

  it.each([
    {
      label: '後の実行の報告が壊れている',
      prepare: async (workspace: Workspace) => {
        const runId = 'qr_20261230_000000_00000000';
        await storeRun(workspace, { runId });
        breakReport(workspace, runId);
      },
      brokenRuns: 1,
    },
    {
      label: '別のコミットの実行の報告が壊れている',
      prepare: async (workspace: Workspace) => {
        await storeRun(workspace, { runId: OLDER_RUN_ID, sha: OTHER_SHA });
        breakReport(workspace, OLDER_RUN_ID);
      },
      brokenRuns: 0,
    },
    {
      label: '前の実行の開始の記録が無い',
      prepare: async (workspace: Workspace) => {
        await storeRun(workspace, { runId: OLDER_RUN_ID });
        rmSync(join(linkOf(workspace, OLDER_RUN_ID), 'started.json'));
      },
      brokenRuns: 1,
    },
    {
      label: '前の試行が途中で終わっている',
      prepare: async (workspace: Workspace) => {
        await storeRun(workspace, { runId: OLDER_RUN_ID });
        rmSync(join(linkOf(workspace, OLDER_RUN_ID), 'report.json'));
      },
      brokenRuns: 0,
    },
  ])('$labelだけなら、投稿できる', async ({ prepare, brokenRuns }) => {
    const workspace = await createStoredRun();
    await prepare(workspace);

    const result = await run(workspace.cwd, { run: RUN_ID, postPr: '53' });

    expect(result).toMatchObject({ ok: true, posted: { pr: 53 } });
    expect(result.attemptHistory).toMatchObject({ status: 'evaluated' });
    expect(result.attemptHistory).toHaveProperty('brokenRuns.length', brokenRuns);
  });

  it('投稿に失敗した結果にも履歴を入れ、実行を読む前の失敗には入れない', async () => {
    const { cwd } = await createRetriedRun();
    const { exec } = createExec({ 'gh pr comment': { exitCode: 1 } });

    const failed = await run(cwd, { postPr: '53' }, exec);
    const missing = await run(createProject());

    expect(failed).toMatchObject({
      ok: false,
      error: { code: 'post_failed' },
      attemptHistory: { status: 'evaluated', mark: { attempts: 2, flaky: 1 } },
    });
    expect(missing.error?.code).toBe('run_not_found');
    expect(missing).not.toHaveProperty('attemptHistory');
  });

  const OLDER_FAILED_ID = 'QA-clients.list-R08';

  const postRetriedFailure = async (env: QaEnv) => {
    const workspace = createWorkspace();
    await storeRun(workspace, { runId: OLDER_RUN_ID, failed: true });
    writeFileSync(
      join(linkOf(workspace, OLDER_RUN_ID), 'report.json'),
      JSON.stringify(newReportJson({ runId: OLDER_RUN_ID, failed: true })).replaceAll(
        FAILED_ID,
        OLDER_FAILED_ID,
      ),
    );
    await storeRun(workspace, { failed: true });
    writeFileSync(join(workspace.cwd, 'notes.md'), NOTES);
    const { exec, calls } = createExec();
    const result = await run(
      workspace.cwd,
      { notes: 'notes.md', postPr: '53', noEvidence: true },
      exec,
      env,
    );
    return {
      result,
      calls: calls.map(({ name }) => name),
      saved: existsSync(join(linkOf(workspace), 'qa-report.md')),
    };
  };

  it.each([
    { label: '実行 ID', secret: OLDER_RUN_ID },
    { label: '落ちたテストの ID', secret: OLDER_FAILED_ID },
  ])(
    '--no-evidence で、秘密を伏せると前の試行の$labelだけが変わるなら、本文を保存せず、投稿しない',
    async ({ secret }) => {
      const { result, calls, saved } = await postRetriedFailure({ API_TOKEN: secret });

      expect(JSON.stringify(newReportJson({ failed: true }))).not.toContain(secret);
      expect(result).toMatchObject({
        ok: false,
        exitCode: 2,
        markdownPath: null,
        markdown: null,
        posted: null,
        error: { code: 'evidence_invalid', message: expect.stringContaining('秘密の値') },
        evidence: null,
      });
      expect(saved).toBe(false);
      expect(calls).not.toContain('gh pr comment');
    },
  );

  it('--no-evidence で、前の試行に秘密と同じ文字列が無ければ、履歴をそのまま出して投稿する', async () => {
    const { result, calls, saved } = await postRetriedFailure({ API_TOKEN: SECRET });

    expect(result).toMatchObject({
      ok: true,
      posted: { pr: 53 },
      attemptHistory: {
        attempts: [
          { runId: OLDER_RUN_ID, failedTestIds: [OLDER_FAILED_ID] },
          { runId: RUN_ID, failedTestIds: [FAILED_ID] },
        ],
      },
      evidence: { status: 'omitted' },
    });
    expect(result.markdown).toContain(OLDER_RUN_ID);
    expect(saved).toBe(true);
    expect(calls).toContain('gh pr comment');
  });

  it('履歴の無い以前の出力も読め、履歴に知らない項目があれば読まない', async () => {
    const { cwd } = await createRetriedRun();
    const { attemptHistory, ...previous } = await run(cwd);

    expect(QaReportResultSchema.parse(previous)).toEqual(previous);
    expect(
      QaReportResultSchema.safeParse({
        ...previous,
        attemptHistory: { ...attemptHistory, directoryName: 'x' },
      }).success,
    ).toBe(false);
  });
});

describe('parseQaReportUsageFailure', () => {
  it('引数の誤りを keel.qa.report/v1 の invalid_options として組み立てる', () => {
    const failure = parseQaReportUsageFailure({
      message: `未知のオプションです: ${homedir()}/notes.md`,
      cwd: createProject(),
      homeDir: DirectoryPathSchema.parse(homedir()),
    });

    const result = QaReportResultSchema.parse(failure._unsafeUnwrap());

    expect(result.error?.message).not.toContain(homedir());
    expect(result).toEqual({
      schema: 'keel.qa.report/v1',
      command: 'keel qa report',
      ok: false,
      exitCode: 2,
      runId: null,
      verdict: null,
      markdownPath: null,
      markdown: null,
      posted: null,
      evidence: null,
      mark: null,
      error: {
        code: 'invalid_options',
        message: expect.stringMatching(/^未知のオプションです: .*\/notes\.md$/),
      },
    });
  });
});
