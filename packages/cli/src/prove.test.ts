import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFormalConformanceSuite,
  evaluateTypeScriptConformanceSuite,
} from './formal-conformance.ts';
import { runProve } from './prove.ts';
import {
  FormalAuditSummarySchema,
  type ProveOracleRunner,
  ProveReportSchema,
} from './prove.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const tempDirs: string[] = [];

const createTempProject = (): DirectoryPath => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-prove-'));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const createFormalProject = (options?: { readonly withConformance?: boolean }): DirectoryPath => {
  const cwd = createTempProject();
  const formalDir = join(cwd, 'formal');
  mkdirSync(formalDir, { recursive: true });
  writeFileSync(join(formalDir, 'lakefile.toml'), 'name = "keel"\n');
  if (options?.withConformance) {
    writeFileSync(join(formalDir, 'ConformanceMain.lean'), 'def main : IO Unit := pure ()\n');
  }
  return cwd;
};

const newCheckResult = (params: {
  readonly name: string;
  readonly ok: boolean;
  readonly stdout?: string;
  readonly stderr?: string;
}): CheckResult =>
  CheckResultSchema.parse({
    status: params.ok ? 'passed' : 'failed',
    ok: params.ok,
    name: params.name,
    durationMs: 12,
    exitCode: params.ok ? 0 : 1,
    stdout: params.stdout ?? '',
    stderr: params.stderr ?? '',
  });

const VALID_AUDIT_JSON = JSON.stringify({
  ok: true,
  requiredTheorems: 87,
  verifiedTheorems: 87,
  checkedKeelDecls: 1334,
  approvedAxioms: ['propext', 'Classical.choice', 'Quot.sound'],
  duplicateRequiredTheorems: [],
  missingTheorems: [],
  nonTheoremDecls: [],
  unapprovedAxioms: [],
  forbiddenDecls: [],
  unimportedFiles: [],
});

