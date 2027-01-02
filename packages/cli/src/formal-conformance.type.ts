import { z } from 'zod';
import { QaReportVerdictSchema } from './qa-report.type.ts';

export const DecimalIntStringSchema = z
  .string()
  .regex(/^-?\d+$/)
  .brand<'DecimalIntString'>();

export type DecimalIntString = z.infer<typeof DecimalIntStringSchema>;

export const FormalNonNegIntSchema = z.number().int().min(0).brand<'FormalNonNegInt'>();

export type FormalNonNegInt = z.infer<typeof FormalNonNegIntSchema>;

export const FormalRoleStringSchema = z.string().brand<'FormalRoleString'>();

export type FormalRoleString = z.infer<typeof FormalRoleStringSchema>;

export const FormalCategoryNameSchema = z.enum([
  'constants',
  'parseMoney',
  'unitPriceAndQuantity',
  'addMoney',
  'multiplyMoney',
  'sumMoney',
  'calcTax',
  'calcTotalWithTax',
  'invoiceTotalWithTax',
  'qaVerdict',
  'openApiAccess',
  'pagination',
  'httpErrorMapping',
]);

export type FormalCategoryName = z.infer<typeof FormalCategoryNameSchema>;

export const FormalSerializedValueSchema = z.string().brand<'FormalSerializedValue'>();

export type FormalSerializedValue = z.infer<typeof FormalSerializedValueSchema>;

export const FormalErrorMessageSchema = z.string().min(1).brand<'FormalErrorMessage'>();

export type FormalErrorMessage = z.infer<typeof FormalErrorMessageSchema>;

export const FormalMutationIdSchema = z.enum([
  'constant_max_unit_price',
  'negative_trunc_floor',
  'tax_half_up_round',
  'ignore_819_overflow',
  'qa_pending_as_passed',
  'openapi_empty_as_ok',
  'pagination_zero_total_one_page',
  'pagination_offset_off_by_one',
  'http_error_internal_retryable',
  'http_error_aborted_not_retryable',
]);

export type FormalMutationId = z.infer<typeof FormalMutationIdSchema>;

export const OpenApiAccessResultSchema = z.enum(['ok', 'roleMismatch', 'invalidAccess']);

export type OpenApiAccessResult = z.infer<typeof OpenApiAccessResultSchema>;

export const QaVerdictCategoryInputSchema = z.enum([
  'ok',
  'check_failed',
  'usage_error',
  'infra_error',
  'app_setup_error',
  'lock_unavailable',
  'guard_violation',
  'interrupted',
]);

export type QaVerdictCategoryInput = z.infer<typeof QaVerdictCategoryInputSchema>;

export const UnitPriceAndQuantityCaseSchema = z
  .object({
    unitPrice: DecimalIntStringSchema,
    lineQuantity: DecimalIntStringSchema,
  })
  .strict()
  .readonly();

export type UnitPriceAndQuantityCase = z.infer<typeof UnitPriceAndQuantityCaseSchema>;

export const AddMoneyCaseSchema = z
  .object({
    a: DecimalIntStringSchema,
    b: DecimalIntStringSchema,
  })
  .strict()
  .readonly();

export type AddMoneyCase = z.infer<typeof AddMoneyCaseSchema>;

