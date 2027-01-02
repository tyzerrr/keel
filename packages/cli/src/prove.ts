import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  type InternalError,
  newInternalError,
  newInvalidArgumentError,
  validateZodSchema,
} from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  buildFormalConformanceSuite,
  compareFormalConformanceOutputs,
  evaluateTypeScriptConformanceSuite,
  verifySelfCheckMutations,
} from './formal-conformance.ts';
import type { FormalEvaluationOutput } from './formal-conformance.type.ts';
import { FormalOracleResponseSchema } from './formal-conformance.type.ts';
import type {
  FormalAuditSummary,
  FormalConformanceSummary,
  ProveDeps,
  ProveError,
  ProveOptions,
  ProveOracleRequest,
  ProveOracleRunner,
  ProveReport,
} from './prove.type.ts';
import {
  FormalAuditSummarySchema,
  ProveOptionsSchema,
  ProveOracleRequestSchema,
  ProveReportSchema,
} from './prove.type.ts';
import { parseExecParams, runExec } from './runner.ts';
import { type CheckResult, CheckResultSchema } from './runner.type.ts';

const FORMAL_DIR_NAME = 'formal';
const LAKEFILE_TOML = 'lakefile.toml';
const LAKEFILE_LEAN = 'lakefile.lean';
const CONFORMANCE_MAIN_LEAN = 'ConformanceMain.lean';
const MAX_ORACLE_BUFFER_BYTES = 64 * 1024 * 1024;
const LAKE_BUILD_TIMEOUT_MS = 600_000;
const ORACLE_TIMEOUT_MS = 60_000;

const parseJsonText = Result.fromThrowable(
  (raw: string): unknown => JSON.parse(raw),
  (cause) => (cause instanceof Error ? cause.message : String(cause)),
);

const runDefaultOracleSync = Result.fromThrowable(
  (request: ProveOracleRequest): string =>
    execFileSync(request.oracleBinPath, [], {
      input: request.payload,
      encoding: 'utf8',
      maxBuffer: MAX_ORACLE_BUFFER_BYTES,
      timeout: ORACLE_TIMEOUT_MS,
    }),
  (cause) => newInternalError(cause),
);

const defaultRunOracle: ProveOracleRunner = (request) =>
  runDefaultOracleSync(request).asyncAndThen((stdout) => okAsync(stdout));

const describeErrorCause = (error: InternalError): string =>
  error.cause instanceof Error ? error.cause.message : String(error.cause);

const isAuditSound = (summary: FormalAuditSummary): boolean =>
  summary.ok &&
  summary.requiredTheorems > 0 &&
  summary.verifiedTheorems === summary.requiredTheorems &&
  summary.duplicateRequiredTheorems.length === 0 &&
  summary.missingTheorems.length === 0 &&
  summary.nonTheoremDecls.length === 0 &&
  summary.unapprovedAxioms.length === 0 &&
  summary.forbiddenDecls.length === 0 &&
  summary.unimportedFiles.length === 0;

const describeAuditFailure = (summary: FormalAuditSummary): string => {
  const reasons: readonly string[] = [
    ...(summary.ok ? [] : ['ok=false']),
    ...(summary.requiredTheorems === 0 ? ['requiredTheorems=0'] : []),
    ...(summary.verifiedTheorems === summary.requiredTheorems
      ? []
      : [`verifiedTheorems=${summary.verifiedTheorems}/${summary.requiredTheorems}`]),
    ...(summary.duplicateRequiredTheorems.length === 0
      ? []
      : [`duplicateRequiredTheorems=${summary.duplicateRequiredTheorems.length}`]),
    ...(summary.missingTheorems.length === 0
      ? []
      : [`missingTheorems=${summary.missingTheorems.length}`]),
    ...(summary.nonTheoremDecls.length === 0
      ? []
      : [`nonTheoremDecls=${summary.nonTheoremDecls.length}`]),
    ...(summary.unapprovedAxioms.length === 0
      ? []
      : [`unapprovedAxioms=${summary.unapprovedAxioms.length}`]),
    ...(summary.forbiddenDecls.length === 0
      ? []
      : [`forbiddenDecls=${summary.forbiddenDecls.length}`]),
    ...(summary.unimportedFiles.length === 0
      ? []
      : [`unimportedFiles=${summary.unimportedFiles.length}`]),
  ];
  return `keel-formal-audit が不健全な結果を返しました: ${reasons.join(', ')}`;
};

const parseAuditSummary = (raw: string): Result<FormalAuditSummary, string> =>
  parseJsonText(raw)
    .mapErr((message) => `keel-formal-audit の JSON 解析に失敗しました: ${message}`)
    .andThen((parsed) =>
      validateZodSchema(FormalAuditSummarySchema, parsed).mapErr(
        (validationError) =>
          `keel-formal-audit の出力スキーマが不正です: ${validationError.message}`,
      ),
    );

