import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { newCheckResult } from './runner.js';
import type { ExecParams, ExecRunner } from './runner.type.js';
import { runVerify } from './verify.js';
import { VerifyReportSchema } from './verify.type.js';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-verify-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runVerify', () => {
  it('package.json が無い場合は再帰 pnpm 引数を使い lint チェックに lint: 接頭辞を付ける', async () => {
    const cwd = createTempProject();
    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 4,
          exitCode: 0,
          stdout: '',
          stderr: '',
        }),
      );
    };

    const result = await runVerify({ cwd }, { exec: fakeExec });

    expect(result.isOk()).toBe(true);
    const report = result._unsafeUnwrap();
    expect(VerifyReportSchema.safeParse(report).success).toBe(true);
    expect(report.command).toBe('verify');
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      'typecheck',
      'lint:biome',
      'lint:oxlint',
      'test',
    ]);
    expect(calls[0]?.command).toBe('pnpm');
    expect(calls[0]?.args).toEqual(['-r', '--if-present', 'typecheck']);
    expect(calls[3]?.command).toBe('pnpm');
    expect(calls[3]?.args).toEqual(['-r', '--if-present', 'test']);
  });

  it('ルート scripts と apps/api の openapi:check が定義されている場合はそれらを実行する', async () => {
    const cwd = createTempProject();
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' } }),
    );
    mkdirSync(join(cwd, 'apps', 'api'), { recursive: true });
    writeFileSync(
      join(cwd, 'apps', 'api', 'package.json'),
      JSON.stringify({ scripts: { 'openapi:check': 'tsx check.ts' } }),
    );

    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 2,
          exitCode: 0,
          stdout: '',
          stderr: '',
        }),
      );
    };

    const result = await runVerify({ cwd }, { exec: fakeExec });
    const report = result._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      'typecheck',
      'lint:biome',
      'lint:oxlint',
      'test',
      'openapi',
    ]);
    expect(calls[0]?.args).toEqual(['run', 'typecheck']);
    expect(calls[3]?.args).toEqual(['run', 'test']);
    expect(calls[4]?.command).toBe('pnpm');
    expect(calls[4]?.args).toEqual(['--dir', join(cwd, 'apps', 'api'), 'run', 'openapi:check']);
  });

  it('壊れた package.json でもクラッシュせずフォールバック引数で実行し失敗を集約する', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'package.json'), '{broken json');

    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: params.name !== 'test',
          durationMs: 1,
          exitCode: params.name === 'test' ? 1 : 0,
          stdout: '',
          stderr: params.name === 'test' ? 'test failed' : '',
        }),
      );

    const result = await runVerify({ cwd }, { exec: fakeExec });
    const report = result._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'test')?.ok).toBe(false);
  });
});
