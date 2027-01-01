import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { QaFilePathSchema, QaRunIdSchema, QaRunReportSchema, QaShaSchema } from './qa.type.ts';
import {
  newQaEvidenceArchive,
  newQaEvidenceAssetName,
  renderQaEvidenceJson,
} from './qa-evidence.ts';
import {
  QaEvidenceHistorySchema,
  type QaEvidenceKind,
  QaEvidencePathSchema,
} from './qa-evidence.type.ts';
import { describeQaEvidenceAudienceIssue } from './qa-evidence-audience.ts';
import type { QaPublicEvidence } from './qa-evidence-audience.type.ts';
import { describeQaEvidencePublishIssue, publishQaEvidence } from './qa-evidence-release.ts';
import {
  GhImmutableReleasesSchema,
  GhReleaseSchema,
  type QaEvidencePublishIssue,
} from './qa-evidence-release.type.ts';
import { GITHUB_ENV_NAMES } from './qa-gh.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { QaRepositoryNameSchema } from './qa-report-command.type.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const HEAD = 'a1'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const RUN_ID = 'qr_20261231_235959_00000001';
const ASSET = `keel-qa-evidence_${RUN_ID}.tar`;
const TAG = 'qa-evidence-2026-12';
const API = 'https://api.github.com/repos/example/app/releases';

const report = QaRunReportSchema.parse({
  schema: 'keel.qa.run/v1',
  command: 'keel qa run',
  ok: true,
  exitCode: 0,
  category: 'ok',
  runId: RUN_ID,
  git: { sha: HEAD, dirty: false },
  env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
  phases: [],
  guard: {
    ok: true,
    qaSha: QA_SHA,
    protectedDiff: [],
    executedEqualsListed: true,
    allExpectedPassed: true,
    skipped: 0,
  },
  tests: {
    listed: 1,
    executed: 1,
    passed: 1,
    failed: 0,
    skipped: 0,
    failedIds: [],
    pending: [],
    titleWarnings: [],
    failures: [],
    cases: [
      {
        testId: 'C01',
        title: 'C01',
        featureId: null,
        category: null,
        oracle: null,
        oracleKind: null,
        expectation: null,
        pending: [],
        file: 'e2e/qa/invoices.list.qa.spec.ts',
        line: 1,
        status: 'passed',
        durationMs: 1,
      },
    ],
  },
  coverage: {
    status: 'evaluated',
    total: 0,
    covered: [],
    mismatched: [],
    untested: [],
    unreadable: [],
  },
  error: null,
  teardown: { ok: true },
});

const history = QaEvidenceHistorySchema.parse({
  status: 'evaluated',
  mark: { attempts: 1, flaky: 0, firstFailRunId: null },
  attempts: [
    {
      runId: RUN_ID,
      startedAt: '2026-12-31T23:59:59.000Z',
      outcome: classifyQaReportVerdict(report),
      failedTestIds: [],
    },
  ],
  flakyTestIds: [],
  unfinished: 0,
  outOfScope: { otherProject: 0, partial: 0, withoutQaSha: 0, dirty: 0, stoppedBeforeTest: 0 },
  brokenRuns: [],
});

const newArchive = (kind: QaEvidenceKind, runId = RUN_ID) =>
  newQaEvidenceArchive({
    kind,
    runId: QaRunIdSchema.parse(runId),
    headSha: QaShaSchema.parse(HEAD),
    qaSha: QaShaSchema.parse(QA_SHA),
    items: [
      { path: 'qa.json', value: report },
      { path: 'attempts.json', value: history },
    ].map(({ path, value }) => ({
      path: QaEvidencePathSchema.parse(path),
      testId: null,
      content: Buffer.from(
        Buffer.from(renderQaEvidenceJson(value)).toString('utf8').replaceAll(RUN_ID, runId),
      ),
    })),
    dropped: [],
  });

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createFile = (
  params: {
    readonly kind?: QaEvidenceKind;
    readonly name?: string;
    readonly content?: string | Uint8Array;
  } = {},
) => {
  const directory = mkdtempSync(join(tmpdir(), 'keel-qa-evidence-release-'));
  tempDirs.push(directory);
  const path = join(directory, params.name ?? newQaEvidenceAssetName(report.runId));
  const content = params.content ?? newArchive(params.kind ?? 'full').content;
  writeFileSync(path, content);
  return { directory, path, content: readFileSync(path) };
};

const newDigest = (content: Uint8Array): string =>
  `sha256:${createHash('sha256').update(content).digest('hex')}`;

type FakeAsset = {
  readonly name: string;
  readonly size: number;
  readonly digest: string | null;
  readonly state: string;
  readonly url?: string;
};

type FakeRelease = {
  readonly isDraft: boolean;
  readonly isImmutable: boolean;
  readonly assets: readonly FakeAsset[];
};

type FakeOutput = {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
};

type FakeCommand =
  'repo view' | 'release view' | 'release create' | 'release upload' | 'immutable-releases';

const EMPTY: FakeRelease = { isDraft: false, isImmutable: false, assets: [] };
const NOT_FOUND: FakeOutput = { exitCode: 1, stderr: 'release not found' };

const newAsset = (content: Uint8Array, overrides: Partial<FakeAsset> = {}): FakeAsset => ({
  name: ASSET,
  size: content.length,
  digest: newDigest(content),
  state: 'uploaded',
  ...overrides,
});