const newFailedCheck = (params: {
  readonly name: string;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}): Result<CheckResult, InternalError> =>
  validateZodSchema(CheckResultSchema, {
    status: 'failed',
    ok: false,
    name: params.name,
    durationMs: params.durationMs,
    exitCode: 1,
    stdout: params.stdout,
    stderr: params.stderr,
  }).mapErr(newInternalError);

const newPassedCheck = (params: {
  readonly name: string;
  readonly durationMs: number;
  readonly stdout: string;
}): Result<CheckResult, InternalError> =>
  validateZodSchema(CheckResultSchema, {
    status: 'passed',
    ok: true,
    name: params.name,
    durationMs: params.durationMs,
    exitCode: 0,
    stdout: params.stdout,
    stderr: '',
  }).mapErr(newInternalError);

const newProveReport = (params: {
  readonly ok: boolean;
  readonly checks: readonly CheckResult[];
  readonly audit: FormalAuditSummary | null;
  readonly conformance: FormalConformanceSummary | null;
}): Result<ProveReport, InternalError> =>
  validateZodSchema(ProveReportSchema, {
    command: 'prove',
    ok: params.ok,
    checks: params.checks,
    audit: params.audit,
    conformance: params.conformance,
  }).mapErr(newInternalError);

const evaluateAuditStep = (
  auditCheck: CheckResult,
): Result<
  { readonly check: CheckResult; readonly audit: FormalAuditSummary | null },
  InternalError
> =>
  parseAuditSummary(auditCheck.stdout).match(
    (summary) => {
      if (auditCheck.ok && isAuditSound(summary)) {
        return ok({ check: auditCheck, audit: summary });
      }
      const detail = isAuditSound(summary)
        ? auditCheck.stderr || 'keel-formal-audit が非 0 終了しました'
        : describeAuditFailure(summary);
      return newFailedCheck({
        name: auditCheck.name,
        durationMs: auditCheck.durationMs,
        stdout: auditCheck.stdout,
        stderr: detail,
      }).map((failed) => ({ check: failed, audit: summary }));
    },
    (parseMessage) =>
      newFailedCheck({
        name: auditCheck.name,
        durationMs: auditCheck.durationMs,
        stdout: auditCheck.stdout,
        stderr:
          auditCheck.stderr.length > 0 ? `${auditCheck.stderr}\n${parseMessage}` : parseMessage,
      }).map((failed) => ({ check: failed, audit: null })),
  );

const evaluateConformanceStep = (params: {
  readonly oracleBinPath: string;
  readonly runOracle: ProveOracleRunner;
  readonly now: () => number;
}): ResultAsync<
  { readonly check: CheckResult; readonly conformance: FormalConformanceSummary | null },
  InternalError
> => {
  const startedAt = params.now();
  const elapsedMs = (): number => Math.max(0, Math.trunc(params.now() - startedAt));
  const suite = buildFormalConformanceSuite();
  const payload = JSON.stringify(suite);
  return validateZodSchema(ProveOracleRequestSchema, {
    oracleBinPath: params.oracleBinPath,
    payload,
  })
    .mapErr(newInternalError)
    .asyncAndThen(params.runOracle)
    .andThen((rawStdout) =>
      parseJsonText(rawStdout)
        .mapErr((message) => `keel-formal-oracle の JSON 解析に失敗しました: ${message}`)
        .andThen((parsed) =>
          validateZodSchema(FormalOracleResponseSchema, parsed).mapErr(
            (validationError) =>
              `keel-formal-oracle の出力スキーマが不正です: ${validationError.message}`,
          ),
        )
        .andThen((response) => {
          if (!response.ok) {
            return err(`keel-formal-oracle がエラーを返しました: ${response.error}`);
          }
          const leanOutput: FormalEvaluationOutput = {
            constants: response.constants,
            parseMoney: response.parseMoney,
            unitPriceAndQuantity: response.unitPriceAndQuantity,
            addMoney: response.addMoney,
            multiplyMoney: response.multiplyMoney,
            sumMoney: response.sumMoney,
            calcTax: response.calcTax,
            calcTotalWithTax: response.calcTotalWithTax,
            invoiceTotalWithTax: response.invoiceTotalWithTax,
            qaVerdict: response.qaVerdict,
            openApiAccess: response.openApiAccess,
            pagination: response.pagination,
            httpErrorMapping: response.httpErrorMapping,
          };
          const tsOutput = evaluateTypeScriptConformanceSuite(suite);
          const comparison = compareFormalConformanceOutputs({ leanOutput, tsOutput });
          const mutations = verifySelfCheckMutations(leanOutput);
          const summary: FormalConformanceSummary = {
            ok: comparison.ok && mutations.ok,
            totalCases: comparison.totalCases,
            mismatchCount: comparison.mismatchCount,
            mutationsCaught: mutations.mutationsCaught,
            mismatches: comparison.mismatches,
          };
          return ok(summary);
        })
        .match(
          (summary) =>
            (summary.ok
              ? newPassedCheck({
                  name: 'conformance',
                  durationMs: elapsedMs(),
                  stdout: JSON.stringify(summary),
                })
              : newFailedCheck({
                  name: 'conformance',
                  durationMs: elapsedMs(),
                  stdout: JSON.stringify(summary),
                  stderr: `Lean <-> TypeScript 照合に失敗しました (mismatchCount=${summary.mismatchCount}, mutationsCaught=${summary.mutationsCaught})`,
                })
            ).map((check) => ({ check, conformance: summary })),
          (errorMessage) =>
            newFailedCheck({
              name: 'conformance',
              durationMs: elapsedMs(),
              stdout: '',
              stderr: errorMessage,
            }).map((check) => ({ check, conformance: null })),
        ),
    )
    .orElse((oracleError) =>
      newFailedCheck({
        name: 'conformance',
        durationMs: elapsedMs(),
        stdout: '',
        stderr: `keel-formal-oracle の実行に失敗しました: ${describeErrorCause(oracleError)}`,
      }).map((check) => ({ check, conformance: null })),
    );
};

