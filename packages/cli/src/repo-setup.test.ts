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
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';
import {
  RepositoryNameSchema,
  WorkflowContentSchema,
  WorkflowPathSchema,
} from './repo-github.type.ts';
import { DESIRED_STATE } from './repo-plan.ts';
import {
  LocalFilePathSchema,
  PlanIdSchema,
  type RepoPlan,
  RepoPlanSchema,
  type WorkflowTemplate,
} from './repo-plan.type.ts';
import { runRepoSetup, waitForTimer, writeLocalFiles } from './repo-setup.ts';
import {
  type ApplicableObservation,
  type LocalFile,
  type LocalFileList,
  LocalFileListSchema,
  LocalFileSchema,
  type RepoSetupAction,
  RepoSetupActionSchema,
  type RepoSetupContext,
  type RepoSetupDependencies,
  type RepoSetupObservation,
  type RepoSetupParams,
  type RepoSetupReport,
  RepoSetupReportSchema,
} from './repo-setup.type.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  DurationMsSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

type Reply = {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
};

type Json = Readonly<Record<string, unknown>>;

type Remote = {
  readonly repository: Json;
  readonly rulesets: readonly Json[];
  readonly workflow: string | null;
  readonly checkRuns: readonly Json[];
};

type ReadAfterWrite = 'fresh' | 'stale' | 'fails';

type Write = { readonly method: string; readonly path: string; readonly body: unknown };

const keelRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const REPOSITORY = 'example-org/example-app';
const ROOT = `repos/${REPOSITORY}`;
const SHA = '1111111111111111111111111111111111111111';
const WORKFLOW_PATH = '.github/workflows/keel-verify.yml';
const WORKFLOW = 'name: Keel Verify\n';
const SEED_PATH = '.keel-sha';

const DESIRED_SETTINGS = {
  allow_merge_commit: true,
  allow_auto_merge: true,
  delete_branch_on_merge: true,
};

const SUCCEEDED = { name: 'Keel Verify', conclusion: 'success', app: { id: 15_368 } };

const PULL_REQUEST_DEFAULTS = {
  required_reviewers: [],
  require_extra_approval_for_unattributed_changes: true,
};

const STATUS_CHECK_DEFAULTS = { do_not_enforce_on_create: false };

const newStoredRuleset = (id: number, body: object = DESIRED_STATE.ruleset): Json => ({
  ...DESIRED_STATE.ruleset,
  ...body,
  id,
  source_type: 'Repository',
  current_user_can_bypass: 'never',
  rules: DESIRED_STATE.ruleset.rules.map((rule) =>
    'parameters' in rule
      ? {
          ...rule,
          parameters: {
            ...rule.parameters,
            ...(rule.type === 'pull_request' ? PULL_REQUEST_DEFAULTS : STATUS_CHECK_DEFAULTS),
          },
        }
      : rule,
  ),
});

const READY: Remote = {
  repository: {
    full_name: REPOSITORY,
    visibility: 'private',
    default_branch: 'main',
    ...DESIRED_SETTINGS,
    allow_squash_merge: true,
    allow_rebase_merge: true,
  },
  rulesets: [newStoredRuleset(101)],
  workflow: WORKFLOW,
  checkRuns: [SUCCEEDED],
};

const DRIFTED_SETTINGS = { ...READY.repository, allow_auto_merge: false };
const DISABLED_RULESET = { ...newStoredRuleset(101), enforcement: 'disabled' };

const newJsonReply = (body: unknown): Reply => ({ stdout: JSON.stringify(body) });

const newHttpFailure = (status: number, message: string): Reply => ({
  exitCode: 1,
  stderr: `gh: ${message} (HTTP ${status})`,
});

const readRemote = (remote: Remote, path: string): Reply => {
  if (path === ROOT) {
    return newJsonReply(remote.repository);
  }
  if (path === `${ROOT}/branches/main`) {
    return newJsonReply({ commit: { sha: SHA } });
  }
  if (path === `${ROOT}/rulesets`) {
    return newJsonReply([remote.rulesets.map(({ id, name }) => ({ id, name }))]);
  }
  if (path.startsWith(`${ROOT}/contents/`)) {
    return remote.workflow === null
      ? newHttpFailure(404, 'Not Found')
      : newJsonReply({
          type: 'file',
          encoding: 'base64',
          size: Buffer.byteLength(remote.workflow),
          content: Buffer.from(remote.workflow).toString('base64'),
        });
  }
  if (path === `${ROOT}/commits/${SHA}/check-runs`) {
    return newJsonReply([{ check_runs: remote.checkRuns }]);
  }
  const ruleset = remote.rulesets.find(({ id }) => path === `${ROOT}/rulesets/${String(id)}`);
  return ruleset === undefined
    ? newHttpFailure(500, `想定していない呼び出し ${path}`)
    : newJsonReply(ruleset);
};

const writeRemote = (remote: Remote, { method, body }: Write): Remote => {
  const values = Object(body);
  return method === 'PATCH'
    ? { ...remote, repository: { ...remote.repository, ...values } }
    : { ...remote, rulesets: [newStoredRuleset(101, values)] };
};