const createGitHub = (
  params: {
    readonly release?: FakeRelease;
    readonly visibility?: string;
    readonly immutableReleases?: FakeOutput;
    readonly created?: FakeRelease | null;
    readonly store?: (asset: FakeAsset) => readonly FakeAsset[];
    readonly failures?: Partial<Record<FakeCommand, FakeOutput>>;
    readonly beforeCreate?: FakeRelease;
    readonly beforeUpload?: FakeRelease;
  } = {},
): {
  readonly exec: ExecRunner;
  readonly calls: ExecParams[];
  readonly listCommands: () => readonly string[];
} => {
  const calls: ExecParams[] = [];
  const releases = new Map<string, FakeRelease>(
    params.release === undefined ? [] : [[TAG, params.release]],
  );
  const store = params.store ?? ((asset: FakeAsset) => [asset]);

  const answer = ({ args, cwd }: ExecParams, command: FakeCommand): FakeOutput => {
    const tag = args[4] ?? '';
    const release = releases.get(tag);
    if (command === 'release create' && params.beforeCreate !== undefined) {
      releases.set(tag, params.beforeCreate);
    }
    if (command === 'release upload' && params.beforeUpload !== undefined) {
      releases.set(tag, params.beforeUpload);
    }
    const failure = params.failures?.[command];
    if (failure !== undefined) {
      return failure;
    }
    switch (command) {
      case 'repo view':
        return {
          stdout: JSON.stringify({
            nameWithOwner: 'example/app',
            visibility: params.visibility ?? 'PRIVATE',
            viewerPermission: 'WRITE',
          }),
        };
      case 'immutable-releases':
        return params.immutableReleases ?? { stdout: '{"enabled":false}' };
      case 'release view':
        return release === undefined
          ? NOT_FOUND
          : {
              stdout: JSON.stringify({
                ...release,
                assets: release.assets.map((asset) => ({
                  url: `https://github.com/example/app/releases/download/${tag}/${asset.name}`,
                  ...asset,
                  contentType: 'application/x-tar',
                })),
              }),
            };
      case 'release create':
        if (params.created !== null) {
          releases.set(tag, params.created ?? EMPTY);
        }
        return { stdout: `https://github.com/example/app/releases/tag/${tag}` };
      case 'release upload': {
        const name = args[5] ?? '';
        const content = readFileSync(join(cwd, name));
        releases.set(tag, {
          ...(release ?? EMPTY),
          assets: [...(release?.assets ?? []), ...store(newAsset(content, { name }))],
        });
        return {};
      }
    }
  };

  const nameCommand = ({ args }: ExecParams): FakeCommand => {
    const line = args.slice(2).join(' ');
    return line.startsWith('api ')
      ? 'immutable-releases'
      : line.startsWith('repo view ')
        ? 'repo view'
        : line.startsWith('release view ')
          ? 'release view'
          : line.startsWith('release create ')
            ? 'release create'
            : 'release upload';
  };

  return {
    calls,
    listCommands: () => calls.map(nameCommand),
    exec: (call) => {
      calls.push(call);
      const output = answer(call, nameCommand(call));
      const exitCode = output.exitCode ?? 0;
      return okAsync(
        CheckResultSchema.parse({
          status: exitCode === 0 ? 'passed' : 'failed',
          ok: exitCode === 0,
          name: call.name,
          durationMs: 1,
          exitCode,
          stdout: output.stdout ?? '',
          stderr: output.stderr ?? '',
        }),
      );
    },
  };
};

const publish = async (
  github: { readonly exec: ExecRunner },
  path: string,
  publicEvidence: QaPublicEvidence | null = null,
) =>
  publishQaEvidence(
    {
      cwd: DirectoryPathSchema.parse('/project'),
      repository: QaRepositoryNameSchema.parse('example/app'),
      publicEvidence,
      file: QaFilePathSchema.parse(path),
    },
    { exec: github.exec },
  );

const failPublish = async (
  github: { readonly exec: ExecRunner },
  path = createFile().path,
): Promise<QaEvidencePublishIssue> => (await publish(github, path))._unsafeUnwrapErr();

const newReceipt = (content: Uint8Array, method: 'uploaded' | 'reused') => ({
  decision: 'published',
  method,
  audience: {
    decision: 'allowed',
    repository: 'example/app',
    visibility: 'PRIVATE',
    kind: 'full',
  },
  tag: TAG,
  kind: 'full',
  assetName: ASSET,
  bytes: content.length,
  sha256: newDigest(content).slice('sha256:'.length),
  url: `https://github.com/example/app/releases/download/${TAG}/${ASSET}`,
});

const answerViewAt = (
  github: { readonly exec: ExecRunner },
  at: number,
  output: { readonly exitCode: number; readonly stderr: string },
): { readonly exec: ExecRunner; readonly names: string[] } => {
  const names: string[] = [];
  return {
    names,
    exec: (call) => {
      names.push(call.name);
      const isTarget =
        call.name === 'gh release view' && names.filter((name) => name === call.name).length === at;
      return isTarget
        ? okAsync(
            CheckResultSchema.parse({
              status: 'failed',
              ok: false,
              name: call.name,
              durationMs: 1,
              stdout: '',
              ...output,
            }),
          )
        : github.exec(call);
    },
  };
};

const RATE_LIMITED = { exitCode: 1, stderr: 'HTTP 429: Too Many Requests' };
const VANISHED = { exitCode: 1, stderr: 'release not found' };
const VIEW_RATE_LIMITED = { code: 'gh_rate_limited', command: 'release view', httpStatus: 429 };

