import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { type CheckResult, CheckResultSchema, type ExecParams } from '../runner.type.ts';
import {
  type FakeGhAsset,
  type FakeGhCommand,
  FakeGhCommandSchema,
  type FakeGhOutput,
  type FakeGhRelease,
  type FakeGitHub,
  type FakeGitHubOptions,
  type NamedFakeGhAsset,
} from './qa-gh-fake.type.ts';

const REPOSITORY = 'example/app';

export const EMPTY_FAKE_RELEASE: FakeGhRelease = {
  isDraft: false,
  isImmutable: false,
  assets: [],
};

export const newFakeAsset = (content: Uint8Array, asset: NamedFakeGhAsset): FakeGhAsset => ({
  size: content.length,
  digest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
  state: 'uploaded',
  ...asset,
});

const readCommand = ({ args }: ExecParams): FakeGhCommand | null => {
  const [group, target = ''] = args.slice(2);
  const name = group === 'api' ? target.split('/')[3] : target;
  const parsed = FakeGhCommandSchema.safeParse(`${group} ${name}`);
  return parsed.success ? parsed.data : null;
};

const renderRelease = (tag: string, release: FakeGhRelease): string =>
  JSON.stringify({
    ...release,
    assets: release.assets.map((asset) => ({
      url: `https://github.com/${REPOSITORY}/releases/download/${tag}/${asset.name}`,
      ...asset,
      contentType: 'application/x-tar',
    })),
  });

const newCheckResult = (
  { name }: ExecParams,
  { exitCode = 0, stdout = '', stderr = '' }: FakeGhOutput,
): CheckResult =>
  CheckResultSchema.parse({
    status: exitCode === 0 ? 'passed' : 'failed',
    ok: exitCode === 0,
    name,
    durationMs: 1,
    exitCode,
    stdout,
    stderr,
  });

export const createFakeGitHub = (options: FakeGitHubOptions = {}): FakeGitHub => {
  const calls: ExecParams[] = [];
  const releases = new Map(Object.entries(options.releases ?? {}));
  const uploads = new Map<string, Uint8Array>();
  const visibilities = [options.visibility ?? 'PRIVATE'];
  const store = options.store ?? ((asset: FakeGhAsset) => [asset]);

  const listCommands = (): readonly (FakeGhCommand | null)[] => calls.map(readCommand);

  const answer = ({ args, cwd }: ExecParams, command: FakeGhCommand): FakeGhOutput => {
    const [tag = '', name = ''] = args.slice(4);
    switch (command) {
      case 'api contents':
        return {
          stdout: JSON.stringify({
            encoding: 'base64',
            content: Buffer.from(options.setting ?? '{}').toString('base64'),
          }),
        };
      case 'api immutable-releases':
        return { stdout: '{"enabled":false}' };
      case 'repo view':
        return {
          stdout: JSON.stringify({
            nameWithOwner: REPOSITORY,
            visibility: visibilities.length > 1 ? visibilities.shift() : visibilities[0],
            viewerPermission: 'WRITE',
          }),
        };
      case 'release view': {
        const release = releases.get(tag);
        return release === undefined
          ? { exitCode: 1, stderr: 'release not found' }
          : { stdout: renderRelease(tag, release) };
      }
      case 'release create':
        if (options.created !== null) {
          releases.set(tag, options.created ?? EMPTY_FAKE_RELEASE);
        }
        return { stdout: `https://github.com/${REPOSITORY}/releases/tag/${tag}` };
      case 'release upload': {
        const content = readFileSync(join(cwd, name));
        const release = releases.get(tag) ?? EMPTY_FAKE_RELEASE;
        uploads.set(name, content);
        releases.set(tag, {
          ...release,
          assets: [...release.assets, ...store(newFakeAsset(content, { name }))],
        });
        return {};
      }
    }
  };

  const respond = (call: ExecParams): FakeGhOutput => {
    const command = readCommand(call);
    if (command === null) {
      return { exitCode: 1, stderr: `unknown command: ${call.args.slice(2).join(' ')}` };
    }
    const count = listCommands().filter((name) => name === command).length;
    options.beforeAnswer?.({ command, count, releases });
    return options.outputs?.[command] ?? answer(call, command);
  };

  return {
    calls,
    listCommands,
    uploads,
    setVisibilities: (...next) => {
      visibilities.splice(0, visibilities.length, ...next);
    },
    exec: (call) => {
      calls.push(call);
      return okAsync(newCheckResult(call, respond(call)));
    },
  };
};
