import { okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { describeQaEvidenceAudienceIssue, readQaEvidenceAudience } from './qa-evidence-audience.ts';
import {
  type QaEvidenceAllowedAudience,
  type QaPublicEvidence,
  QaPublicEvidenceSchema,
} from './qa-evidence-audience.type.ts';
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
) => {
  const calls: ExecParams[] = [];
  const result = await readQaEvidenceAudience(
    { cwd: DirectoryPathSchema.parse('/repo'), repository: REPOSITORY, publicEvidence },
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
    expect(calls.map(({ args }) => args.join(' '))).toEqual([
      'GH_PAGER=cat gh repo view example/app --json nameWithOwner,visibility,viewerPermission',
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

  it('公開の設定に、画面や trace を含む種類は書けない', () => {
    expect(QaPublicEvidenceSchema.options).toEqual(['text']);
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

  it('公開範囲を調べられなければ失敗', async () => {
    const { result } = await readWith({}, 'text', { exitCode: 4, stderr: '' });
    expect(result._unsafeUnwrapErr()).toMatchObject({ code: 'gh_unauthenticated' });
  });

  it('違うリポジトリの答えが返れば失敗', async () => {
    const { result } = await readWith({ nameWithOwner: 'example/renamed' });
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'repository_mismatched' });
  });

  it('大文字と小文字だけが違う名前は同じリポジトリとし、GitHub の書き方を使う', async () => {
    const { result } = await readWith({ nameWithOwner: 'Example/App' });
    expect(result._unsafeUnwrap()).toMatchObject({ repository: 'Example/App' });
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
    const messages = [
      describeQaEvidenceAudienceIssue({ code: 'repository_mismatched' }),
      describeQaEvidenceAudienceIssue({ code: 'release_write_denied' }),
      describeQaEvidenceAudienceIssue({
        code: 'gh_rate_limited',
        command: 'repo view',
        httpStatus: null,
      }),
    ];
    expect(new Set(messages).size).toBe(3);
    expect(messages[1]).toContain('権限');
    expect(messages[2]).toContain('gh repo view');
  });
});
