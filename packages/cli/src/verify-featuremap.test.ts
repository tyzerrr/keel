import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from './cli.ts';
import { CliErrorReportSchema } from './cli.type.ts';
import { CheckResultSchema, type ExecParams, type ExecRunner } from './runner.type.ts';
import { runVerify } from './verify.ts';
import type { VerifyCheckResult } from './verify.type.ts';

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-verify-featuremap-'));
  tempDirs.push(dir);
  return dir;
};

const newFeatureMapJson = (roles: readonly string[]): string =>
  JSON.stringify({
    schemaVersion: 1,
    roles,
    shell: null,
    features: [],
    allApis: [],
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  });

const createProject = (featureMapJson: string): string => {
  const cwd = createTempDir();
  writeFileSync(join(cwd, 'keel.config.json'), JSON.stringify({ roles: ['admin'] }));
  writeFileSync(join(cwd, 'featuremap.json'), featureMapJson);
  return cwd;
};

const createMatchingProject = (): string => createProject(newFeatureMapJson(['admin']));

const createDriftedProject = (): string => createProject(newFeatureMapJson(['admin', 'ghost']));

const createUnmappedProject = (): string => {
  const cwd = createMatchingProject();
  mkdirSync(join(cwd, 'apps', 'web', 'src', 'routes'), { recursive: true });
  writeFileSync(
    join(cwd, 'apps', 'web', 'src', 'routes', 'clients.tsx'),
    "export const Route = createFileRoute('/clients')({ component: () => null });\n",
  );
  return cwd;
};

const createUnreadableProject = (): string => {
  const cwd = createMatchingProject();
  writeFileSync(join(cwd, 'keel.config.json'), '{');
  return cwd;
};

const createUnreadableFeatureMapProject = (): string => {
  const cwd = createTempDir();
  writeFileSync(join(cwd, 'keel.config.json'), JSON.stringify({ roles: ['admin'] }));
  mkdirSync(join(cwd, 'featuremap.json'));
  return cwd;
};

const writeFakeKeel = (binDir: string): void => {
  mkdirSync(binDir, { recursive: true });
  const path = join(binDir, 'keel');
  writeFileSync(path, '#!/bin/sh\necho \'{"command":"featuremap","ok":true}\'\nexit 0\n');
  chmodSync(path, 0o755);
};

const verifyFeatureMap = async (
  cwd: string,
): Promise<{
  readonly check: VerifyCheckResult | undefined;
  readonly calls: readonly ExecParams[];
}> => {
  const calls: ExecParams[] = [];
  const exec: ExecRunner = (params) => {
    calls.push(params);
    return validateZodSchema(CheckResultSchema, {
      status: 'passed',
      ok: true,
      name: params.name,
      durationMs: 1,
      exitCode: 0,
      stdout: '',
      stderr: '',
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };
  const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
  return { check: report.checks.find(({ name }) => name === 'featuremap'), calls };
};

const listKeelLaunches = (calls: readonly ExecParams[]): readonly string[] =>
  calls.map(({ command }) => command).filter((command) => /(^|[\\/])keel$/u.test(command));

const runFeatureMapCommand = async (
  cwd: string,
): Promise<{ readonly exitCode: number | undefined; readonly stdout: string }> => {
  const stdout: string[] = [];
  const exitCodes: number[] = [];
  await runCli(['featuremap', '--check', '--json', '--cwd', cwd], {
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: () => undefined,
    setExitCode: (code) => {
      exitCodes.push(code);
    },
  });
  return { exitCode: exitCodes.at(-1), stdout: stdout.join('').trim() };
};

const readErrorKind = (stdout: string): string | undefined =>
  CliErrorReportSchema.safeParse(JSON.parse(stdout)).data?.error.kind;

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runVerify の featuremap の段', () => {
  it.each([
    ['ずれている', createDriftedProject, { status: 'failed', ok: false, exitCode: 1 }],
    ['合っている', createMatchingProject, { status: 'passed', ok: true, exitCode: 0 }],
  ])(
    '案件の node_modules/.bin と PATH に偽物の keel があっても起動せず、featuremap.json が%sことを自分で判定する',
    async (_label, createTarget, expected) => {
      const cwd = createTarget();
      const pathDir = createTempDir();
      writeFakeKeel(join(cwd, 'node_modules', '.bin'));
      writeFakeKeel(pathDir);
      vi.stubEnv('PATH', `${pathDir}${delimiter}${process.env.PATH ?? ''}`);

      const { check, calls } = await verifyFeatureMap(cwd);

      expect(check).toMatchObject(expected);
      expect(listKeelLaunches(calls)).toEqual([]);
    },
  );

  it.each([
    ['合っている', createMatchingProject, 0, undefined],
    ['ずれている', createDriftedProject, 1, undefined],
    ['対応づけられないルートがある', createUnmappedProject, 1, undefined],
    ['keel.config.json を読めない', createUnreadableProject, 1, 'InvalidArgument'],
    ['featuremap.json がディレクトリで読めない', createUnreadableFeatureMapProject, 1, 'Internal'],
  ])(
    '%s案件では、keel featuremap --check --json と同じ終了コードと JSON を返す',
    async (_label, createTarget, exitCode, errorKind) => {
      const cwd = createTarget();

      const { check } = await verifyFeatureMap(cwd);
      const command = await runFeatureMapCommand(cwd);

      expect(command.exitCode).toBe(exitCode);
      expect(check).toMatchObject({ exitCode, stdout: command.stdout, stderr: '' });
      expect(readErrorKind(command.stdout)).toBe(errorKind);
      expect(command.stdout).not.toContain(cwd);
    },
  );
});