const matchingOracle: ProveOracleRunner = () => {
  const suite = buildFormalConformanceSuite();
  const output = evaluateTypeScriptConformanceSuite(suite);
  return okAsync(JSON.stringify({ ok: true, ...output }));
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runProve', () => {
  it('formal/lakefile.toml も formal/lakefile.lean も存在しない場合は InvalidArgument を返す', async () => {
    const cwd = createTempProject();
    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(newCheckResult({ name: params.name, ok: true }));
    };

    const result = await runProve({ cwd }, { exec: fakeExec });

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    expect(calls).toHaveLength(0);
  });

  it('lake build + formal-audit + conformance の全段が成功すると ok=true の ProveReport を返す', async () => {
    const cwd = createFormalProject({ withConformance: true });
    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      if (params.name === 'formal-audit') {
        return okAsync(newCheckResult({ name: params.name, ok: true, stdout: VALID_AUDIT_JSON }));
      }
      return okAsync(newCheckResult({ name: params.name, ok: true, stdout: 'Build completed' }));
    };

    const report = (
      await runProve({ cwd }, { exec: fakeExec, runOracle: matchingOracle })
    )._unsafeUnwrap();

    expect(ProveReportSchema.safeParse(report).success).toBe(true);
    expect(report.command).toBe('prove');
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual(['lake-build', 'formal-audit', 'conformance']);
    expect(report.checks.every((c) => c.ok)).toBe(true);
    expect(FormalAuditSummarySchema.safeParse(report.audit).success).toBe(true);
    expect(report.audit?.verifiedTheorems).toBe(87);
    expect(report.conformance?.ok).toBe(true);
    expect(report.conformance?.mismatchCount).toBe(0);
    expect(report.conformance?.totalCases).toBeGreaterThanOrEqual(6000);
    expect(report.conformance?.mutationsCaught).toBe(10);
    expect(calls.map((c) => c.command)).toEqual([
      'lake',
      join(cwd, 'formal', '.lake', 'build', 'bin', 'keel-formal-audit'),
    ]);
  });

  it('ConformanceMain.lean を持たない下流プロジェクトでは lake-build + formal-audit のみで ok=true / conformance=null を返す', async () => {
    const cwd = createFormalProject({ withConformance: false });
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          stdout: params.name === 'formal-audit' ? VALID_AUDIT_JSON : '',
        }),
      );

    const report = (await runProve({ cwd }, { exec: fakeExec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual(['lake-build', 'formal-audit']);
    expect(report.audit?.ok).toBe(true);
    expect(report.conformance).toBeNull();
  });

  it('初回は存在せず lake build の実行中に .lake/build/bin/keel-formal-oracle が生成された場合でも conformance を実行し durationMs を計測する', async () => {
    const cwd = createFormalProject({ withConformance: false });
    const binDir = join(cwd, 'formal', '.lake', 'build', 'bin');
    const oracleBinPath = join(binDir, 'keel-formal-oracle');
    const oracleOutputPath = join(binDir, 'oracle-output.json');
    const suite = buildFormalConformanceSuite();
    const expectedOutput = evaluateTypeScriptConformanceSuite(suite);
    const timestamps = [1_000, 1_145];
    let tick = 0;

    const fakeExec: ExecRunner = (params) => {
      if (params.name === 'lake-build') {
        mkdirSync(binDir, { recursive: true });
        writeFileSync(oracleOutputPath, JSON.stringify({ ok: true, ...expectedOutput }));
        writeFileSync(
          oracleBinPath,
          '#!/bin/sh\ncat >/dev/null\ncat "$(dirname "$0")/oracle-output.json"\n',
        );
        chmodSync(oracleBinPath, 0o755);
        return okAsync(newCheckResult({ name: params.name, ok: true, stdout: 'Build completed' }));
      }
      return okAsync(newCheckResult({ name: params.name, ok: true, stdout: VALID_AUDIT_JSON }));
    };

    const report = (
      await runProve(
        { cwd },
        {
          exec: fakeExec,
          now: () => {
            const value = timestamps[tick] ?? 1_145;
            tick += 1;
            return value;
          },
        },
      )
    )._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual(['lake-build', 'formal-audit', 'conformance']);
    expect(report.checks[2]?.ok).toBe(true);
    expect(report.checks[2]?.durationMs).toBe(145);
    expect(report.conformance?.ok).toBe(true);
    expect(report.conformance?.mismatchCount).toBe(0);
    expect(report.conformance?.mutationsCaught).toBe(10);
  });

  it('lake build が失敗すると formal-audit 以降を実行せず ok=false を返す', async () => {
    const cwd = createFormalProject({ withConformance: true });
    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({ name: params.name, ok: false, stderr: 'unknown identifier foo' }),
      );
    };

    const report = (
      await runProve({ cwd }, { exec: fakeExec, runOracle: matchingOracle })
    )._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.map((c) => c.name)).toEqual(['lake-build']);
    expect(report.audit).toBeNull();
    expect(report.conformance).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('formal-audit が unapprovedAxioms を検出した場合は exit 0 でも ok=false にし audit 違反を保持する', async () => {
    const cwd = createFormalProject({ withConformance: true });
    const taintedAuditJson = JSON.stringify({
      ok: false,
      requiredTheorems: 87,
      verifiedTheorems: 86,
      checkedKeelDecls: 1334,
      approvedAxioms: ['propext', 'Classical.choice', 'Quot.sound'],
      duplicateRequiredTheorems: [],
      missingTheorems: [],
      nonTheoremDecls: [],
      unapprovedAxioms: [{ decl: 'Keel.Money.addMoney_comm', axiom: 'sorryAx' }],
      forbiddenDecls: [],
      unimportedFiles: [],
    });
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          stdout: params.name === 'formal-audit' ? taintedAuditJson : '',
        }),
      );

    const report = (
      await runProve({ cwd }, { exec: fakeExec, runOracle: matchingOracle })
    )._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.map((c) => c.name)).toEqual(['lake-build', 'formal-audit']);
    expect(report.checks[1]?.ok).toBe(false);
    expect(report.checks[1]?.stderr).toContain('unapprovedAxioms=1');
    expect(report.audit?.unapprovedAxioms).toEqual([
      { decl: 'Keel.Money.addMoney_comm', axiom: 'sorryAx' },
    ]);
    expect(report.conformance).toBeNull();
  });

  it('formal-audit が不正 JSON を出力した場合は audit=null・ok=false を返す', async () => {
    const cwd = createFormalProject({ withConformance: true });
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          stdout: params.name === 'formal-audit' ? '{not-json' : '',
        }),
      );

    const report = (
      await runProve({ cwd }, { exec: fakeExec, runOracle: matchingOracle })
    )._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.audit).toBeNull();
    expect(report.checks[1]?.ok).toBe(false);
    expect(report.checks[1]?.stderr).toContain('JSON 解析に失敗');
  });

  it('オラクルが TypeScript 実装と不一致な結果を返した場合は ok=false と mismatchCount > 0 を返す', async () => {
    const cwd = createFormalProject({ withConformance: true });
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          stdout: params.name === 'formal-audit' ? VALID_AUDIT_JSON : '',
        }),
      );
    const mismatchedOracle: ProveOracleRunner = () => {
      const suite = buildFormalConformanceSuite();
      const output = evaluateTypeScriptConformanceSuite(suite);
      return okAsync(
        JSON.stringify({
          ok: true,
          ...output,
          constants: { ...output.constants, maxUnitPrice: '99999998' },
        }),
      );
    };

    const report = (
      await runProve({ cwd }, { exec: fakeExec, runOracle: mismatchedOracle })
    )._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks[2]?.name).toBe('conformance');
    expect(report.checks[2]?.ok).toBe(false);
    expect(report.conformance?.ok).toBe(false);
    expect(report.conformance?.mismatchCount).toBeGreaterThan(0);
  });

  it('オラクルの起動失敗または不正 JSON は ok=false・conformance=null として記録する', async () => {
    const cwd = createFormalProject({ withConformance: true });
    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          stdout: params.name === 'formal-audit' ? VALID_AUDIT_JSON : '',
        }),
      );

    const failedExecReport = (
      await runProve(
        { cwd },
        {
          exec: fakeExec,
          runOracle: () => errAsync(newInternalError(new Error('ENOENT oracle'))),
        },
      )
    )._unsafeUnwrap();
    expect(failedExecReport.ok).toBe(false);
    expect(failedExecReport.conformance).toBeNull();
    expect(failedExecReport.checks[2]?.stderr).toContain('ENOENT oracle');

    const badJsonReport = (
      await runProve({ cwd }, { exec: fakeExec, runOracle: () => okAsync('not-json') })
    )._unsafeUnwrap();
    expect(badJsonReport.ok).toBe(false);
    expect(badJsonReport.conformance).toBeNull();
    expect(badJsonReport.checks[2]?.stderr).toContain('JSON 解析に失敗');
  });
});