describe('publishQaEvidence の流れ', () => {
  it('gh の呼び出しは、引数・場所・制限時間・環境変数まで、決まったものだけにする', async () => {
    const github = createGitHub();
    const { path, directory } = createFile();
    await publish(github, path);

    const newCall = (args: readonly string[], overrides = {}) => ({
      name: `gh ${args[0] === 'api' ? 'api' : args.slice(0, 2).join(' ')}`,
      command: 'env',
      args: ['GH_PAGER=cat', 'gh', ...args],
      cwd: directory,
      timeoutMs: 60_000,
      passEnv: GITHUB_ENV_NAMES,
      ...overrides,
    });
    const repo = ['--repo', 'example/app'];
    const view = newCall(['release', 'view', TAG, ...repo, '--json', 'isDraft,isImmutable,assets']);
    const create = [
      'release',
      'create',
      TAG,
      ...repo,
      '--prerelease',
      '--latest=false',
      '--title',
      TAG,
      '--notes',
      'keel qa report が保存した QA の証跡です。製品の版ではありません。QA のコメントから参照しているので、消さないでください。',
    ];
    expect(github.calls).toEqual([
      newCall(
        ['repo', 'view', 'example/app', '--json', 'nameWithOwner,visibility,viewerPermission'],
        { cwd: '/project' },
      ),
      view,
      newCall(['api', 'repos/example/app/immutable-releases']),
      newCall(create),
      view,
      newCall(['release', 'upload', TAG, ASSET, ...repo], { timeoutMs: 600_000 }),
      view,
    ]);
  });

  it('控えの URL は、組み立てずに GitHub の答えをそのまま使う', async () => {
    const url = 'https://ghe.example.com/moved/asset.tar';
    const { path, content } = createFile();
    const reused = createGitHub({ release: { ...EMPTY, assets: [newAsset(content, { url })] } });
    const uploaded = createGitHub({ store: (asset) => [{ ...asset, url }] });

    expect((await publish(reused, path))._unsafeUnwrap()).toEqual({
      ...newReceipt(content, 'reused'),
      url,
    });
    expect((await publish(uploaded, path))._unsafeUnwrap()).toEqual({
      ...newReceipt(content, 'uploaded'),
      url,
    });
  });

  it('同じ名前のアセットが何番目にあっても見つける', async () => {
    const { path, content } = createFile();
    const others = Array.from({ length: 4 }, (_, index) =>
      newAsset(Buffer.from('x'), { name: `other-${index}.tar` }),
    );
    const results = await Promise.all(
      [0, 2, 4].map((at) => {
        const assets = [...others.slice(0, at), newAsset(content), ...others.slice(at)];
        return publish(createGitHub({ release: { ...EMPTY, assets } }), path);
      }),
    );
    results.forEach((result) => {
      expect(result._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
    });
  });

  it('Release が無ければ作り、上げてから GitHub の答えと照合して、控えを返す', async () => {
    const github = createGitHub();
    const { path, content } = createFile();

    const result = await publish(github, path);

    expect(result._unsafeUnwrap()).toEqual(newReceipt(content, 'uploaded'));
    expect(github.listCommands()).toEqual([
      'repo view',
      'release view',
      'immutable-releases',
      'release create',
      'release view',
      'release upload',
      'release view',
    ]);
  });

  it('Release とリポジトリの設定は、投稿先のリポジトリを名指しして、読むだけの呼び方で調べる', async () => {
    const github = createGitHub();
    await publish(github, createFile().path);
    const linesOf = (name: string): readonly string[] =>
      github.calls.filter((call) => call.name === name).map(({ args }) => args.slice(1).join(' '));
    const view = `gh release view ${TAG} --repo example/app --json isDraft,isImmutable,assets`;

    expect(linesOf('gh api')).toEqual(['gh api repos/example/app/immutable-releases']);
    expect(linesOf('gh release view')).toEqual([view, view, view]);
  });

  it('その月の Release があれば、証跡でないアセットが混ざっていても、作らずに上げる', async () => {
    const other = newAsset(Buffer.from('other'), { name: 'notes.txt' });
    const github = createGitHub({ release: { ...EMPTY, assets: [other] } });
    const { path, content } = createFile();

    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'uploaded'));
    expect(github.listCommands()).toEqual([
      'repo view',
      'release view',
      'release upload',
      'release view',
    ]);
  });

  it('Release は、最新の版にしないプレリリースとして、実行した月のタグで作る', async () => {
    const github = createGitHub();
    await publish(github, createFile().path);

    const create = github.calls.find(({ name }) => name === 'gh release create')?.args ?? [];
    expect(create).toEqual([
      'GH_PAGER=cat',
      'gh',
      'release',
      'create',
      TAG,
      '--repo',
      'example/app',
      '--prerelease',
      '--latest=false',
      '--title',
      TAG,
      '--notes',
      expect.stringContaining('消さないでください'),
    ]);
  });

  it('上書きの指定を付けず、ファイルのあるディレクトリで名前だけを渡し、10 分まで待つ', async () => {
    const github = createGitHub({ release: EMPTY });
    const { path, directory } = createFile();
    await publish(github, path);

    const upload = github.calls.find(({ name }) => name === 'gh release upload');
    expect(upload?.args).toEqual([
      'GH_PAGER=cat',
      'gh',
      'release',
      'upload',
      TAG,
      ASSET,
      '--repo',
      'example/app',
    ]);
    expect(upload?.cwd).toBe(directory);
    expect(upload?.timeoutMs).toBe(600_000);
    expect(github.calls.flatMap(({ args }) => args)).not.toContain('--clobber');
  });

  it('続けて 2 回呼ぶと、2 回目は上げずに同じ控えを返す', async () => {
    const github = createGitHub();
    const { path, content } = createFile();
    await publish(github, path);
    const before = github.calls.length;

    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
    expect(github.listCommands().slice(before)).toEqual(['repo view', 'release view']);
  });

  it('ほかの実行が先に Release を作っていたら、作り直さずに続ける', async () => {
    const github = createGitHub({
      beforeCreate: EMPTY,
      failures: {
        'release create': {
          exitCode: 1,
          stderr: `HTTP 422: Validation Failed (${API})\nRelease.tag_name already exists`,
        },
      },
    });
    const { path, content } = createFile();

    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'uploaded'));
    expect(github.listCommands()).toEqual([
      'repo view',
      'release view',
      'immutable-releases',
      'release create',
      'release view',
      'release upload',
      'release view',
    ]);
  });
});

describe('publishQaEvidence のアップロードの失敗', () => {
  const alreadyExists: FakeOutput = {
    exitCode: 1,
    stderr: `asset under the same name already exists: [${ASSET}]`,
  };

  const UPLOADED_AND_VIEWED = ['repo view', 'release view', 'release upload', 'release view'];

  it('ほかの実行が同じまとめを先に上げていたら、上げ直さずに、使い回しの控えを返す', async () => {
    const { path, content } = createFile();
    const github = createGitHub({
      release: EMPTY,
      beforeUpload: { ...EMPTY, assets: [newAsset(content)] },
      failures: { 'release upload': alreadyExists },
    });

    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
    expect(github.listCommands()).toEqual(UPLOADED_AND_VIEWED);
  });

  it.each([
    ['中身の違うアセットがある', { digest: `sha256:${'0'.repeat(64)}` }, false],
    ['上げ終わっていない', { state: 'starter' }, false],
    ['Release が下書きになっている', {}, true],
  ])('見直して %s ときは、元の失敗を返す', async (_name, overrides, isDraft) => {
    const { path, content } = createFile();
    const github = createGitHub({
      release: EMPTY,
      beforeUpload: { ...EMPTY, isDraft, assets: [newAsset(content, overrides)] },
      failures: { 'release upload': alreadyExists },
    });

    expect(await failPublish(github, path)).toEqual({
      code: 'gh_failed',
      command: 'release upload',
      httpStatus: null,
    });
    expect(github.listCommands()).toEqual(UPLOADED_AND_VIEWED);
  });
});

