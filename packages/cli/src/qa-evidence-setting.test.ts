import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { describeQaEvidenceSettingIssue, readQaPublicEvidence } from './qa-evidence-setting.ts';
import { GITHUB_ENV_NAMES } from './qa-gh.ts';
import { QaRepositoryNameSchema } from './qa-report-command.type.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const NOT_FOUND = 'gh: Not Found (HTTP 404)';

type Output = { readonly exitCode?: number; readonly stdout?: string; readonly stderr?: string };

const createGitHub = (
  output: Output,
): { readonly exec: ExecRunner; readonly calls: ExecParams[] } => {
  const calls: ExecParams[] = [];
  const { exitCode = 0, stdout = '', stderr = '' } = output;
  return {
    calls,
    exec: (params) => {
      calls.push(params);
      return okAsync(
        CheckResultSchema.parse({
          status: exitCode === 0 ? 'passed' : 'failed',
          ok: exitCode === 0,
          name: params.name,
          durationMs: 1,
          exitCode,
          stdout,
          stderr,
        }),
      );
    },
  };
};

const read = (exec: ExecRunner) =>
  readQaPublicEvidence(
    {
      cwd: DirectoryPathSchema.parse('/work/app'),
      repository: QaRepositoryNameSchema.parse('example/app'),
    },
    { exec },
  );

const newFileAnswer = (text: string): string =>
  JSON.stringify({
    type: 'file',
    encoding: 'base64',
    size: Buffer.byteLength(text),
    content: Buffer.from(text).toString('base64').replaceAll(/.{60}/g, '$&\n'),
  });

const readContent = (text: string) => read(createGitHub({ stdout: newFileAnswer(text) }).exec);

describe('readQaPublicEvidence', () => {
  it('ブランチを指定せずに、GitHub の既定のブランチの設定を、読むだけの gh で 1 回読む', async () => {
    const { exec, calls } = createGitHub({
      stdout: newFileAnswer('{"qa":{"publicEvidence":"text"}}'),
    });

    expect((await read(exec))._unsafeUnwrap()).toBe('text');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      command: 'env',
      args: ['GH_PAGER=cat', 'gh', 'api', 'repos/example/app/contents/keel.config.json'],
      cwd: '/work/app',
      passEnv: GITHUB_ENV_NAMES,
    });
  });

  it('知らない項目があっても、公開の設定だけを読む', async () => {
    const setting = await readContent(
      '{"roles":["管理者"],"apps":{},"qa":{"backend":"docker","publicEvidence":"text"}}',
    );

    expect(setting._unsafeUnwrap()).toBe('text');
  });

  it.each(['{}', '{"roles":["admin"]}', '{"qa":{}}', '{"qa":{"backend":"docker"}}'])(
    '設定の無い %s は、設定なしとする',
    async (stdout) => {
      expect((await readContent(stdout))._unsafeUnwrap()).toBeNull();
    },
  );

  it('ファイルが無ければ、設定なしとする', async () => {
    const { exec } = createGitHub({ exitCode: 1, stderr: NOT_FOUND });

    expect((await read(exec))._unsafeUnwrap()).toBeNull();
  });

  it.each([
    '{"qa":{"publicEvidence":"full"}}',
    '{"qa":{"publicEvidence":""}}',
    '{"qa":{"publicEvidence":"TEXT"}}',
    '{"qa":{"publicEvidence":true}}',
    '{"qa":{"publicEvidence":null}}',
    '{"qa":{"publicEvidence":["text"]}}',
    '{"qa":"text"}',
    '[]',
    'null',
    '{"qa":',
    '',
  ])('読めない設定 %s は、設定なしと読まずに失敗', async (stdout) => {
    expect((await readContent(stdout))._unsafeUnwrapErr()).toEqual({
      code: 'evidence_setting_invalid',
    });
  });

  it.each([
    ['ファイルではなくディレクトリ', '[]'],
    ['大きすぎて中身が無い', '{"type":"file","encoding":"none","content":""}'],
    ['中身の項目が無い', '{"type":"file","encoding":"base64"}'],
    ['JSON でない', '{"qa":{}'],
  ])('GitHub の答えが、%s ときは、設定なしと読まずに失敗', async (_name, stdout) => {
    const { exec } = createGitHub({ stdout });

    expect((await read(exec))._unsafeUnwrapErr()).toMatchObject({ code: 'gh_output_invalid' });
  });

  it.each([
    { stderr: 'gh: Bad credentials (HTTP 401)', code: 'gh_unauthenticated' },
    { stderr: 'gh: API rate limit exceeded (HTTP 403)', code: 'gh_rate_limited' },
    { stderr: 'gh: Forbidden (HTTP 403)', code: 'gh_permission_denied' },
    { stderr: 'gh: Server Error (HTTP 502)', code: 'gh_failed' },
  ])('$code は、設定なしと読まずに失敗', async ({ stderr, code }) => {
    const { exec } = createGitHub({ exitCode: 1, stderr });

    expect((await read(exec))._unsafeUnwrapErr()).toMatchObject({ code, command: 'api' });
  });

  it('gh を起動できなければ失敗', async () => {
    const issue = await read(() => errAsync(newInternalError(new Error('spawn failed'))));

    expect(issue._unsafeUnwrapErr()).toMatchObject({ code: 'gh_unavailable' });
  });
});

describe('describeQaEvidenceSettingIssue', () => {
  it('設定の誤りは、どこの何を直すかを書く', async () => {
    const issue = (await readContent('{"qa":{"publicEvidence":"full"}}'))._unsafeUnwrapErr();

    const text = describeQaEvidenceSettingIssue(issue);

    expect(text).toContain('既定のブランチ');
    expect(text).toContain('keel.config.json');
    expect(text).toContain('qa.publicEvidence');
    expect(text).toContain('text');
  });

  it('gh の失敗は gh の文面を使う', async () => {
    const { exec } = createGitHub({ exitCode: 4 });

    const text = describeQaEvidenceSettingIssue((await read(exec))._unsafeUnwrapErr());

    expect(text).toMatch(/^gh api: /);
  });
});