const createGitHub = (
  initial: Partial<Remote> = {},
  options: {
    readonly origin?: Reply;
    readonly replies?: Readonly<Record<string, Reply>>;
    readonly ignoresWrites?: boolean;
    readonly readsAfterWrite?: readonly ReadAfterWrite[];
  } = {},
) => {
  let remote: Remote = { ...READY, ...initial };
  const calls: ExecParams[] = [];
  const writes: Write[] = [];
  let beforeWrites = remote;
  let roundsAfterWrite = 0;
  const answerGh = (args: readonly string[]): Reply => {
    const method = args[args.indexOf('--method') + 1] ?? '';
    const path = (args.at(-1) ?? '').split('?')[0] ?? '';
    const input = args.indexOf('--input');
    const body: unknown =
      input === -1 ? undefined : JSON.parse(readFileSync(args[input + 1] ?? '', 'utf8'));
    const write = method === 'GET' ? undefined : { method, path, body };
    if (write !== undefined) {
      beforeWrites = writes.length === 0 ? remote : beforeWrites;
      writes.push(write);
    } else if (path === ROOT && writes.length > 0) {
      roundsAfterWrite += 1;
    }
    const reply = options.replies?.[method];
    if (reply !== undefined) {
      return reply;
    }
    if (write === undefined) {
      const answer = options.readsAfterWrite?.[roundsAfterWrite - 1] ?? 'fresh';
      return answer === 'fails'
        ? newHttpFailure(502, 'Server Error')
        : readRemote(answer === 'stale' ? beforeWrites : remote, path);
    }
    if (options.ignoresWrites !== true) {
      remote = writeRemote(remote, write);
    }
    return newJsonReply({ id: 101 });
  };
  const exec: ExecRunner = (params) => {
    calls.push(params);
    const reply =
      params.command === 'gh'
        ? answerGh(params.args)
        : (options.origin ?? { stdout: `git@github.com:${REPOSITORY}.git` });
    const exitCode = reply.exitCode ?? 0;
    return okAsync(
      CheckResultSchema.parse({
        status: exitCode === 0 ? 'passed' : 'failed',
        ok: exitCode === 0,
        name: params.name,
        durationMs: 1,
        exitCode,
        stdout: reply.stdout ?? '',
        stderr: reply.stderr ?? '',
      }),
    );
  };
  return {
    exec,
    calls,
    writes,
    change: (next: Partial<Remote>) => {
      remote = { ...remote, ...next };
    },
  };
};

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-repo-setup-test-')));
  tempDirs.push(dir);
  return dir;
};

const writeText = (cwd: string, path: string, content: string): void => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

const createProject = (files: Readonly<Record<string, string>> = {}): string => {
  const cwd = createTempDir();
  mkdirSync(join(cwd, '.git'));
  writeText(cwd, 'keel.config.json', '{}');
  writeText(cwd, 'apps/api/src/main.ts', 'export {};\n');
  writeText(cwd, 'apps/web/src/main.tsx', 'export {};\n');
  Object.entries(files).forEach(([path, content]) => {
    writeText(cwd, path, content);
  });
  return cwd;
};

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const PLAN: RepoSetupAction = { kind: 'plan' };
const WRITE: RepoSetupAction = { kind: 'write' };
const APPLY: RepoSetupAction = { kind: 'apply', planId: PlanIdSchema.parse('a'.repeat(64)) };
const SEED = LocalFileSchema.parse({ path: SEED_PATH, policy: 'seed', content: `${SHA}\n` });

const newTemplate = (path: string): WorkflowTemplate => ({
  path: WorkflowPathSchema.parse(path),
  content: WorkflowContentSchema.parse(WORKFLOW),
});

const createWait = () => {
  const waited: number[] = [];
  const wait: RepoSetupDependencies['wait'] = async (durationMs) => {
    waited.push(durationMs);
  };
  return { wait, waited };
};

const setup = async (params: {
  readonly exec: ExecRunner;
  readonly wait?: RepoSetupDependencies['wait'];
  readonly action?: RepoSetupAction;
  readonly cwd?: string;
  readonly repository?: string;
  readonly workflowTemplates?: RepoSetupParams['workflowTemplates'];
  readonly otherFiles?: readonly LocalFile[];
}): Promise<RepoSetupReport> => {
  const report = (
    await runRepoSetup(
      {
        cwd: DirectoryPathSchema.parse(params.cwd ?? createProject()),
        tempDir: DirectoryPathSchema.parse(createTempDir()),
        action: params.action ?? PLAN,
        workflowTemplates: params.workflowTemplates ?? [newTemplate(WORKFLOW_PATH)],
        otherFiles: params.otherFiles ?? [],
        exec: params.exec,
        repository:
          params.repository === undefined
            ? undefined
            : RepositoryNameSchema.parse(params.repository),
      },
      { wait: params.wait ?? createWait().wait },
    )
  )._unsafeUnwrap();
  return RepoSetupReportSchema.parse(JSON.parse(JSON.stringify(report)));
};

const readPlanId = (report: RepoSetupReport) =>
  PlanIdSchema.parse('planId' in report ? report.planId : undefined);

const planAndApply = async (
  github: ReturnType<typeof createGitHub>,
  afterPlan: () => void = () => undefined,
  wait: RepoSetupDependencies['wait'] = createWait().wait,
) => {
  const planId = readPlanId(await setup({ exec: github.exec }));
  afterPlan();
  return setup({ exec: github.exec, wait, action: { kind: 'apply', planId } });
};

const methodsOf = ({ writes }: ReturnType<typeof createGitHub>) =>
  writes.map(({ method, path }) => `${method} ${path}`);

const PATCH = `PATCH ${ROOT}`;
const POST = `POST ${ROOT}/rulesets`;
const PUT = `PUT ${ROOT}/rulesets/101`;