describe('publishQaEvidence の公開範囲', () => {
  it.each(['PUBLIC', 'INTERNAL'])(
    '%s のリポジトリで設定が無ければ、ファイルも読まず Release にも触らずに「上げない」',
    async (visibility) => {
      const github = createGitHub({ visibility });
      const result = await publish(github, '/missing/evidence.tar');

      expect(result._unsafeUnwrap()).toEqual({
        decision: 'withheld',
        repository: 'example/app',
        visibility,
      });
      expect(github.listCommands()).toEqual(['repo view']);
    },
  );

  it.each(['PUBLIC', 'INTERNAL'])(
    '%s のリポジトリでは、設定があっても、画面や trace を含む種類を上げない',
    async (visibility) => {
      const github = createGitHub({ visibility, release: EMPTY });
      const result = await publish(github, createFile({ kind: 'full' }).path, 'text');

      expect(result._unsafeUnwrapErr()).toEqual({ code: 'evidence_kind_not_allowed' });
      expect(github.listCommands()).toEqual(['repo view']);
    },
  );

  it('非公開のリポジトリには、公開の設定が文章だけでも、画面や trace を含む種類を上げられる', async () => {
    const github = createGitHub({ release: EMPTY });
    const { path, content } = createFile({ kind: 'full' });
    expect((await publish(github, path, 'text'))._unsafeUnwrap()).toEqual(
      newReceipt(content, 'uploaded'),
    );
  });

  it('呼び出しの名前と大文字小文字が違っても、gh と控えには GitHub の書き方を使う', async () => {
    const { path, content } = createFile();
    const publishTo = async (visibility: string) => {
      const github = createGitHub({
        failures: {
          'repo view': {
            stdout: JSON.stringify({
              nameWithOwner: 'Example/App',
              visibility,
              viewerPermission: 'WRITE',
            }),
          },
        },
      });
      const result = await publishQaEvidence(
        {
          cwd: DirectoryPathSchema.parse('/project'),
          repository: QaRepositoryNameSchema.parse('example/APP'),
          publicEvidence: null,
          file: QaFilePathSchema.parse(path),
        },
        { exec: github.exec },
      );
      const names = github.calls.flatMap(({ args }) =>
        args.filter((arg) => /example\/app/i.test(arg)),
      );
      return { value: result._unsafeUnwrap(), names };
    };
    const receipt = newReceipt(content, 'uploaded');

    expect(await publishTo('PRIVATE')).toEqual({
      value: { ...receipt, audience: { ...receipt.audience, repository: 'Example/App' } },
      names: [
        'example/APP',
        'Example/App',
        'repos/Example/App/immutable-releases',
        'Example/App',
        'Example/App',
        'Example/App',
        'Example/App',
      ],
    });
    expect(await publishTo('PUBLIC')).toEqual({
      value: { decision: 'withheld', repository: 'Example/App', visibility: 'PUBLIC' },
      names: ['example/APP'],
    });
  });

  it.each(['PUBLIC', 'INTERNAL'])(
    '%s のリポジトリで設定があれば、文章だけの種類を上げる',
    async (visibility) => {
      const github = createGitHub({ visibility, release: EMPTY });
      const { path, content } = createFile({ kind: 'text' });
      const result = await publish(github, path, 'text');

      expect(result._unsafeUnwrap()).toEqual({
        ...newReceipt(content, 'uploaded'),
        kind: 'text',
        audience: { decision: 'allowed', repository: 'example/app', visibility, kind: 'text' },
      });
    },
  );

  it('非公開のリポジトリには、文章だけの種類も上げられる', async () => {
    const github = createGitHub({ release: EMPTY });
    const result = await publish(github, createFile({ kind: 'text' }).path);
    expect(result._unsafeUnwrap()).toMatchObject({
      decision: 'published',
      kind: 'text',
      audience: { visibility: 'PRIVATE', kind: 'full' },
    });
  });
});

const MISMATCH_ORDER = ['incomplete', 'digest_missing', 'size', 'digest'] as const;

const listAssetStates = (content: Uint8Array) => {
  const states = [
    { state: 'uploaded', problem: null },
    { state: 'starter', problem: 'incomplete' },
    { state: 'open', problem: 'incomplete' },
  ];
  const digests = [
    { digest: newDigest(content), problem: null },
    { digest: null, problem: 'digest_missing' },
    { digest: `sha256:${'0'.repeat(64)}`, problem: 'digest' },
    { digest: 'sha256:', problem: 'digest' },
  ];
  const sizes = [
    { size: content.length, problem: null },
    ...[0, 1, content.length - 1, content.length + 1].map((size) => ({ size, problem: 'size' })),
  ];
  return states.flatMap(({ state, problem: first }) =>
    digests.flatMap(({ digest, problem: second }) =>
      sizes.map(({ size, problem: third }) => ({
        overrides: { state, digest, size },
        reason: MISMATCH_ORDER.find((name) => [first, second, third].includes(name)) ?? null,
      })),
    ),
  );
};