export const MultiplyMoneyCaseSchema = z
  .object({
    amount: DecimalIntStringSchema,
    digits: DecimalIntStringSchema,
    scale: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type MultiplyMoneyCase = z.infer<typeof MultiplyMoneyCaseSchema>;

export const CalcTaxCaseSchema = z
  .object({
    subtotal: DecimalIntStringSchema,
    rateDigits: DecimalIntStringSchema,
    rateScale: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type CalcTaxCase = z.infer<typeof CalcTaxCaseSchema>;

export const InvoiceLineInputSchema = z
  .object({
    unitPrice: DecimalIntStringSchema,
    quantity: DecimalIntStringSchema,
  })
  .strict()
  .readonly();

export type InvoiceLineInput = z.infer<typeof InvoiceLineInputSchema>;

export const InvoiceTotalWithTaxCaseSchema = z
  .object({
    lines: z.array(InvoiceLineInputSchema).readonly(),
    rateDigits: FormalNonNegIntSchema,
    rateScale: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type InvoiceTotalWithTaxCase = z.infer<typeof InvoiceTotalWithTaxCaseSchema>;

export const QaCoverageInputSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        status: z.literal('unavailable'),
      })
      .strict(),
    z
      .object({
        status: z.literal('evaluated'),
        total: FormalNonNegIntSchema,
        untestedCount: FormalNonNegIntSchema,
        unreadableCount: FormalNonNegIntSchema,
      })
      .strict(),
  ])
  .readonly();

export type QaCoverageInput = z.infer<typeof QaCoverageInputSchema>;

export const QaVerdictCaseSchema = z
  .object({
    ok: z.boolean(),
    category: QaVerdictCategoryInputSchema,
    pendingCount: FormalNonNegIntSchema,
    coverage: QaCoverageInputSchema,
  })
  .strict()
  .readonly();

export type QaVerdictCase = z.infer<typeof QaVerdictCaseSchema>;

export const OpenApiAccessInputSchema = z.union([
  z.literal('public'),
  z.array(FormalRoleStringSchema).readonly(),
]);

export type OpenApiAccessInput = z.infer<typeof OpenApiAccessInputSchema>;

export const OpenApiAccessCaseSchema = z
  .object({
    openApi: OpenApiAccessInputSchema,
    featureMapRoles: z.array(FormalRoleStringSchema).readonly(),
  })
  .strict()
  .readonly();

export type OpenApiAccessCase = z.infer<typeof OpenApiAccessCaseSchema>;

export const FormalAppErrorKindSchema = z.enum([
  'InvalidArgument',
  'FailedPrecondition',
  'Unauthenticated',
  'PermissionDenied',
  'NotFound',
  'AlreadyExists',
  'StateConflict',
  'Aborted',
  'Internal',
  'Unavailable',
]);

export type FormalAppErrorKind = z.infer<typeof FormalAppErrorKindSchema>;

export const PaginationCaseSchema = z
  .object({
    page: DecimalIntStringSchema,
    limit: DecimalIntStringSchema,
    total: DecimalIntStringSchema,
    listLen: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type PaginationCase = z.infer<typeof PaginationCaseSchema>;

export const PaginationResultSchema = z
  .object({
    page: DecimalIntStringSchema,
    limit: DecimalIntStringSchema,
    offset: DecimalIntStringSchema,
    totalPages: DecimalIntStringSchema.nullable(),
    slice: z.array(FormalNonNegIntSchema).readonly(),
  })
  .strict()
  .readonly();

export type PaginationResult = z.infer<typeof PaginationResultSchema>;

export const HttpErrorMappingResultSchema = z
  .object({
    status: FormalNonNegIntSchema,
    retryable: z.boolean(),
    masksMessage: z.boolean(),
  })
  .strict()
  .readonly();

export type HttpErrorMappingResult = z.infer<typeof HttpErrorMappingResultSchema>;

export const FormalConformanceSuiteSchema = z
  .object({
    parseMoney: z.array(DecimalIntStringSchema).readonly(),
    unitPriceAndQuantity: z.array(UnitPriceAndQuantityCaseSchema).readonly(),
    addMoney: z.array(AddMoneyCaseSchema).readonly(),
    multiplyMoney: z.array(MultiplyMoneyCaseSchema).readonly(),
    sumMoney: z.array(z.array(DecimalIntStringSchema).readonly()).readonly(),
    calcTax: z.array(CalcTaxCaseSchema).readonly(),
    calcTotalWithTax: z.array(CalcTaxCaseSchema).readonly(),
    invoiceTotalWithTax: z.array(InvoiceTotalWithTaxCaseSchema).readonly(),
    qaVerdict: z.array(QaVerdictCaseSchema).readonly(),
    openApiAccess: z.array(OpenApiAccessCaseSchema).readonly(),
    pagination: z.array(PaginationCaseSchema).readonly(),
    httpErrorMapping: z.array(FormalAppErrorKindSchema).readonly(),
  })
  .strict()
  .readonly();

export type FormalConformanceSuite = z.infer<typeof FormalConformanceSuiteSchema>;

export const FormalConstantsSchema = z
  .object({
    maxSafeYen: DecimalIntStringSchema,
    minSafeYen: DecimalIntStringSchema,
    maxUnitPrice: DecimalIntStringSchema,
    maxLineQuantity: DecimalIntStringSchema,
    defaultTaxRatePercent: DecimalIntStringSchema,
  })
  .strict()
  .readonly();

export type FormalConstants = z.infer<typeof FormalConstantsSchema>;

export const FormalTaxBreakdownOutputSchema = z
  .object({
    subtotal: DecimalIntStringSchema,
    tax: DecimalIntStringSchema,
    total: DecimalIntStringSchema,
  })
  .strict()
  .readonly();

export type FormalTaxBreakdownOutput = z.infer<typeof FormalTaxBreakdownOutputSchema>;

const formalEvaluationOutputFields = {
  constants: FormalConstantsSchema,
  parseMoney: z.array(DecimalIntStringSchema.nullable()).readonly(),
  unitPriceAndQuantity: z.array(DecimalIntStringSchema.nullable()).readonly(),
  addMoney: z.array(DecimalIntStringSchema.nullable()).readonly(),
  multiplyMoney: z.array(DecimalIntStringSchema.nullable()).readonly(),
  sumMoney: z.array(DecimalIntStringSchema.nullable()).readonly(),
  calcTax: z.array(DecimalIntStringSchema.nullable()).readonly(),
  calcTotalWithTax: z.array(FormalTaxBreakdownOutputSchema.nullable()).readonly(),
  invoiceTotalWithTax: z.array(FormalTaxBreakdownOutputSchema.nullable()).readonly(),
  qaVerdict: z.array(QaReportVerdictSchema).readonly(),
  openApiAccess: z.array(OpenApiAccessResultSchema).readonly(),
  pagination: z.array(PaginationResultSchema.nullable()).readonly(),
  httpErrorMapping: z.array(HttpErrorMappingResultSchema).readonly(),
};

export const FormalEvaluationOutputSchema = z
  .object(formalEvaluationOutputFields)
  .strict()
  .readonly();

export type FormalEvaluationOutput = z.infer<typeof FormalEvaluationOutputSchema>;

export const FormalOracleResponseSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        ...formalEvaluationOutputFields,
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: FormalErrorMessageSchema,
      })
      .strict(),
  ])
  .readonly();