describe('runRepoSetup の予定', () => {
  it('全部が望む状態なら、none だけの予定を出す', async () => {
    const report = await setup({
      exec: createGitHub().exec,
      cwd: createProject({ [WORKFLOW_PATH]: WORKFLOW }),
    });

    expect(report).toEqual({
      command: 'repo setup',
      ok: true,
      exitCode: 0,
      mode: 'plan',
      repository: REPOSITORY,
      visibility: 'private',
      planId: expect.stringMatching(/^[0-9a-f]{64}$/),
      local: [{ path: WORKFLOW_PATH, action: 'none' }],
      github: [
        { target: 'ruleset', action: 'none', diff: [], removals: [] },
        { target: 'repository', action: 'none', diff: [] },
      ],
      blocked: [],
    });
  });

  it('適用できない理由があっても、予定を出せたので成功にし、何も書かない', async () => {
    const github = createGitHub({ rulesets: [], workflow: null, checkRuns: [] });
    const cwd = createProject();
    const report = await setup({ exec: github.exec, cwd, otherFiles: [SEED] });

    expect(report).toMatchObject({
      ok: true,
      exitCode: 0,
      mode: 'plan',
      local: [
        { path: WORKFLOW_PATH, action: 'create' },
        { path: SEED_PATH, action: 'create' },
      ],
      blocked: [
        { code: 'workflow_not_on_default_branch' },
        { code: 'required_check_not_succeeded' },
      ],
    });
    expect(github.writes).toEqual([]);
    expect(existsSync(join(cwd, '.github'))).toBe(false);
    expect(existsSync(join(cwd, SEED_PATH))).toBe(false);
  });
});

describe('runRepoSetup の適用を止める条件', () => {
  it.each([
    { title: 'Keel Verify の記録が無い', remote: { checkRuns: [] } },
    {
      title: 'Keel Verify の失敗だけがある',
      remote: { checkRuns: [{ ...SUCCEEDED, conclusion: 'failure' }] },
    },
    {
      title: '別のアプリの Keel Verify の成功だけがある',
      remote: { checkRuns: [{ ...SUCCEEDED, app: { id: 1 } }] },
    },
    {
      title: 'workflow が既定のブランチに無い',
      remote: { workflow: null },
      code: 'workflow_not_on_default_branch',
    },
    {
      title: '既定のブランチの workflow がテンプレートと違う',
      remote: { workflow: 'name: Other\n' },
      code: 'workflow_not_on_default_branch',
    },
    {
      title: 'keel という名前の Ruleset が 2 つある',
      remote: { rulesets: [newStoredRuleset(101), newStoredRuleset(102)] },
      code: 'ruleset_ambiguous',
    },
  ])(
    '$titleと、設定も Ruleset も 1 回も書かずに止まる',
    async ({ remote, code = 'required_check_not_succeeded' }) => {
      const github = createGitHub({
        repository: DRIFTED_SETTINGS,
        rulesets: [DISABLED_RULESET],
        ...remote,
      });
      const report = await planAndApply(github);

      expect(github.writes).toEqual([]);
      expect(report).toMatchObject({ ok: false, exitCode: 1, code, blocked: [{ code }] });
    },
  );

  it('予定を出した後で Keel Verify が失敗に変わったら、読み直して止まる', async () => {
    const github = createGitHub({ rulesets: [] });
    const report = await planAndApply(github, () => {
      github.change({ checkRuns: [{ ...SUCCEEDED, conclusion: 'failure' }] });
    });

    expect(github.writes).toEqual([]);
    expect(report).toMatchObject({ exitCode: 1, code: 'required_check_not_succeeded' });
  });

  it.each([
    { title: '設定', next: { repository: DRIFTED_SETTINGS } },
    { title: 'Ruleset', next: { rulesets: [DISABLED_RULESET] } },
  ])('予定を出した後で$titleが変わったら、何も書かずに止まる', async ({ next }) => {
    const github = createGitHub({ rulesets: [] });
    const report = await planAndApply(github, () => {
      github.change(next);
    });

    expect(github.writes).toEqual([]);
    expect(report).toMatchObject({ ok: false, exitCode: 2, code: 'plan_changed' });
  });

  it.each([
    { kind: 'apply' },
    { kind: 'apply', planId: 'a'.repeat(64), force: true },
    { kind: 'apply', planId: 'a'.repeat(64), skipChecks: true },
    { kind: 'write', force: true },
    { kind: 'plan', force: true },
    { kind: 'force', planId: 'a'.repeat(64) },
  ])('検査を飛ばす指定や、planId の無い適用 %o は受け付けない', (action) => {
    expect(RepoSetupActionSchema.safeParse(action).success).toBe(false);
  });

  it('適用できると確かめていない予定は、型でも書き込みに渡せない', () => {
    expectTypeOf<RepoSetupObservation>().not.toExtend<ApplicableObservation>();
    expectTypeOf<ApplicableObservation['plan']>().toExtend<RepoPlan>();
  });

  it('検査を飛ばす引数は、型にも無い', () => {
    type ApplyAction = Extract<RepoSetupAction, { readonly kind: 'apply' }>;

    expectTypeOf<keyof ApplyAction>().toEqualTypeOf<'kind' | 'planId'>();
    expectTypeOf<keyof RepoSetupParams>().toEqualTypeOf<
      'cwd' | 'tempDir' | 'repository' | 'action' | 'workflowTemplates' | 'otherFiles' | 'exec'
    >();
  });
});

