import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ExecParamsSchema } from '../runner.type.ts';
import { createFakeGitHub, EMPTY_FAKE_RELEASE, newFakeAsset } from './qa-gh-fake.ts';
import type { FakeGitHub } from './qa-gh-fake.type.ts';

const TAG = 'qa-evidence-2026-12';
const NAME = 'bundle.tar';
const CONTENT = Buffer.from('bundle');
const EXISTING = newFakeAsset(Buffer.from('existing'), { name: NAME });
const VIEW = ['release', 'view', TAG, '--repo', 'example/app'];
const CREATE = ['release', 'create', TAG, '--repo', 'example/app'];
const UPLOAD = ['release', 'upload', TAG, NAME, '--repo', 'example/app'];

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'keel-qa-gh-fake-'));
  tempDirs.push(directory);
  writeFileSync(join(directory, NAME), CONTENT);
  return directory;
};

const run = async (
  { exec }: FakeGitHub,
  args: readonly string[],
  env: readonly string[] = ['GH_PAGER=cat'],
) => {
  const params = ExecParamsSchema.parse({
    name: 'gh',
    command: 'env',
    args: [...env, 'gh', ...args],
    cwd: createDirectory(),
    timeoutMs: 1_000,
  });
  const { exitCode, stdout, stderr } = (await exec(params))._unsafeUnwrap();
  return { exitCode, stdout, stderr };
};

const readAssets = async (github: FakeGitHub): Promise<unknown> =>
  JSON.parse((await run(github, VIEW)).stdout).assets;

describe('createFakeGitHub', () => {
  it.each([
    { label: '知らないコマンド', args: ['release', 'delete', TAG] },
    { label: '知らない API', args: ['api', 'repos/example/app/releases'] },
    { label: '空のコマンド', args: [] },
  ])('$label には失敗を返し、知らない呼び出しとして残す', async ({ args }) => {
    const github = createFakeGitHub({ releases: { [TAG]: EMPTY_FAKE_RELEASE } });

    expect(await run(github, args)).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: `unknown command: ${['env', 'GH_PAGER=cat', 'gh', ...args].join(' ')}`,
    });
    expect(github.listCommands()).toEqual([null]);
  });

  it('環境変数の指定がいくつあっても、gh の後ろをコマンドと引数として読む', async () => {
    const github = createFakeGitHub();
    const env = ['GH_HOST=git.example.com', 'GH_PAGER=cat'];

    expect(await run(github, CREATE, env)).toMatchObject({ exitCode: 0 });
    expect(await run(github, UPLOAD, env)).toMatchObject({ exitCode: 0 });

    expect(github.listCommands()).toEqual(['release create', 'release upload']);
    expect(github.uploads.get(NAME)).toEqual(CONTENT);
  });

  it('gh でないコマンドは、知らない呼び出しとして失敗にする', async () => {
    const github = createFakeGitHub();
    const params = ExecParamsSchema.parse({
      name: 'git',
      command: 'git',
      args: ['release', 'view'],
      cwd: '/project',
      timeoutMs: 1_000,
    });

    expect((await github.exec(params))._unsafeUnwrap()).toMatchObject({
      exitCode: 1,
      stderr: 'unknown command: git release view',
    });
  });

  it('すでにある Release は作れず、上がっているアセットも残る', async () => {
    const release = { ...EMPTY_FAKE_RELEASE, assets: [EXISTING] };
    const github = createFakeGitHub({ releases: { [TAG]: release } });

    expect(await run(github, CREATE)).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'HTTP 422: Validation Failed\nRelease.tag_name already exists',
    });
    expect(await readAssets(github)).toEqual([expect.objectContaining(EXISTING)]);
  });

  it('作った Release を、もう一度は作れない', async () => {
    const github = createFakeGitHub();

    expect(await run(github, CREATE)).toMatchObject({ exitCode: 0 });
    expect(await run(github, CREATE)).toMatchObject({ exitCode: 1 });
  });

  it('すでにある名前のアセットは上げられず、前の中身が残る', async () => {
    const release = { ...EMPTY_FAKE_RELEASE, assets: [EXISTING] };
    const github = createFakeGitHub({ releases: { [TAG]: release } });

    expect(await run(github, UPLOAD)).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: `asset under the same name already exists: [${NAME}]`,
    });
    expect(await readAssets(github)).toEqual([expect.objectContaining(EXISTING)]);
    expect(github.uploads.size).toBe(0);
  });

  it('無い Release には上げられず、Release も作らない', async () => {
    const github = createFakeGitHub();

    expect(await run(github, UPLOAD)).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'release not found',
    });
    expect(github.uploads.size).toBe(0);
    expect(await run(github, VIEW)).toMatchObject({ exitCode: 1, stderr: 'release not found' });
  });
});