export const runProve = (
  options: ProveOptions,
  deps?: ProveDeps,
): ResultAsync<ProveReport, ProveError> =>
  validateZodSchema(ProveOptionsSchema, options).asyncAndThen((parsed) => {
    const formalDir = join(parsed.cwd, FORMAL_DIR_NAME);
    const hasLakefile =
      existsSync(join(formalDir, LAKEFILE_TOML)) || existsSync(join(formalDir, LAKEFILE_LEAN));
    if (!hasLakefile) {
      return errAsync(
        newInvalidArgumentError(
          `formal/lakefile.toml または formal/lakefile.lean が見つかりません: ${formalDir}`,
        ),
      );
    }

    const exec = deps?.exec ?? runExec;
    const runOracle = deps?.runOracle ?? defaultRunOracle;
    const readNow = deps?.now ?? (() => 0);
    const auditBinPath = join(formalDir, '.lake', 'build', 'bin', 'keel-formal-audit');
    const oracleBinPath = join(formalDir, '.lake', 'build', 'bin', 'keel-formal-oracle');

    return parseExecParams({
      name: 'lake-build',
      command: 'lake',
      args: ['build'],
      cwd: formalDir,
      timeoutMs: LAKE_BUILD_TIMEOUT_MS,
    })
      .mapErr(newInternalError)
      .asyncAndThen(exec)
      .andThen((lakeCheck): ResultAsync<ProveReport, ProveError> => {
        if (!lakeCheck.ok) {
          return newProveReport({
            ok: false,
            checks: [lakeCheck],
            audit: null,
            conformance: null,
          }).asyncAndThen((report) => okAsync(report));
        }

        const shouldRunConformance =
          deps?.runOracle !== undefined ||
          existsSync(join(formalDir, CONFORMANCE_MAIN_LEAN)) ||
          existsSync(oracleBinPath);

        return parseExecParams({
          name: 'formal-audit',
          command: auditBinPath,
          args: ['--json'],
          cwd: formalDir,
        })
          .mapErr(newInternalError)
          .asyncAndThen(exec)
          .andThen((rawAuditCheck) =>
            evaluateAuditStep(rawAuditCheck).asyncAndThen(({ check: auditCheck, audit }) => {
              if (!auditCheck.ok) {
                return newProveReport({
                  ok: false,
                  checks: [lakeCheck, auditCheck],
                  audit,
                  conformance: null,
                }).asyncAndThen((report) => okAsync(report));
              }

              if (!shouldRunConformance) {
                return newProveReport({
                  ok: true,
                  checks: [lakeCheck, auditCheck],
                  audit,
                  conformance: null,
                }).asyncAndThen((report) => okAsync(report));
              }

              return evaluateConformanceStep({
                oracleBinPath,
                runOracle,
                now: readNow,
              }).andThen(({ check: conformanceCheck, conformance }) =>
                newProveReport({
                  ok: conformanceCheck.ok,
                  checks: [lakeCheck, auditCheck, conformanceCheck],
                  audit,
                  conformance,
                }).asyncAndThen((report) => okAsync(report)),
              );
            }),
          );
      });
  });