describe('runRepoSetup の適用', () => {
  it.each([
    {
      title: '設定と、無い Ruleset',
      remote: { repository: DRIFTED_SETTINGS, rulesets: [] },
      expected: [PATCH, POST],
    },
    {
      title: '設定と、違う Ruleset',
      remote: { repository: DRIFTED_SETTINGS, rulesets: [DISABLED_RULESET] },
      expected: [PATCH, PUT],
    },
    { title: '設定だけ', remote: { repository: DRIFTED_SETTINGS }, expected: [PATCH] },
    { title: '無い Ruleset だけ', remote: { rulesets: [] }, expected: [POST] },
    { title: '違う Ruleset だけ', remote: { rulesets: [DISABLED_RULESET] }, expected: [PUT] },
  ])('$titleに差があれば $expected の順に書く', async ({ remote, expected }) => {
    const github = createGitHub(remote);
    const report = await planAndApply(github);

    expect(methodsOf(github)).toEqual(expected);
    expect(report).toMatchObject({
      ok: true,
      exitCode: 0,
      mode: 'applied',
      github: [{ action: 'none' }, { action: 'none' }],
    });
  });

  it('設定は差のある項目だけを、Ruleset は望む状態の全部を送る', async () => {
    const github = createGitHub({
      repository: {
        ...READY.repository,
        allow_merge_commit: false,
        delete_branch_on_merge: false,
        allow_squash_merge: false,
      },
      rulesets: [DISABLED_RULESET],
    });
    await planAndApply(github);

    expect(github.writes.map(({ body }) => body)).toEqual([
      { allow_merge_commit: true, delete_branch_on_merge: true },
      DESIRED_STATE.ruleset,
    ]);
  });

  it('差が無ければ、1 回も書かずに成功にする', async () => {
    const github = createGitHub();
    const report = await planAndApply(github);

    expect(github.writes).toEqual([]);
    expect(report).toMatchObject({ ok: true, exitCode: 0, mode: 'applied' });
  });

  it('適用した後にもう一度適用しても、何も書かない', async () => {
    const github = createGitHub({ repository: DRIFTED_SETTINGS, rulesets: [] });
    await planAndApply(github);
    const report = await planAndApply(github);

    expect(methodsOf(github)).toEqual([PATCH, POST]);
    expect(report).toMatchObject({ ok: true, mode: 'applied' });
  });

  it('適用では、手元のファイルを書かない', async () => {
    const github = createGitHub({ rulesets: [] });
    const cwd = createProject();
    const planId = readPlanId(await setup({ exec: github.exec, cwd }));
    await setup({ exec: github.exec, cwd, action: { kind: 'apply', planId } });

    expect(existsSync(join(cwd, '.github'))).toBe(false);
  });

  it('Ruleset を書けなければ、そこで止まり、残った差を出す', async () => {
    const github = createGitHub(
      { repository: DRIFTED_SETTINGS, rulesets: [] },
      { replies: { POST: newHttpFailure(422, 'Validation Failed') } },
    );
    const report = await planAndApply(github);

    expect(methodsOf(github)).toEqual([PATCH, POST]);
    expect(report).toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'apply_incomplete',
      message: expect.stringContaining('Validation Failed (HTTP 422)'),
      github: [
        { target: 'ruleset', action: 'create' },
        { target: 'repository', action: 'none' },
      ],
    });
  });

  it('設定を書けなければ、Ruleset を書かない', async () => {
    const github = createGitHub(
      { repository: DRIFTED_SETTINGS, rulesets: [] },
      { replies: { PATCH: newHttpFailure(403, 'Must have admin rights to Repository.') } },
    );
    const report = await planAndApply(github);

    expect(methodsOf(github)).toEqual([PATCH]);
    expect(report).toMatchObject({
      exitCode: 1,
      code: 'apply_incomplete',
      github: [{ action: 'create' }, { action: 'update' }],
    });
  });

  it('書けたと返っても、読み直して差が残っていれば成功にしない', async () => {
    const github = createGitHub({ rulesets: [DISABLED_RULESET] }, { ignoresWrites: true });
    const report = await planAndApply(github);

    expect(methodsOf(github)).toEqual([PUT]);
    expect(report).toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'apply_incomplete',
      github: [{ action: 'update', diff: [{ field: 'enforcement' }] }, { action: 'none' }],
    });
  });

  it('書いている間に同じ名前の Ruleset が 2 つになったら、成功にしない', async () => {
    const github = createGitHub({ repository: DRIFTED_SETTINGS });
    const report = await planAndApply({
      ...github,
      exec: (params) => {
        if (github.writes.length > 0) {
          github.change({ rulesets: [newStoredRuleset(101), newStoredRuleset(102)] });
        }
        return github.exec(params);
      },
    });

    expect(methodsOf(github)).toEqual([PATCH]);
    expect(report).toMatchObject({
      ok: false,
      code: 'apply_incomplete',
      blocked: [{ code: 'ruleset_ambiguous' }],
    });
  });

  it('書いた後に読み直せなければ成功にせず、確かめていない予定も出さない', async () => {
    const github = createGitHub({ rulesets: [] });
    const failingExec: ExecRunner = (params) =>
      github.writes.length > 0
        ? createGitHub({}, { replies: { GET: newHttpFailure(502, 'Server Error') } }).exec(params)
        : github.exec(params);
    const planId = readPlanId(await setup({ exec: github.exec }));
    const report = await setup({ exec: failingExec, action: { kind: 'apply', planId } });

    expect(methodsOf(github)).toEqual([POST]);
    expect(report).toMatchObject({ ok: false, exitCode: 1, code: 'apply_incomplete' });
    expect(report).not.toHaveProperty('github');
  });
});