export type FormalOracleResponse = z.infer<typeof FormalOracleResponseSchema>;

export const FormalMismatchSchema = z
  .object({
    category: FormalCategoryNameSchema,
    index: FormalNonNegIntSchema,
    expected: FormalSerializedValueSchema,
    actual: FormalSerializedValueSchema,
  })
  .strict()
  .readonly();

export type FormalMismatch = z.infer<typeof FormalMismatchSchema>;

export const FormalComparisonReportSchema = z
  .object({
    ok: z.boolean(),
    totalCases: FormalNonNegIntSchema,
    mismatchCount: FormalNonNegIntSchema,
    mismatches: z.array(FormalMismatchSchema).readonly(),
  })
  .strict()
  .readonly();

export type FormalComparisonReport = z.infer<typeof FormalComparisonReportSchema>;

export const FormalMutationCheckResultSchema = z
  .object({
    id: FormalMutationIdSchema,
    category: FormalCategoryNameSchema,
    caught: z.boolean(),
    mismatchCount: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type FormalMutationCheckResult = z.infer<typeof FormalMutationCheckResultSchema>;

export const FormalMutationReportSchema = z
  .object({
    ok: z.boolean(),
    totalMutations: FormalNonNegIntSchema,
    mutationsCaught: FormalNonNegIntSchema,
    results: z.array(FormalMutationCheckResultSchema).readonly(),
  })
  .strict()
  .readonly();

export type FormalMutationReport = z.infer<typeof FormalMutationReportSchema>;

export const FormalConformanceRunReportSchema = z
  .object({
    ok: z.boolean(),
    totalCases: FormalNonNegIntSchema,
    mismatchCount: FormalNonNegIntSchema,
    mutationsCaught: FormalNonNegIntSchema,
    mismatches: z.array(FormalMismatchSchema).readonly(),
  })
  .strict()
  .readonly();

export type FormalConformanceRunReport = z.infer<typeof FormalConformanceRunReportSchema>;

export const FormalCompareInputSchema = z
  .object({
    leanOutput: FormalEvaluationOutputSchema,
    tsOutput: FormalEvaluationOutputSchema,
  })
  .strict()
  .readonly();

export type FormalCompareInput = z.infer<typeof FormalCompareInputSchema>;

export const FormalPrngStepSchema = z
  .object({
    state: FormalNonNegIntSchema,
    value: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type FormalPrngStep = z.infer<typeof FormalPrngStepSchema>;

export const FormalIdempotencyStepOutcomeSchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('acquired'),
        fencingToken: FormalNonNegIntSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal('replay'),
        status: FormalNonNegIntSchema,
        body: z.string(),
      })
      .strict(),
    z.object({ kind: z.literal('conflict') }).strict(),
    z.object({ kind: z.literal('inProgress') }).strict(),
    z.object({ kind: z.literal('settled') }).strict(),
    z.object({ kind: z.literal('leaseLost') }).strict(),
    z.object({ kind: z.literal('tenantMismatch') }).strict(),
  ])
  .readonly();

export type FormalIdempotencyStepOutcome = z.infer<typeof FormalIdempotencyStepOutcomeSchema>;

export const FormalProtectedRouteGateResultSchema = z
  .object({
    ok: z.boolean(),
    status: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type FormalProtectedRouteGateResult = z.infer<typeof FormalProtectedRouteGateResultSchema>;

export const FormalScopedRepoRowResultSchema = z
  .object({
    id: FormalNonNegIntSchema,
    tenant: FormalNonNegIntSchema,
    payload: FormalNonNegIntSchema,
    version: FormalNonNegIntSchema,
  })
  .strict()
  .readonly();

export type FormalScopedRepoRowResult = z.infer<typeof FormalScopedRepoRowResultSchema>;

export const FormalExtendedOracleResponseSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        ...formalEvaluationOutputFields,
        idempotencyTrace: z
          .array(z.array(FormalIdempotencyStepOutcomeSchema).readonly())
          .readonly()
          .optional(),
        canonicalPath: z.array(z.boolean()).readonly().optional(),
        protectedRouteGate: z.array(FormalProtectedRouteGateResultSchema).readonly().optional(),
        scopedRepoTrace: z
          .array(z.array(FormalScopedRepoRowResultSchema.nullable()).readonly())
          .readonly()
          .optional(),
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: FormalErrorMessageSchema,
      })
      .strict(),
  ])
  .readonly();

export type FormalExtendedOracleResponse = z.infer<typeof FormalExtendedOracleResponseSchema>;
