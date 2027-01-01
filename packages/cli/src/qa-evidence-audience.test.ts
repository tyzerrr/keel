import { okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { describeQaEvidenceAudienceIssue, readQaEvidenceAudience } from './qa-evidence-audience.ts';
import {
  GhRepositorySchema,
  type QaEvidenceAllowedAudience,
  type QaPublicEvidence,
  QaPublicEvidenceSchema,
  QaRepositoryVisibilitySchema,
} from './qa-evidence-audience.type.ts';
import { describeQaGhIssue, GITHUB_ENV_NAMES } from './qa-gh.ts';
import { QaRepositoryNameSchema } from './qa-report-command.type.ts';
import { CheckResultSchema, DirectoryPathSchema, type ExecParams } from './runner.type.ts';

const REPOSITORY = QaRepositoryNameSchema.parse('example/app');

type RepositoryAnswer = {
  readonly nameWithOwner?: string;
  readonly visibility?: string;
  readonly viewerPermission?: string | null;
  readonly isPrivate?: boolean;
};

const readWith = async (
  answer: RepositoryAnswer,
  publicEvidence: QaPublicEvidence | null = null,
  failure: { readonly exitCode: number; readonly stderr: string } | null = null,
  repository = REPOSITORY,
) => {
  const calls: ExecParams[] = [];
  const result = await readQaEvidenceAudience(
    { cwd: DirectoryPathSchema.parse('/repo'), repository, publicEvidence },
    {
      exec: (params) => {
        calls.push(params);
        return okAsync(
          CheckResultSchema.parse({
            status: failure === null ? 'passed' : 'failed',
            ok: failure === null,
            name: params.name,
            durationMs: 1,
            exitCode: failure?.exitCode ?? 0,
            stdout: JSON.stringify({
              nameWithOwner: 'example/app',
              visibility: 'PRIVATE',
              viewerPermission: 'WRITE',
              ...answer,
            }),
            stderr: failure?.stderr ?? '',
          }),
        );
      },
    },
  );
  return { result, calls };
};

describe('readQaEvidenceAudience', () => {
  it('コメントの投稿先と同じリポジトリの公開範囲を、読むだけの gh で 1 回調べる', async () => {
    const { calls } = await readWith({});
    expect(calls).toEqual([
      {
        name: 'gh repo view',
        command: 'env',
        args: [
          'GH_PAGER=cat',
          'gh',
          'repo',
          'view',
          'example/app',
          '--json',
          'nameWithOwner,visibility,viewerPermission',
        ],
        cwd: '/repo',
        timeoutMs: 60_000,
        passEnv: GITHUB_ENV_NAMES,
      },
    ]);
  });

  it.each([null, 'text'] as const)(
    '非公開のリポジトリでは、公開の設定が %j でも full を上げてよい',
    async (publicEvidence) => {
      const { result } = await readWith({ visibility: 'PRIVATE' }, publicEvidence);
      expect(result._unsafeUnwrap()).toEqual({
        decision: 'allowed',
        repository: REPOSITORY,
        visibility: 'PRIVATE',
        kind: 'full',
      });
    },
  );

  it.each(['PUBLIC', 'INTERNAL'])(
    '%s のリポジトリで設定が無ければ、失敗ではなく「上げない」',
    async (visibility) => {
      const { result } = await readWith({ visibility });
      expect(result._unsafeUnwrap()).toEqual({
        decision: 'withheld',
        repository: REPOSITORY,
        visibility,
      });
    },
  );

  it.each(['PUBLIC', 'INTERNAL'])(
    '%s のリポジトリで明示の設定があれば、文章だけを上げてよい',
    async (visibility) => {
      const { result } = await readWith({ visibility }, 'text');
      expect(result._unsafeUnwrap()).toEqual({
        decision: 'allowed',
        repository: REPOSITORY,
        visibility,
        kind: 'text',
      });
    },
  );

  it('公開範囲・設定・権限のどの組み合わせでも、決まったとおりに答える', async () => {
    const permissions = [null, '', 'ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE', 'READ', 'read', 'NONE'];
    const isReadOnly = (permission: string | null): boolean =>
      permission === 'READ' || permission === 'TRIAGE';
    const withheld = (visibility: string) => ({
      decision: 'withheld',
      repository: REPOSITORY,
      visibility,
    });
    const allowed = (visibility: string, kind: string) => ({
      decision: 'allowed',
      repository: REPOSITORY,
      visibility,
      kind,
    });
    const rows = [
      { visibility: 'PRIVATE', setting: null, audience: allowed('PRIVATE', 'full') },
      { visibility: 'PRIVATE', setting: 'text', audience: allowed('PRIVATE', 'full') },
      { visibility: 'PUBLIC', setting: null, audience: withheld('PUBLIC') },
      { visibility: 'PUBLIC', setting: 'text', audience: allowed('PUBLIC', 'text') },
      { visibility: 'INTERNAL', setting: null, audience: withheld('INTERNAL') },
      { visibility: 'INTERNAL', setting: 'text', audience: allowed('INTERNAL', 'text') },
    ] as const;
    const cases = rows.flatMap((row) =>
      permissions.map((viewerPermission) => ({ ...row, viewerPermission })),
    );

    const answers = await Promise.all(
      cases.map(async ({ visibility, setting, viewerPermission }) =>
        (await readWith({ visibility, viewerPermission }, setting)).result.match(
          (audience): unknown => audience,
          (issue): unknown => issue,
        ),
      ),
    );

    expect(answers).toEqual(
      cases.map(({ audience, viewerPermission }) =>
        audience.decision === 'allowed' && isReadOnly(viewerPermission)
          ? { code: 'release_write_denied' }
          : audience,
      ),
    );
  });

  it('公開の設定に、画面や trace を含む種類は書けない', () => {
    expect(QaPublicEvidenceSchema.options).toEqual(['text']);
    expect(QaRepositoryVisibilitySchema.options).toEqual(['PUBLIC', 'PRIVATE', 'INTERNAL']);
  });

  it('full を上げてよい結果は、非公開のリポジトリでだけ作れる', () => {
    type AudienceOf<TVisibility> = Extract<
      QaEvidenceAllowedAudience,
      { readonly visibility: TVisibility }
    >;
    expectTypeOf<AudienceOf<'PRIVATE'>['kind']>().toEqualTypeOf<'text' | 'full'>();
    expectTypeOf<
      Exclude<QaEvidenceAllowedAudience, AudienceOf<'PRIVATE'>>['kind']
    >().toEqualTypeOf<'text'>();
  });

  it('求めていない項目が混ざった答えは、読まずに失敗', async () => {
    const { result } = await readWith({ isPrivate: true });
    expect(result._unsafeUnwrapErr()).toMatchObject({ code: 'gh_output_invalid' });
  });

  it.each(['SECRET', '', 'private'])(
    '知らない公開範囲 %j は、非公開とも「上げない」とも読まずに失敗',
    async (visibility) => {
      const { result } = await readWith({ visibility }, 'text');
      expect(result._unsafeUnwrapErr()).toMatchObject({ code: 'gh_output_invalid' });
    },
  );

  it('公開範囲を調べられなければ、答えが読めても、gh の失敗をそのまま返す', async () => {
    const refused = await readWith({}, null, { exitCode: 1, stderr: 'HTTP 404: Not Found' });
    expect(refused.result._unsafeUnwrapErr()).toEqual({
      code: 'gh_not_found',
      command: 'repo view',
      httpStatus: 404,
    });
    const { result } = await readWith({}, 'text', { exitCode: 4, stderr: '' });
    expect(result._unsafeUnwrapErr()).toMatchObject({ code: 'gh_unauthenticated' });
  });

  it.each([
    ['名前が変わった', 'example/renamed'],
    ['持ち主が変わった', 'other/app'],
    ['名前の後ろに続きがある', 'example/app-v2'],
    ['持ち主の前に続きがある', 'my-example/app'],
    ['名前が途中で切れている', 'example/ap'],
    ['持ち主が途中から始まる', 'ample/app'],
    ['長さが同じ', 'example/apq'],
    ['記号だけが違う', 'example/app.'],
  ])(
    '%s リポジトリ %s の答えが返れば、上げるかどうかを決めずに失敗',
    async (_name, nameWithOwner) => {
      const answers = await Promise.all([
        readWith({ nameWithOwner }),
        readWith({ nameWithOwner, visibility: 'PUBLIC' }),
        readWith({ nameWithOwner, visibility: 'PUBLIC' }, 'text'),
        readWith({ nameWithOwner, viewerPermission: 'READ' }),
      ]);
      answers.forEach(({ result }) => {
        expect(result._unsafeUnwrapErr()).toEqual({ code: 'repository_mismatched' });
      });
    },
  );

  it.each(['nameWithOwner', 'visibility', 'viewerPermission'])(
    '項目 %s が無い答えは、読まずに失敗',
    (missing) => {
      const answer = {
        nameWithOwner: 'example/app',
        visibility: 'PRIVATE',
        viewerPermission: 'WRITE',
      };
      const partial = Object.fromEntries(Object.entries(answer).filter(([key]) => key !== missing));
      expect(Object.isFrozen(GhRepositorySchema.parse(answer))).toBe(true);
      expect(GhRepositorySchema.safeParse(partial).success).toBe(false);
    },
  );

  it.each([
    { nameWithOwner: null },
    { nameWithOwner: '' },
    { nameWithOwner: 'example' },
    { nameWithOwner: 'a/b/c' },
    { visibility: null },
    { visibility: 'Private' },
    { visibility: 'PRIVATE ' },
    { viewerPermission: 1 },
    { viewerPermission: false },
    { viewerPermission: ['WRITE'] },
  ])('項目の形が違う答え %j は、読み替えずに失敗', (overrides) => {
    const answer = {
      nameWithOwner: 'example/app',
      visibility: 'PRIVATE',
      viewerPermission: 'WRITE',
      ...overrides,
    };
    expect(GhRepositorySchema.safeParse(answer).success).toBe(false);
  });

  it('大文字と小文字だけが違う名前は同じリポジトリとし、GitHub の書き方を使う', async () => {
    const { result } = await readWith({ nameWithOwner: 'Example/App' });
    expect(result._unsafeUnwrap()).toMatchObject({ repository: 'Example/App' });

    const requested = QaRepositoryNameSchema.parse('EXAMPLE/aPP');
    const answers = await Promise.all([
      readWith({}, null, null, requested),
      readWith({ visibility: 'PUBLIC' }, null, null, requested),
      readWith({ visibility: 'PUBLIC' }, 'text', null, requested),
    ]);
    answers.forEach((answer) => {
      expect(answer.result._unsafeUnwrap()).toMatchObject({ repository: 'example/app' });
      expect(answer.calls[0]?.args).toContain('EXAMPLE/aPP');
    });
  });

  it.each(['READ', 'TRIAGE'])(
    '上げてよくても、権限が %s なら上げる前に失敗',
    async (permission) => {
      const { result } = await readWith({ viewerPermission: permission });
      expect(result._unsafeUnwrapErr()).toEqual({ code: 'release_write_denied' });
    },
  );

  it('上げないときは、権限が足りなくても失敗にしない', async () => {
    const { result } = await readWith({ visibility: 'PUBLIC', viewerPermission: 'READ' });
    expect(result._unsafeUnwrap()).toMatchObject({ decision: 'withheld' });
  });

  it.each([null, '', 'ADMIN', 'MAINTAIN'])(
    '権限が %j のときは止めず、GitHub の答えに任せる',
    async (viewerPermission) => {
      const { result } = await readWith({ viewerPermission });
      expect(result._unsafeUnwrap()).toMatchObject({ decision: 'allowed' });
    },
  );
});

describe('describeQaEvidenceAudienceIssue', () => {
  it('種類ごとに違う文面を返し、gh の失敗は gh の文面を使う', () => {
    const issue = { code: 'gh_rate_limited', command: 'repo view', httpStatus: null } as const;
    expect(describeQaEvidenceAudienceIssue({ code: 'repository_mismatched' })).toBe(
      '証跡の公開範囲を調べたリポジトリが、PR のリポジトリと違います。リポジトリの名前を確認してください',
    );
    expect(describeQaEvidenceAudienceIssue({ code: 'release_write_denied' })).toBe(
      '証跡を上げる権限がありません。リポジトリへの書き込みの権限が要ります',
    );
    expect(describeQaEvidenceAudienceIssue(issue)).toBe(describeQaGhIssue(issue));
  });
});