describe('runRepoSetup が、書いた後に読み直す回数と待ち', () => {
  const WAITS = [1_000, 2_000, 4_000, 8_000];
  const DRIFTED = { repository: DRIFTED_SETTINGS, rulesets: [] };
  const CONVERGED = {
    ok: true,
    exitCode: 0,
    mode: 'applied',
    github: [{ action: 'none' }, { action: 'none' }],
  };

  const applyWith = async (readsAfterWrite: readonly ReadAfterWrite[]) => {
    const github = createGitHub(DRIFTED, { readsAfterWrite });
    const { wait, waited } = createWait();
    const planId = readPlanId(await setup({ exec: github.exec }));
    const planned = github.calls.length;
    const report = await setup({ exec: github.exec, wait, action: { kind: 'apply', planId } });
    const reads = github.calls.slice(planned).filter(({ args }) => args.at(-1) === ROOT);
    return {
      report,
      waited,
      writes: methodsOf(github),
      rounds: reads.filter(({ args }) => args.some((arg) => arg === 'GET')).length,
    };
  };

  it('書いた直後に望む状態が見えたら、待たずに成功にする', async () => {
    const { report, waited, rounds } = await applyWith(['fresh']);

    expect(report).toMatchObject(CONVERGED);
    expect(waited).toEqual([]);
    expect(rounds).toBe(2);
  });

  it.each([1, 2, 3, 4])(
    '書く前の答えが %i 回続いても、次に望む状態が見えたら成功にし、書き直さない',
    async (count) => {
      const { report, waited, writes, rounds } = await applyWith(
        Array.from({ length: count }, () => 'stale' as const),
      );

      expect(report).toMatchObject(CONVERGED);
      expect(waited).toEqual(WAITS.slice(0, count));
      expect(writes).toEqual([PATCH, POST]);
      expect(rounds).toBe(count + 2);
    },
  );

  it('望む状態が 1 回見えたら、後で書く前の答えに戻るとしても、もう読まない', async () => {
    const { report, waited, rounds } = await applyWith(['fresh', 'stale', 'stale']);

    expect(report).toMatchObject(CONVERGED);
    expect(waited).toEqual([]);
    expect(rounds).toBe(2);
  });

  it('5 回とも書く前の答えなら、残った差と、待って確かめる案内を付けて失敗にする', async () => {
    const { report, waited, writes, rounds } = await applyWith(
      Array.from({ length: 9 }, () => 'stale' as const),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'apply_incomplete',
      github: [{ action: 'create' }, { action: 'update' }],
    });
    expect('message' in report ? report.message : '').toBe(
      'GitHub へ書いた後に 5 回読み直しましたが、望む状態との差が残っています。GitHub の答えが書き込みに追いついていないだけのこともあるので、少し待ってから keel repo setup で予定を出して確かめてください',
    );
    expect(waited).toEqual(WAITS);
    expect(writes).toEqual([PATCH, POST]);
    expect(rounds).toBe(6);
  });

  it('読み直しに失敗したら、繰り返さずに、確かめられないと報告する', async () => {
    const { report, waited, rounds } = await applyWith(['stale', 'fails']);

    expect(report).toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'apply_incomplete',
      message: expect.stringContaining('GitHub へ書いた後の状態を確かめられません'),
    });
    expect(report).not.toHaveProperty('github');
    expect(waited).toEqual([1_000]);
    expect(rounds).toBe(3);
  });

  it.each([
    {
      title: '約束を破る',
      wait: vi.fn<RepoSetupDependencies['wait']>().mockRejectedValue(new Error('timer broken')),
    },
    {
      title: '例外を投げる',
      wait: () => {
        throw new Error('timer broken');
      },
    },
  ] satisfies readonly {
    readonly title: string;
    readonly wait: RepoSetupDependencies['wait'];
  }[])('待つ関数が$titleときも、例外にせず、確かめられないと報告する', async ({ wait }) => {
    const github = createGitHub(DRIFTED, { readsAfterWrite: ['stale'] });
    const report = await planAndApply(github, undefined, wait);

    expect(report).toEqual({
      command: 'repo setup',
      ok: false,
      exitCode: 1,
      code: 'apply_incomplete',
      message: 'GitHub へ書いた後の状態を確かめられません: timer broken',
    });
  });

  it.each([
    { title: '適用できない理由がある', remote: { ...DRIFTED, checkRuns: [] }, ok: false },
    {
      title: '予定を出した後で状態が変わった',
      remote: DRIFTED,
      next: { rulesets: [DISABLED_RULESET] },
      ok: false,
    },
    { title: '差が無い', remote: {}, ok: true },
  ])('$titleときは、待たない', async ({ remote, next = {}, ok }) => {
    const github = createGitHub(remote);
    const { wait, waited } = createWait();
    const report = await planAndApply(
      github,
      () => {
        github.change(next);
      },
      wait,
    );

    expect(report.ok).toBe(ok);
    expect(github.writes).toEqual([]);
    expect(waited).toEqual([]);
  });

  it.each([PLAN, WRITE])('$kind では、差があっても待たない', async (action) => {
    const { wait, waited } = createWait();
    const report = await setup({ exec: createGitHub(DRIFTED).exec, wait, action });

    expect(report.ok).toBe(true);
    expect(waited).toEqual([]);
  });

  it('待つ関数の既定は、本物のタイマーで待ち終わる', async () => {
    await expect(waitForTimer(DurationMsSchema.parse(1))).resolves.toBeUndefined();
  });

  it('待つ関数の既定は、渡した長さが過ぎるまで終わらない', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const finished = vi.fn();
    const waiting = waitForTimer(DurationMsSchema.parse(8_000)).then(finished);

    await vi.advanceTimersByTimeAsync(7_999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalledOnce();
    await waiting;
  });

  it('待つ関数を渡さなければ、読み直す前に、決めた長さだけ本当に待つ', async () => {
    const github = createGitHub(DRIFTED, { readsAfterWrite: ['stale'] });
    const planId = readPlanId(await setup({ exec: github.exec }));
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const finished = vi.fn();
    const applying = runRepoSetup({
      cwd: DirectoryPathSchema.parse(createProject()),
      tempDir: DirectoryPathSchema.parse(createTempDir()),
      action: { kind: 'apply', planId },
      workflowTemplates: [newTemplate(WORKFLOW_PATH)],
      otherFiles: [],
      exec: github.exec,
    }).map(finished);

    await vi.advanceTimersByTimeAsync(0);
    const callsBeforeWait = github.calls.length;
    await vi.advanceTimersByTimeAsync(999);
    expect(methodsOf(github)).toEqual([PATCH, POST]);
    expect(github.calls).toHaveLength(callsBeforeWait);
    expect(finished).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(github.calls.length).toBeGreaterThan(callsBeforeWait);
    expect(finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'applied' }));
    await applying;
  });

  it('外から渡せる依存は、待つ関数だけである', () => {
    expectTypeOf<keyof RepoSetupDependencies>().toEqualTypeOf<'wait'>();
  });
});

