import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  buildFormalConformanceSuite,
  compareFormalConformanceOutputs,
  evaluateTypeScriptConformanceSuite,
  verifySelfCheckMutations,
} from './formal-conformance.ts';
import type {
  FormalConformanceRunReport,
  FormalEvaluationOutput,
} from './formal-conformance.type.ts';
import { FormalOracleResponseSchema } from './formal-conformance.type.ts';

const ORACLE_BIN_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../formal/.lake/build/bin/keel-formal-oracle',
);

const MAX_ORACLE_BUFFER_BYTES = 64 * 1024 * 1024;

const runLeanOracle = Result.fromThrowable(
  (payload: string): string =>
    execFileSync(ORACLE_BIN_PATH, [], {
      input: payload,
      encoding: 'utf8',
      maxBuffer: MAX_ORACLE_BUFFER_BYTES,
    }),
  (error) =>
    `keel-formal-oracle の実行に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
);

const parseOracleJson = Result.fromThrowable(
  (raw: string): unknown => JSON.parse(raw),
  (error) =>
    `keel-formal-oracle の JSON 解析に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
);

const suite = buildFormalConformanceSuite();

const outcome: Result<FormalConformanceRunReport, string> = runLeanOracle(JSON.stringify(suite))
  .andThen(parseOracleJson)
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
    return ok({
      ok: comparison.ok && mutations.ok,
      totalCases: comparison.totalCases,
      mismatchCount: comparison.mismatchCount,
      mutationsCaught: mutations.mutationsCaught,
      mismatches: comparison.mismatches,
    });
  });

outcome.match(
  (report) => {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = report.ok ? 0 : 1;
  },
  (message) => {
    process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
    process.exitCode = 1;
  },
);