describe('publishQaEvidence が上げる前に止まる場合', () => {
  const expectNoWrite = (github: ReturnType<typeof createGitHub>): void => {
    expect(github.listCommands()).not.toContain('release create');
    expect(github.listCommands()).not.toContain('release upload');
  };

  it('ファイルを読めない', async () => {
    const github = createGitHub({ release: EMPTY });
    expect(await failPublish(github, '/missing/evidence.tar')).toEqual({
      code: 'evidence_unreadable',
    });
    expectNoWrite(github);
  });

  it('ファイルの代わりにディレクトリを渡された', async () => {
    const github = createGitHub({ release: EMPTY });
    expect(await failPublish(github, createFile().directory)).toEqual({
      code: 'evidence_unreadable',
    });
    expectNoWrite(github);
  });

  it('同じ名前のアセットは、状態・ダイジェスト・大きさがすべて合うときだけ使い回す', async () => {
    const { path, content } = createFile();
    const answers = await Promise.all(
      listAssetStates(content).map(async ({ overrides }) => {
        const github = createGitHub({
          release: { ...EMPTY, assets: [newAsset(content, overrides)] },
        });
        const result = await publish(github, path);
        expectNoWrite(github);
        return result.match(
          ({ decision }): unknown => decision,
          (issue): unknown => issue,
        );
      }),
    );
    expect(answers).toEqual(
      listAssetStates(content).map(({ reason }) =>
        reason === null ? 'published' : { code: 'asset_conflict', reason },
      ),
    );
  });

  it('ファイルが、ゲートと同じ検証を通るまとめではない', async () => {
    const github = createGitHub({ release: EMPTY });
    expect(await failPublish(github, createFile({ content: 'DATABASE_URL=fake' }).path)).toEqual({
      code: 'evidence_invalid',
      reason: 'archive_malformed',
    });
    expectNoWrite(github);
  });

  it('ファイルの名前が、中身の実行の名前と違う', async () => {
    const github = createGitHub({ release: EMPTY });
    const name = `keel-qa-evidence_${RUN_ID.replace(/1$/, '2')}.tar`;
    expect(await failPublish(github, createFile({ name }).path)).toEqual({
      code: 'evidence_name_mismatched',
    });
    expectNoWrite(github);
  });

  it.each([`x-${ASSET}`, `${ASSET}.bak`, ASSET.toUpperCase()])(
    'ファイルの名前が %j のように似ているだけでも止まる',
    async (name) => {
      const github = createGitHub({ release: EMPTY });
      expect(await failPublish(github, createFile({ name }).path)).toEqual({
        code: 'evidence_name_mismatched',
      });
      expectNoWrite(github);
    },
  );

  it('名前も種類も合わなければ、名前の違いを返す', async () => {
    const github = createGitHub({ visibility: 'PUBLIC', release: EMPTY });
    const result = await publish(github, createFile({ name: 'evidence.tar' }).path, 'text');
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'evidence_name_mismatched' });
  });

  it('実行 ID の日付から、月を決められない', async () => {
    const github = createGitHub({ release: EMPTY });
    const runId = RUN_ID.replace('20261231', '20261331');
    const { path } = createFile({
      name: newQaEvidenceAssetName(QaRunIdSchema.parse(runId)),
      content: newArchive('full', runId).content,
    });
    expect(await failPublish(github, path)).toEqual({
      code: 'evidence_invalid',
      reason: 'manifest_invalid',
    });
    expectNoWrite(github);
  });

  it.each([
    ['大きさが違う', { size: 1 }, 'size'],
    ['ダイジェストが違う', { digest: `sha256:${'0'.repeat(64)}` }, 'digest'],
    ['ダイジェストが無い', { digest: null }, 'digest_missing'],
    ['上げ終わっていない', { state: 'starter' }, 'incomplete'],
    [
      '上げ終わっておらず、ダイジェストもまだ無い',
      { state: 'starter', digest: null },
      'incomplete',
    ],
    ['ダイジェストが無く、大きさも違う', { digest: null, size: 1 }, 'digest_missing'],
    ['大きさもダイジェストも違う', { digest: `sha256:${'0'.repeat(64)}`, size: 1 }, 'size'],
  ])('同じ名前のアセットがあり、%s ときは上書きしない', async (_name, overrides, reason) => {
    const { path, content } = createFile();
    const github = createGitHub({
      release: { ...EMPTY, assets: [newAsset(content, overrides)] },
    });
    expect(await failPublish(github, path)).toEqual({ code: 'asset_conflict', reason });
    expectNoWrite(github);
  });

  it('同じ名前のアセットに、ダイジェストの項目が無いときも「ダイジェストが無い」と返す', async () => {
    const { path, content } = createFile();
    const url = 'https://github.com/example/app';
    const assets = [{ ...newAsset(content), url, digest: undefined }];
    const github = createGitHub({
      failures: { 'release view': { stdout: JSON.stringify({ ...EMPTY, assets }) } },
    });
    expect(await failPublish(github, path)).toEqual({
      code: 'asset_conflict',
      reason: 'digest_missing',
    });
    expectNoWrite(github);
  });

  it.each(['', ` ${ASSET}`, `${ASSET} `, `${ASSET}\n`])(
    '名前が %j のアセットは、同じ名前とみなさずに上げる',
    async (name) => {
      const { path, content } = createFile();
      const url = 'https://github.com/example/app';
      const release = { ...EMPTY, assets: [newAsset(content, { name, url })] };
      expect((await publish(createGitHub({ release }), path))._unsafeUnwrap()).toEqual(
        newReceipt(content, 'uploaded'),
      );
    },
  );

  it('同じ名前のアセットが 2 つ返れば、先のアセットと照合する', async () => {
    const { path, content } = createFile();
    const good = newAsset(content);
    const broken = newAsset(content, { size: 1 });
    const first = createGitHub({ release: { ...EMPTY, assets: [good, broken] } });
    const second = createGitHub({ release: { ...EMPTY, assets: [broken, good] } });
    expect((await publish(first, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
    expect(await failPublish(second, path)).toEqual({ code: 'asset_conflict', reason: 'size' });
  });

  it.each([false, true])('下書きの Release（変更できない印が %j）', async (isImmutable) => {
    const github = createGitHub({ release: { ...EMPTY, isDraft: true, isImmutable } });
    expect(await failPublish(github)).toEqual({ code: 'release_is_draft' });
    expectNoWrite(github);
  });

  it('下書きの Release に、同じ中身のアセットが既にあっても、控えを返さない', async () => {
    const { path, content } = createFile();
    const github = createGitHub({
      release: { ...EMPTY, isDraft: true, assets: [newAsset(content)] },
    });
    expect(await failPublish(github, path)).toEqual({ code: 'release_is_draft' });
    expectNoWrite(github);
  });

  it('変更できない Release', async () => {
    const github = createGitHub({ release: { ...EMPTY, isImmutable: true } });
    expect(await failPublish(github)).toEqual({ code: 'release_immutable' });
    expectNoWrite(github);
  });

  it('変更できない Release でも、同じ中身のアセットが既にあれば成功', async () => {
    const { path, content } = createFile();
    const github = createGitHub({
      release: { ...EMPTY, isImmutable: true, assets: [newAsset(content)] },
    });
    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
  });

  it('変更できない設定のリポジトリでは、空の Release を残さないように、作る前に止まる', async () => {
    const github = createGitHub({ immutableReleases: { stdout: '{"enabled":true}' } });
    expect(await failPublish(github)).toEqual({ code: 'release_immutable' });
    expectNoWrite(github);
  });

  const FULL = Array.from({ length: 1000 }, (_, index) =>
    newAsset(Buffer.from('x'), { name: `other-${index}.tar` }),
  );

  it.each([0, 1, 1000])('アセットの数が上限に達しているか、%i 個超えている', async (extra) => {
    const assets = [...FULL, ...FULL.slice(0, extra)];
    const github = createGitHub({ release: { ...EMPTY, assets } });
    expect(await failPublish(github)).toEqual({ code: 'release_full' });
    expectNoWrite(github);
  });

  it('作った Release が下書きなら、上げずに止まる', async () => {
    const github = createGitHub({ created: { ...EMPTY, isDraft: true } });
    expect(await failPublish(github)).toEqual({ code: 'release_is_draft' });
    expect(github.listCommands()).not.toContain('release upload');
  });

  it('上限に達していて変更もできなければ、変更できないことを返す', async () => {
    const github = createGitHub({ release: { ...EMPTY, isImmutable: true, assets: FULL } });
    expect(await failPublish(github)).toEqual({ code: 'release_immutable' });
  });

  it('上限に達していても、同じ中身のアセットが既にあれば成功', async () => {
    const { path, content } = createFile();
    const assets = [...FULL.slice(1), newAsset(content)];
    const github = createGitHub({ release: { ...EMPTY, assets } });
    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
  });

  it('アセットが上限より 1 つ少なければ上げる', async () => {
    const assets = Array.from({ length: 999 }, (_, index) =>
      newAsset(Buffer.from('x'), { name: `other-${index}.tar` }),
    );
    const github = createGitHub({ release: { ...EMPTY, assets } });
    const { path, content } = createFile();
    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'uploaded'));
  });
});

describe('publishQaEvidence の、変更できない設定の調べ方', () => {
  it.each([
    ['見る権限が無い（404）', 'gh: Not Found (HTTP 404)'],
    ['見る権限が無い（403）', 'gh: Resource not accessible by personal access token (HTTP 403)'],
  ])('%s なら続け、作った Release が変更できなければ止まる', async (_name, stderr) => {
    const immutableReleases = { exitCode: 1, stderr };
    const { path, content } = createFile();
    const allowed = await publish(createGitHub({ immutableReleases }), path);
    expect(allowed._unsafeUnwrap()).toEqual(newReceipt(content, 'uploaded'));
    const github = createGitHub({ immutableReleases, created: { ...EMPTY, isImmutable: true } });
    expect(await failPublish(github)).toEqual({ code: 'release_immutable' });
    expect(github.listCommands()).not.toContain('release upload');
  });

  it('回数の制限なら、作らずに失敗', async () => {
    const github = createGitHub({
      immutableReleases: { exitCode: 1, stderr: 'gh: API rate limit exceeded (HTTP 403)' },
    });
    expect(await failPublish(github)).toMatchObject({ code: 'gh_rate_limited', command: 'api' });
    expect(github.listCommands()).not.toContain('release create');
  });
});