describe('runRepoSetup の手元への書き込み', () => {
  const OTHER = 'name: Other\n';

  it.each([
    { title: 'exact が無い', path: WORKFLOW_PATH, before: null, after: WORKFLOW, action: 'create' },
    {
      title: 'exact が同じ',
      path: WORKFLOW_PATH,
      before: WORKFLOW,
      after: WORKFLOW,
      action: 'none',
    },
    {
      title: 'exact が違う',
      path: WORKFLOW_PATH,
      before: OTHER,
      after: WORKFLOW,
      action: 'update',
    },
    {
      title: 'seed が無い',
      path: SEED_PATH,
      before: null,
      after: SEED.content,
      action: 'create',
    },
    { title: 'seed がある', path: SEED_PATH, before: OTHER, after: OTHER, action: 'none' },
  ])('$titleときは $action になる', async ({ path, before, after, action }) => {
    const github = createGitHub({ repository: DRIFTED_SETTINGS, rulesets: [], checkRuns: [] });
    const cwd = createProject(before === null ? {} : { [path]: before });
    const report = await setup({ exec: github.exec, cwd, action: WRITE, otherFiles: [SEED] });

    expect(readFileSync(join(cwd, path), 'utf8')).toBe(after);
    expect(report).toMatchObject({
      ok: true,
      exitCode: 0,
      mode: 'written',
      local: expect.arrayContaining([{ path, action }]),
    });
    expect(github.writes).toEqual([]);
  });

  it('2 回目は、全部 none で、ファイルに触らない', async () => {
    const { exec } = createGitHub();
    const cwd = createProject();
    const paths = [WORKFLOW_PATH, SEED_PATH].map((path) => join(cwd, path));
    await setup({ exec, cwd, action: WRITE, otherFiles: [SEED] });
    paths.forEach((path) => {
      utimesSync(path, 1_000, 1_000);
    });
    const report = await setup({ exec, cwd, action: WRITE, otherFiles: [SEED] });

    expect(report).toMatchObject({ local: [{ action: 'none' }, { action: 'none' }] });
    expect(paths.map((path) => statSync(path).mtimeMs)).toEqual([1_000_000, 1_000_000]);
  });

  it('ファイルがリンクなら、リンクの先へ書かずに失敗する', async () => {
    const outside = join(createTempDir(), 'outside.yml');
    writeFileSync(outside, OTHER);
    const cwd = createProject({ '.github/workflows/ci.yml': OTHER });
    symlinkSync(outside, join(cwd, WORKFLOW_PATH));
    const report = await setup({ exec: createGitHub().exec, cwd, action: WRITE });

    expect(report).toMatchObject({ ok: false, exitCode: 2, code: 'local_path_invalid' });
    expect(report).toHaveProperty(
      'message',
      expect.stringContaining(`${WORKFLOW_PATH} がシンボリックリンク`),
    );
    expect(readFileSync(outside, 'utf8')).toBe(OTHER);
  });

  it('先の無いリンクでも、無いファイルとして扱わない', async () => {
    const outside = join(createTempDir(), 'missing');
    const cwd = createProject();
    symlinkSync(outside, join(cwd, SEED_PATH));
    const report = await setup({
      exec: createGitHub().exec,
      cwd,
      action: WRITE,
      otherFiles: [SEED],
    });

    expect(report).toMatchObject({ code: 'local_path_invalid' });
    expect(existsSync(outside)).toBe(false);
    expect(existsSync(join(cwd, WORKFLOW_PATH))).toBe(false);
  });

  it('途中のディレクトリがリンクなら、リンクの先へ書かずに失敗する', async () => {
    const outside = createTempDir();
    const cwd = createProject({ '.github/CODEOWNERS': '' });
    symlinkSync(outside, join(cwd, '.github/workflows'));
    const report = await setup({ exec: createGitHub().exec, cwd, action: WRITE });

    expect(report).toMatchObject({ ok: false, exitCode: 2, code: 'local_path_invalid' });
    expect(report).toHaveProperty(
      'message',
      expect.stringContaining('.github/workflows がシンボリックリンク'),
    );
    expect(existsSync(join(outside, 'keel-verify.yml'))).toBe(false);
  });

  it('書けないディレクトリがあれば、そこで止まって失敗にする', async () => {
    const cwd = createProject({ '.github/CODEOWNERS': '' });
    chmodSync(join(cwd, '.github'), 0o500);
    const report = await setup({
      exec: createGitHub().exec,
      cwd,
      action: WRITE,
      otherFiles: [SEED],
    });
    chmodSync(join(cwd, '.github'), 0o700);

    expect(report).toMatchObject({ ok: false, exitCode: 1, code: 'write_incomplete' });
    expect(existsSync(join(cwd, SEED_PATH))).toBe(false);
  });

  it('ディレクトリの場所にファイルがあれば、書かずに失敗する', async () => {
    const cwd = createProject({ '.github/workflows': OTHER });
    const report = await setup({ exec: createGitHub().exec, cwd, action: WRITE });

    expect(report).toMatchObject({ exitCode: 2, code: 'local_path_invalid' });
    expect(readFileSync(join(cwd, '.github/workflows'), 'utf8')).toBe(OTHER);
  });

  it.each([
    '../outside.txt',
    'docs/../../outside.txt',
    '/etc/hosts',
    './file.txt',
    'docs//file.txt',
    'docs/',
    'docs\\..\\file.txt',
    '.git/hooks/pre-commit',
    '.GIT/config',
    'file\0.txt',
    '',
  ])('リポジトリの中のファイルと言えないパス %j は受け付けない', (path) => {
    expect(LocalFilePathSchema.safeParse(path).success).toBe(false);
    expect(LocalFileSchema.safeParse({ path, policy: 'seed', content: '' }).success).toBe(false);
  });

  it.each([WORKFLOW_PATH, SEED_PATH, '.gitignore', 'docs/a..b.md'])(
    'リポジトリの中のパス %s は受け付ける',
    (path) => {
      expect(LocalFilePathSchema.safeParse(path).success).toBe(true);
    },
  );
});

