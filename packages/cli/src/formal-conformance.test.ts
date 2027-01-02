import { describe, expect, it } from 'vitest';
import {
  buildFormalConformanceSuite,
  compareFormalConformanceOutputs,
  evaluateTypeScriptConformanceSuite,
  verifySelfCheckMutations,
} from './formal-conformance.ts';
import {
  FormalComparisonReportSchema,
  FormalConformanceSuiteSchema,
  FormalEvaluationOutputSchema,
  FormalMutationReportSchema,
} from './formal-conformance.type.ts';

describe('formal-conformance', () => {
  it('3,000 ケース以上の照合スイートを決定的に生成し 2 回呼んでも完全一致する', () => {
    const first = buildFormalConformanceSuite();
    const second = buildFormalConformanceSuite();

    expect(FormalConformanceSuiteSchema.safeParse(first).success).toBe(true);
    expect(second).toEqual(first);

    const totalCases =
      first.parseMoney.length +
      first.unitPriceAndQuantity.length +
      first.addMoney.length +
      first.multiplyMoney.length +
      first.sumMoney.length +
      first.calcTax.length +
      first.calcTotalWithTax.length +
      first.invoiceTotalWithTax.length +
      first.qaVerdict.length +
      first.openApiAccess.length;

    expect(totalCases).toBeGreaterThanOrEqual(3000);
    expect(first.qaVerdict.length).toBeGreaterThanOrEqual(400);
    expect(first.openApiAccess.length).toBeGreaterThanOrEqual(200);
  });

  it('TypeScript 実装の評価結果が 818/819 件境界・負数 0 方向切捨て・QA 判定・OpenAPI ドリフトの不変条件を満たす', () => {
    const suite = buildFormalConformanceSuite();
    const output = evaluateTypeScriptConformanceSuite(suite);

    expect(FormalEvaluationOutputSchema.safeParse(output).success).toBe(true);
    expect(output.constants).toEqual({
      maxSafeYen: '9007199254740991',
      minSafeYen: '-9007199254740991',
      maxUnitPrice: '99999999',
      maxLineQuantity: '99999',
      defaultTaxRatePercent: '10',
    });

    expect(output.multiplyMoney[0]).toBe('-1');
    expect(output.calcTax[0]).toBe('9');
    expect(output.invoiceTotalWithTax[0]).toEqual({ subtotal: '0', tax: '0', total: '0' });
    expect(output.invoiceTotalWithTax[1]).toEqual({
      subtotal: '8179918118200818',
      tax: '817991811820081',
      total: '8997909930020899',
    });
    expect(output.invoiceTotalWithTax[2]).toBeNull();
    expect(output.sumMoney[6]).toBeNull();
    expect(output.sumMoney[7]).toBeNull();
    expect(output.qaVerdict).toContain('passed');
    expect(output.qaVerdict).toContain('passed_with_pending');
    expect(output.qaVerdict).toContain('failed');
    expect(output.qaVerdict).toContain('guard_violation');
    expect(output.qaVerdict).toContain('not_run');
    expect(output.openApiAccess).toContain('ok');
    expect(output.openApiAccess).toContain('roleMismatch');
    expect(output.openApiAccess).toContain('invalidAccess');
  });

  it('完全一致時は ok=true・mismatches=[] を返し、6 種すべての意図的変異を漏れなく検出する', () => {
    const suite = buildFormalConformanceSuite();
    const output = evaluateTypeScriptConformanceSuite(suite);

    const comparison = compareFormalConformanceOutputs({
      leanOutput: output,
      tsOutput: output,
    });
    expect(FormalComparisonReportSchema.safeParse(comparison).success).toBe(true);
    expect(comparison.ok).toBe(true);
    expect(comparison.mismatchCount).toBe(0);
    expect(comparison.mismatches).toEqual([]);
    expect(comparison.totalCases).toBeGreaterThanOrEqual(3000);

    const mutationReport = verifySelfCheckMutations(output);
    expect(FormalMutationReportSchema.safeParse(mutationReport).success).toBe(true);
    expect(mutationReport.ok).toBe(true);
    expect(mutationReport.totalMutations).toBe(6);
    expect(mutationReport.mutationsCaught).toBe(6);
    expect(mutationReport.results.map((item) => item.caught)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });
});