describe('gh の答えのスキーマ', () => {
  it('読んだ答えは、後から書き換えられない', () => {
    const url = 'https://github.com/example/app';
    const release = GhReleaseSchema.parse({
      ...EMPTY,
      assets: [{ ...newAsset(Buffer.from('x')), url }],
    });
    const values = [
      release,
      release.assets,
      release.assets[0],
      GhImmutableReleasesSchema.parse({ enabled: false }),
    ];
    expect(values.map((value) => Object.isFrozen(value))).toEqual([true, true, true, true]);
  });
});

describe('publishQaEvidence の、見直しの失敗', () => {
  const BEFORE_UPLOAD = ['gh repo view', 'gh release view', 'gh api', 'gh release create'];

  it.each([
    ['作る前', 1, BEFORE_UPLOAD.slice(0, 2)],
    ['作った後', 2, [...BEFORE_UPLOAD, 'gh release view']],
    ['上げた後', 3, [...BEFORE_UPLOAD, 'gh release view', 'gh release upload', 'gh release view']],
  ])('%s に Release を調べられなければ、その失敗を返す', async (_name, at, expected) => {
    const github = answerViewAt(createGitHub(), at, RATE_LIMITED);
    expect(await failPublish(github)).toEqual(VIEW_RATE_LIMITED);
    expect(github.names).toEqual(expected);
  });

  it('上げた後に Release が消えていれば、アセットが無いと返す', async () => {
    const github = answerViewAt(createGitHub(), 3, VANISHED);
    expect(await failPublish(github)).toEqual({ code: 'asset_unverified', reason: 'missing' });
  });

  it('作成に失敗し、見直しもできなければ、見直しの失敗を返す', async () => {
    const github = answerViewAt(
      createGitHub({ failures: { 'release create': { exitCode: 1, stderr: 'HTTP 500: x' } } }),
      2,
      RATE_LIMITED,
    );
    expect(await failPublish(github)).toEqual(VIEW_RATE_LIMITED);
    expect(github.names).not.toContain('gh release upload');
  });

  it.each([
    ['見直しもできなければ', RATE_LIMITED],
    ['Release が消えていれば', VANISHED],
  ])('アップロードに失敗し、%s、アップロードの失敗を返す', async (_name, output) => {
    const { path, content } = createFile();
    const github = answerViewAt(
      createGitHub({
        release: EMPTY,
        beforeUpload: { ...EMPTY, assets: [newAsset(content)] },
        failures: { 'release upload': { exitCode: 1, stderr: 'HTTP 500: x' } },
      }),
      2,
      output,
    );
    expect(await failPublish(github, path)).toEqual({
      code: 'gh_failed',
      command: 'release upload',
      httpStatus: 500,
    });
  });

  it('アップロードに失敗した後は、すべて合うアセットがあるときだけ、使い回しの控えを返す', async () => {
    const { path, content } = createFile();
    const answers = await Promise.all(
      listAssetStates(content).map(async ({ overrides }) => {
        const github = createGitHub({
          release: EMPTY,
          beforeUpload: { ...EMPTY, assets: [newAsset(content, overrides)] },
          failures: { 'release upload': { exitCode: 1, stderr: 'HTTP 500: x' } },
        });
        return (await publish(github, path)).match(
          (publication): unknown => publication,
          ({ code }): unknown => code,
        );
      }),
    );
    expect(answers).toEqual(
      listAssetStates(content).map(({ reason }) =>
        reason === null ? newReceipt(content, 'reused') : 'gh_failed',
      ),
    );
  });
});