describe('runRepoSetup に渡す、手元に置くファイルの一覧', () => {
  const OTHER = 'name: Other\n';
  const UPPER_WORKFLOW_PATH = '.github/workflows/KEEL-Verify.yml';
  const newSeed = (path: string): LocalFile =>
    LocalFileSchema.parse({ path, policy: 'seed', content: 'seed\n' });

  const runAll = async (params: {
    readonly workflowTemplates?: RepoSetupParams['workflowTemplates'];
    readonly otherFiles: readonly LocalFile[];
  }) => {
    const { exec, calls } = createGitHub({ repository: DRIFTED_SETTINGS, rulesets: [] });
    const cwd = createProject({ [WORKFLOW_PATH]: OTHER });
    const before = readdirSync(cwd, { recursive: true });
    const reports = [
      await setup({ exec, cwd, ...params }),
      await setup({ exec, cwd, ...params, action: WRITE }),
      await setup({ exec, cwd, ...params, action: APPLY }),
    ];
    expect(calls).toEqual([]);
    expect(readdirSync(cwd, { recursive: true })).toEqual(before);
    expect(readFileSync(join(cwd, WORKFLOW_PATH), 'utf8')).toBe(OTHER);
    return reports;
  };

  const newRefusal = (problem: string) => ({
    command: 'repo setup',
    ok: false,
    exitCode: 2,
    code: 'invalid_options',
    message: `手元に置くファイルの一覧を使えません: ${problem}`,
  });

  it.each([
    {
      title: 'workflow とほかのファイル',
      otherFiles: [newSeed(WORKFLOW_PATH)],
      paths: [WORKFLOW_PATH, WORKFLOW_PATH],
    },
    {
      title: '大文字と小文字だけが違う、workflow とほかのファイル',
      otherFiles: [SEED, newSeed(UPPER_WORKFLOW_PATH)],
      paths: [WORKFLOW_PATH, UPPER_WORKFLOW_PATH],
    },
    {
      title: 'ほかのファイルの 2 つ',
      otherFiles: [SEED, newSeed(SEED_PATH)],
      paths: [SEED_PATH, SEED_PATH],
    },
    {
      title: '大文字と小文字だけが違う、ほかのファイルの 2 つ',
      otherFiles: [newSeed('docs/a.md'), SEED, newSeed('DOCS/A.md')],
      paths: ['docs/a.md', 'DOCS/A.md'],
    },
    {
      title: 'workflow の 2 つ',
      workflowTemplates: [newTemplate(WORKFLOW_PATH), newTemplate(WORKFLOW_PATH)],
      otherFiles: [SEED],
      paths: [WORKFLOW_PATH, WORKFLOW_PATH],
    },
    {
      title: '大文字と小文字だけが違う、workflow の 2 つ',
      workflowTemplates: [newTemplate(WORKFLOW_PATH), newTemplate(UPPER_WORKFLOW_PATH)],
      otherFiles: [SEED],
      paths: [WORKFLOW_PATH, UPPER_WORKFLOW_PATH],
    },
  ] satisfies readonly {
    readonly title: string;
    readonly workflowTemplates?: RepoSetupParams['workflowTemplates'];
    readonly otherFiles: readonly LocalFile[];
    readonly paths: readonly string[];
  }[])(
    '同じパスが 2 回あれば、gh も git も呼ばず、何も書かずに断る（$title）',
    async ({ title: _title, paths, ...params }) => {
      const reports = await runAll(params);

      expect(reports).toEqual(
        reports.map(() =>
          newRefusal(
            `同じパスが 2 回以上あります（大文字と小文字の違いは区別しません）: ${paths.join(', ')}`,
          ),
        ),
      );
    },
  );

  it('決めた形に無い項目が付いた要素は、重複とは別の文で断る', async () => {
    const withNote = { ...SEED, note: 'x' };
    const reports = await runAll({ otherFiles: [withNote] });

    expect(reports).toEqual(
      reports.map(() =>
        newRefusal("要素 1 が決めた形に合いません（Unrecognized key(s) in object: 'note'）"),
      ),
    );
  });

  it('重複を確かめていない一覧は、型でも渡せない', () => {
    expectTypeOf<RepoSetupContext['files']>().toEqualTypeOf<LocalFileList>();
    expectTypeOf<readonly LocalFile[]>().not.toExtend<LocalFileList>();
  });
});

describe('writeLocalFiles に渡した予定が、もう古いとき', () => {
  const OTHER = 'name: Other\n';

  const writeStale = (cwd: string) =>
    writeLocalFiles(
      {
        project: {
          kind: 'project',
          root: DirectoryPathSchema.parse(cwd),
          apps: new Set(['api']),
          repository: { kind: 'root' },
        },
        files: LocalFileListSchema.parse([SEED]),
      },
      RepoPlanSchema.parse({
        repository: REPOSITORY,
        visibility: 'private',
        planId: 'a'.repeat(64),
        local: [{ path: SEED_PATH, action: 'create' }],
        github: [],
        blocked: [],
      }),
    );

  it('無いはずのファイルがあれば、上書きせずに失敗する', () => {
    const cwd = createProject({ [SEED_PATH]: OTHER });

    expect(writeStale(cwd)._unsafeUnwrapErr()).toMatchObject({
      code: 'write_incomplete',
      message: expect.stringContaining(`${SEED_PATH} を書けません: EEXIST`),
    });
    expect(readFileSync(join(cwd, SEED_PATH), 'utf8')).toBe(OTHER);
  });

  it('無いはずの場所にリンクがあれば、リンクの先を変えずに失敗する', () => {
    const outside = join(createTempDir(), 'outside.txt');
    writeFileSync(outside, OTHER);
    const cwd = createProject();
    symlinkSync(outside, join(cwd, SEED_PATH));

    expect(writeStale(cwd)._unsafeUnwrapErr()).toMatchObject({ code: 'write_incomplete' });
    expect(readFileSync(outside, 'utf8')).toBe(OTHER);
  });

  it('無いはずの場所に先の無いリンクがあれば、リンクの先に作らずに失敗する', () => {
    const outside = join(createTempDir(), 'missing');
    const cwd = createProject();
    symlinkSync(outside, join(cwd, SEED_PATH));

    expect(writeStale(cwd)._unsafeUnwrapErr()).toMatchObject({ code: 'write_incomplete' });
    expect(existsSync(outside)).toBe(false);
  });
});

describe('runRepoSetup のリポジトリ名', () => {
  it.each([
    `git@github.com:${REPOSITORY}.git`,
    `https://github.com/${REPOSITORY}`,
    `https://github.com/${REPOSITORY}.git`,
    `ssh://git@github.com/${REPOSITORY}.git`,
  ])('origin が %s なら、そのリポジトリを読む', async (url) => {
    const github = createGitHub({}, { origin: { stdout: url } });
    const report = await setup({ exec: github.exec });

    expect(report).toMatchObject({ ok: true, repository: REPOSITORY });
    expect(github.calls[0]).toMatchObject({
      command: 'git',
      args: ['remote', 'get-url', 'origin'],
    });
  });

  it.each([
    { title: 'github.com ではない', origin: { stdout: `git@gitlab.com:${REPOSITORY}.git` } },
    {
      title: 'github.com で始まる別のホスト',
      origin: { stdout: `https://github.com.example.com/${REPOSITORY}` },
    },
    { title: '手元のパス', origin: { stdout: '/srv/git/example-app.git' } },
    {
      title: 'origin が無い',
      origin: { exitCode: 2, stderr: "error: No such remote 'origin'" },
    },
    { title: 'git が無い', origin: { exitCode: 127, stderr: 'spawn git ENOENT' } },
  ])('$titleなら、GitHub を呼ばずに --repo を案内する', async ({ origin }) => {
    const github = createGitHub({}, { origin });
    const report = await setup({ exec: github.exec });

    expect(report).toMatchObject({ ok: false, exitCode: 2, code: 'invalid_options' });
    expect(report).toHaveProperty('message', expect.stringContaining('--repo'));
    expect(github.calls.map(({ command }) => command)).toEqual(['git']);
  });

  it('読めない URL に入っている認証の情報を、報告に出さない', async () => {
    const origin = { stdout: `https://user:example-password@github.com/${REPOSITORY}` };
    const report = await setup({ exec: createGitHub({}, { origin }).exec });

    expect(report).toMatchObject({ code: 'invalid_options' });
    expect(JSON.stringify(report)).not.toContain('example-password');
  });

  it('リポジトリ名を渡されたら、git を呼ばない', async () => {
    const github = createGitHub();
    await setup({ exec: github.exec, repository: REPOSITORY });

    expect(new Set(github.calls.map(({ command }) => command))).toEqual(new Set(['gh']));
  });
});

describe('runRepoSetup を実行できない場所と状態', () => {
  const createWithoutGit = (): string => {
    const cwd = createProject();
    rmSync(join(cwd, '.git'), { recursive: true });
    return cwd;
  };

  it.each([
    { title: 'keel 自身', newCwd: () => keelRoot, actions: [PLAN, APPLY] },
    {
      title: '案件の下位のディレクトリ',
      newCwd: () => join(createProject(), 'apps'),
      actions: [PLAN, WRITE, APPLY],
    },
    {
      title: 'git リポジトリではない案件',
      newCwd: createWithoutGit,
      actions: [PLAN, WRITE, APPLY],
    },
  ])('$titleでは、gh も git も呼ばずに終わる', async ({ newCwd, actions }) => {
    const { exec, calls } = createGitHub();
    const cwd = newCwd();
    const reports = await Promise.all(actions.map(async (action) => setup({ exec, cwd, action })));

    expect(reports).toEqual(
      reports.map(() => expect.objectContaining({ ok: false, exitCode: 2, code: 'project_shape' })),
    );
    expect(calls).toEqual([]);
  });

  it.each([
    { reply: { exitCode: 127, stderr: 'spawn gh ENOENT' }, code: 'gh_unavailable' },
    { reply: { exitCode: 4, stderr: 'gh auth login' }, code: 'gh_unauthenticated' },
    { reply: newHttpFailure(403, 'Forbidden'), code: 'permission_denied' },
    { reply: newHttpFailure(502, 'Server Error'), code: 'unverified' },
  ])('GitHub を読めなければ $code になり、手元にも書かない', async ({ reply, code }) => {
    const { exec, writes } = createGitHub({}, { replies: { GET: reply } });
    const cwd = createProject();
    const reports = [
      await setup({ exec, cwd }),
      await setup({ exec, cwd, action: WRITE }),
      await setup({ exec, cwd, action: APPLY }),
    ];

    expect(reports).toEqual(
      reports.map(() => expect.objectContaining({ ok: false, exitCode: 3, code })),
    );
    expect(writes).toEqual([]);
    expect(existsSync(join(cwd, '.github'))).toBe(false);
  });
});