describe('publishQaEvidence の、ほかの実行との重なり', () => {
  const alreadyExists = { exitCode: 1, stderr: 'HTTP 422: Validation Failed' };

  it('作る間に、ほかの実行が同じまとめまで上げていたら、上げずに使い回す', async () => {
    const { path, content } = createFile();
    const github = createGitHub({
      beforeCreate: { ...EMPTY, assets: [newAsset(content)] },
      failures: { 'release create': alreadyExists },
    });
    expect((await publish(github, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'reused'));
    expect(github.listCommands()).not.toContain('release upload');
  });

  it.each([
    ['下書き', { isDraft: true }, 'release_is_draft'],
    ['変更できない', { isImmutable: true }, 'release_immutable'],
  ])('ほかの実行が作った Release が %s なら、上げずに止まる', async (_name, overrides, code) => {
    const github = createGitHub({
      beforeCreate: { ...EMPTY, ...overrides },
      failures: { 'release create': alreadyExists },
    });
    expect(await failPublish(github)).toEqual({ code });
    expect(github.listCommands()).not.toContain('release upload');
  });
});

describe('publishQaEvidence の gh の失敗', () => {
  it('作成に成功しても、取り直して Release が見えなければ、空の Release とみなさずに失敗', async () => {
    const github = createGitHub({ created: null });

    expect(await failPublish(github)).toEqual({
      code: 'gh_not_found',
      command: 'release view',
      httpStatus: null,
    });
    expect(github.listCommands()).toEqual([
      'repo view',
      'release view',
      'immutable-releases',
      'release create',
      'release view',
    ]);
  });

  it.each([
    ['repo view', 'HTTP 401: Bad credentials', 'gh_unauthenticated', 1],
    ['release view', 'HTTP 403: API rate limit exceeded', 'gh_rate_limited', 2],
    [
      'release create',
      'HTTP 403: Resource not accessible by integration',
      'gh_permission_denied',
      5,
    ],
    ['release upload', 'HTTP 404: Not Found', 'gh_not_found', 7],
  ] as const)(
    '%s の失敗を、成功にも「Release が無い」にも読まない',
    async (command, stderr, code, callCount) => {
      const github = createGitHub({ failures: { [command]: { exitCode: 1, stderr } } });
      expect(await failPublish(github)).toMatchObject({ code, command });
      expect(github.listCommands()).toEqual(
        [
          'repo view',
          'release view',
          'immutable-releases',
          'release create',
          'release view',
          'release upload',
          'release view',
        ].slice(0, callCount),
      );
    },
  );
});

const FAILURES = [
  ['gh_unauthenticated', 4, ''],
  ['gh_unauthenticated', 1, 'HTTP 401: Bad credentials'],
  ['gh_timed_out', 124, ''],
  ['gh_unavailable', 127, ''],
  ['gh_unreachable', 1, 'error connecting to api.github.com'],
  ['gh_rate_limited', 1, 'HTTP 429: Too Many Requests'],
  ['gh_failed', 1, 'HTTP 500: x'],
  ['gh_failed', 1, 'Release not found'],
] as const;

describe('publishQaEvidence の失敗の読み分け', () => {
  it.each([...FAILURES, ['gh_permission_denied', 1, 'HTTP 403: Forbidden'] as const])(
    'Release を調べて %s（%i %j）なら、「Release が無い」と読まずに止まる',
    async (code, exitCode, stderr) => {
      const github = createGitHub({ failures: { 'release view': { exitCode, stderr } } });
      expect(await failPublish(github)).toMatchObject({ code, command: 'release view' });
      expect(github.listCommands()).toEqual(['repo view', 'release view']);
    },
  );

  it.each(FAILURES)(
    '変更できない設定を調べて %s（%i %j）なら、作らずに止まる',
    async (code, exitCode, stderr) => {
      const github = createGitHub({ failures: { 'immutable-releases': { exitCode, stderr } } });
      expect(await failPublish(github)).toMatchObject({ code, command: 'api' });
      expect(github.listCommands()).not.toContain('release create');
    },
  );

  it('変更できない設定の答えに、知らない項目があっても読む', async () => {
    const answerOf = (enabled: boolean) => ({
      stdout: JSON.stringify({ enabled, enforced_by_owner: true }),
    });
    const { path, content } = createFile();
    const mutable = createGitHub({ failures: { 'immutable-releases': answerOf(false) } });
    const immutable = createGitHub({ failures: { 'immutable-releases': answerOf(true) } });
    expect((await publish(mutable, path))._unsafeUnwrap()).toEqual(newReceipt(content, 'uploaded'));
    expect(await failPublish(immutable, path)).toEqual({ code: 'release_immutable' });
  });

  it.each(['null', '{}', '{"enabled":null}', '{"enabled":"false"}', '{"enabled":0}'])(
    '変更できない設定の答え %j は、「変更できる」と読まずに失敗',
    async (stdout) => {
      const github = createGitHub({ failures: { 'immutable-releases': { stdout } } });
      expect(await failPublish(github)).toMatchObject({ code: 'gh_output_invalid' });
      expect(github.listCommands()).not.toContain('release create');
    },
  );
});

describe('publishQaEvidence の読めない出力', () => {
  const release = { isDraft: false, isImmutable: false, assets: [] };
  const asset = {
    name: ASSET,
    size: 1,
    digest: null,
    state: 'uploaded',
    url: 'https://github.com/example/app',
  };

  it.each([
    { ...release, isDraft: undefined },
    { ...release, isDraft: 'false' },
    { ...release, isDraft: null },
    { ...release, isImmutable: 'false' },
    { ...release, isImmutable: null },
    { ...release, assets: undefined },
    { ...release, assets: null },
    { ...release, assets: {} },
    ...[
      { name: undefined },
      { name: 1 },
      { size: undefined },
      { size: '1' },
      { size: -1 },
      { size: 1.5 },
      { digest: 1 },
      { state: undefined },
      { state: null },
      { url: undefined },
      { url: null },
    ].map((overrides) => ({ ...release, assets: [{ ...asset, ...overrides }] })),
  ])('形の違う Release の出力 %j は、ほかの形に読み替えずに失敗', async (output) => {
    const github = createGitHub({
      failures: { 'release view': { stdout: JSON.stringify(output) } },
    });
    expect(await failPublish(github)).toMatchObject({ code: 'gh_output_invalid' });
    expect(github.listCommands()).toEqual(['repo view', 'release view']);
  });

  it.each(['null', '{}', '{"isDraft":false,"assets":[]}'])(
    'Release の出力 %j は、「Release が無い」とも読まずに失敗',
    async (stdout) => {
      const github = createGitHub({ failures: { 'release view': { stdout } } });
      expect(await failPublish(github)).toMatchObject({ code: 'gh_output_invalid' });
      expect(github.listCommands()).toEqual(['repo view', 'release view']);
    },
  );
});

describe('publishQaEvidence の控えの URL', () => {
  it.each([
    'javascript://github.com/%0aalert(1)',
    'http://github.com/example/app',
    'http://github.com/?next=https://github.com/example/app',
    'https:github.com/example/app',
    'HTTPS://github.com/example/app',
    'data:,x',
    'example/app',
    '',
  ])('https でない URL %j は、控えに入れずに失敗', async (url) => {
    const { path, content } = createFile();
    const github = createGitHub({
      release: { ...EMPTY, assets: [newAsset(content, { url })] },
    });
    expect(await failPublish(github, path)).toMatchObject({ code: 'gh_output_invalid' });
  });
});

describe('publishQaEvidence の照合', () => {
  it.each([
    ['アセットが無い', () => [], 'missing'],
    ['大きさが小さい', (asset: FakeAsset) => [{ ...asset, size: asset.size - 1 }], 'size'],
    ['大きさが大きい', (asset: FakeAsset) => [{ ...asset, size: asset.size + 1 }], 'size'],
    [
      'ダイジェストが違う',
      (asset: FakeAsset) => [{ ...asset, digest: `sha256:${'0'.repeat(64)}` }],
      'digest',
    ],
    [
      'ダイジェストの種類が違う',
      (asset: FakeAsset) => [{ ...asset, digest: asset.digest?.replace('sha256', 'sha512') ?? '' }],
      'digest',
    ],
    ['ダイジェストが無い', (asset: FakeAsset) => [{ ...asset, digest: null }], 'digest_missing'],
    ['上げ終わっていない', (asset: FakeAsset) => [{ ...asset, state: 'starter' }], 'incomplete'],
    ['名前が違う', (asset: FakeAsset) => [{ ...asset, name: `x-${asset.name}` }], 'missing'],
    [
      '名前が途中で切れている',
      (asset: FakeAsset) => [{ ...asset, name: asset.name.slice(0, -1) }],
      'missing',
    ],
    ['名前の後ろが違う', (asset: FakeAsset) => [{ ...asset, name: `${asset.name}x` }], 'missing'],
    [
      '名前が大文字',
      (asset: FakeAsset) => [{ ...asset, name: asset.name.toUpperCase() }],
      'missing',
    ],
    ['状態が大文字', (asset: FakeAsset) => [{ ...asset, state: 'UPLOADED' }], 'incomplete'],
    [
      '状態を知らない',
      (asset: FakeAsset) => [{ ...asset, state: 'uploaded_partially' }],
      'incomplete',
    ],
    ['状態が空', (asset: FakeAsset) => [{ ...asset, state: '' }], 'incomplete'],
    ['ダイジェストが空', (asset: FakeAsset) => [{ ...asset, digest: '' }], 'digest'],
    [
      'ダイジェストが大文字',
      (asset: FakeAsset) => [{ ...asset, digest: asset.digest?.toUpperCase() ?? '' }],
      'digest',
    ],
    [
      'ダイジェストの前に余分な文字がある',
      (asset: FakeAsset) => [{ ...asset, digest: `x${asset.digest}` }],
      'digest',
    ],
    [
      'ダイジェストの後ろに余分な文字がある',
      (asset: FakeAsset) => [{ ...asset, digest: `${asset.digest}0` }],
      'digest',
    ],
    [
      'ダイジェストの種類の名前が無い',
      (asset: FakeAsset) => [{ ...asset, digest: asset.digest?.replace('sha256:', '') ?? '' }],
      'digest',
    ],
  ])('上げた後に %s ときは失敗', async (_name, store, reason) => {
    const github = createGitHub({ release: EMPTY, store });
    expect(await failPublish(github)).toEqual({ code: 'asset_unverified', reason });
    expect(github.listCommands()).toEqual([
      'repo view',
      'release view',
      'release upload',
      'release view',
    ]);
  });

  it('上げた後は、状態・ダイジェスト・大きさがすべて合うときだけ控えを返す', async () => {
    const { path, content } = createFile();
    const answers = await Promise.all(
      listAssetStates(content).map(async ({ overrides }) => {
        const store = () => [newAsset(content, overrides)];
        return (await publish(createGitHub({ release: EMPTY, store }), path)).match(
          (publication): unknown => publication,
          (issue): unknown => issue,
        );
      }),
    );
    expect(answers).toEqual(
      listAssetStates(content).map(({ reason }) =>
        reason === null ? newReceipt(content, 'uploaded') : { code: 'asset_unverified', reason },
      ),
    );
  });

  it('検証した後に手元のファイルが変わっていたら、照合で気づく', async () => {
    const { path } = createFile();
    const github = createGitHub({ release: EMPTY });
    const exec: ExecRunner = (call) => {
      if (call.name === 'gh release upload') {
        writeFileSync(path, 'replaced');
      }
      return github.exec(call);
    };
    expect(await failPublish({ exec }, path)).toEqual({ code: 'asset_unverified', reason: 'size' });
  });
});

describe('describeQaEvidencePublishIssue', () => {
  it('名前の重なりは、分かっていることと、次にすることを、理由ごとに書き分ける', () => {
    const describeConflict = (
      reason: Extract<QaEvidencePublishIssue, { code: 'asset_conflict' }>['reason'],
    ): string => describeQaEvidencePublishIssue({ code: 'asset_conflict', reason });

    expect(describeConflict('digest')).toContain('中身の違う');
    expect(describeConflict('size')).toContain('中身の違う');
    expect(describeConflict('incomplete')).not.toContain('中身の違う');
    expect(describeConflict('incomplete')).toContain('消して');
    expect(describeConflict('digest_missing')).not.toContain('中身の違う');
    expect(describeConflict('digest_missing')).toContain('確かめられません');
  });

  it.each([
    [{ code: 'evidence_unreadable' }, '証跡のまとめを読めません'],
    [{ code: 'evidence_name_mismatched' }, '証跡のまとめのファイル名が、中の実行 ID と合いません'],
    [
      { code: 'evidence_kind_not_allowed' },
      '非公開でないリポジトリには、文章だけのまとめしか上げられません',
    ],
    [
      { code: 'release_is_draft' },
      '証跡の Release が下書きです。公開するか、下書きを消してから実行してください',
    ],
    [
      { code: 'release_immutable' },
      'このリポジトリは Release を後から変更できない設定（Immutable releases）なので、証跡を足せません。設定を確認してください',
    ],
    [
      { code: 'evidence_invalid', reason: 'manifest_invalid' },
      '証跡のまとめが検証を通りません（manifest_invalid）。keel qa run の記録から作り直してください',
    ],
    [{ code: 'release_full' }, '証跡の Release のアセットが上限（1000 個）に達しています'],
    [
      { code: 'asset_conflict', reason: 'incomplete' },
      '同じ名前で、上げ終わっていないアセットが Release に残っています。ほかの実行が上げている最中でなければ、そのアセットを Release から消して、もう一度実行してください',
    ],
    [
      { code: 'asset_conflict', reason: 'digest_missing' },
      '同じ名前の証跡が既にありますが、GitHub がダイジェストを返さないので、同じ中身かを確かめられません。上書きはしません。Release のアセットを確認してください',
    ],
    [
      { code: 'asset_conflict', reason: 'missing' },
      '同じ名前で中身の違う証跡が既にあります（アセットが見つかりません）。上書きはしません。Release のアセットを確認してください',
    ],
    [
      { code: 'asset_conflict', reason: 'size' },
      '同じ名前で中身の違う証跡が既にあります（大きさが違います）。上書きはしません。Release のアセットを確認してください',
    ],
    [
      { code: 'asset_conflict', reason: 'digest' },
      '同じ名前で中身の違う証跡が既にあります（ダイジェストが違います）。上書きはしません。Release のアセットを確認してください',
    ],
    [
      { code: 'asset_unverified', reason: 'missing' },
      '上げた証跡を確認できません（アセットが見つかりません）。もう一度実行してください',
    ],
    [
      { code: 'asset_unverified', reason: 'incomplete' },
      '上げた証跡を確認できません（アップロードが終わっていません）。もう一度実行してください',
    ],
    [
      { code: 'asset_unverified', reason: 'digest_missing' },
      '上げた証跡を確認できません（GitHub がダイジェストを返しません）。もう一度実行してください',
    ],
    [
      { code: 'asset_unverified', reason: 'size' },
      '上げた証跡を確認できません（大きさが違います）。もう一度実行してください',
    ],
    [
      { code: 'asset_unverified', reason: 'digest' },
      '上げた証跡を確認できません（ダイジェストが違います）。もう一度実行してください',
    ],
  ] as const)('%j の文面は「%s」', (issue, text) => {
    expect(describeQaEvidencePublishIssue(issue)).toBe(text);
  });

  it.each([
    { code: 'repository_mismatched' },
    { code: 'release_write_denied' },
    { code: 'gh_not_found', command: 'release upload', httpStatus: null },
  ] as const)('%j の文面は、公開範囲を調べる段の文面をそのまま使う', (issue) => {
    expect(describeQaEvidencePublishIssue(issue)).toBe(describeQaEvidenceAudienceIssue(issue));
  });

  it('種類ごとに違う文面で、ローカルのパスとトークンを含まない', async () => {
    const { path, directory } = createFile({ content: 'broken' });
    const token = 'ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE';
    const issues: readonly QaEvidencePublishIssue[] = [
      await failPublish(createGitHub(), path),
      await failPublish(
        createGitHub({
          failures: { 'release upload': { exitCode: 1, stderr: `${directory} ${token}` } },
        }),
      ),
      { code: 'evidence_unreadable' },
      { code: 'evidence_name_mismatched' },
      { code: 'evidence_kind_not_allowed' },
      { code: 'release_is_draft' },
      { code: 'release_immutable' },
      { code: 'release_full' },
      { code: 'asset_conflict', reason: 'digest' },
      { code: 'asset_conflict', reason: 'incomplete' },
      { code: 'asset_conflict', reason: 'digest_missing' },
      { code: 'asset_unverified', reason: 'digest' },
      { code: 'repository_mismatched' },
      { code: 'release_write_denied' },
    ];
    const messages = issues.map(describeQaEvidencePublishIssue);
    expect(new Set(messages).size).toBe(issues.length);
    messages.forEach((message) => {
      expect(message).not.toBe('');
      expect(message).not.toContain(directory);
      expect(message).not.toContain(token);
    });
  });
});
