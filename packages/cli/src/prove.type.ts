import type { InternalError, InvalidArgumentError } from '@keel/runtime';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import {
  FormalConformanceRunReportSchema,
  FormalNonNegIntSchema,
} from './formal-conformance.type.ts';
import { CheckResultSchema, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';

export const FormalDeclNameSchema = z.string().min(1).brand<'FormalDeclName'>();

export type FormalDeclName = z.infer<typeof FormalDeclNameSchema>;

export const FormalAxiomNameSchema = z.string().min(1).brand<'FormalAxiomName'>();

export type FormalAxiomName = z.infer<typeof FormalAxiomNameSchema>;

export const FormalForbiddenReasonSchema = z.string().min(1).brand<'FormalForbiddenReason'>();

export type FormalForbiddenReason = z.infer<typeof FormalForbiddenReasonSchema>;

export const FormalLeanFilePathSchema = z.string().min(1).brand<'FormalLeanFilePath'>();

export type FormalLeanFilePath = z.infer<typeof FormalLeanFilePathSchema>;

export const FormalAuditAxiomViolationSchema = z
  .object({
    decl: FormalDeclNameSchema,
    axiom: FormalAxiomNameSchema,
  })
  .strict()
  .readonly();

export type FormalAuditAxiomViolation = z.infer<typeof FormalAuditAxiomViolationSchema>;

export const FormalAuditForbiddenViolationSchema = z
  .object({
    decl: FormalDeclNameSchema,
    reason: FormalForbiddenReasonSchema,
  })
  .strict()
  .readonly();

export type FormalAuditForbiddenViolation = z.infer<typeof FormalAuditForbiddenViolationSchema>;

export const FormalAuditSummarySchema = z
  .object({
    ok: z.boolean(),
    requiredTheorems: FormalNonNegIntSchema,
    verifiedTheorems: FormalNonNegIntSchema,
    checkedKeelDecls: FormalNonNegIntSchema,
    approvedAxioms: z.array(FormalAxiomNameSchema).readonly(),
    duplicateRequiredTheorems: z.array(FormalDeclNameSchema).readonly(),
    missingTheorems: z.array(FormalDeclNameSchema).readonly(),
    nonTheoremDecls: z.array(FormalDeclNameSchema).readonly(),
    unapprovedAxioms: z.array(FormalAuditAxiomViolationSchema).readonly(),
    forbiddenDecls: z.array(FormalAuditForbiddenViolationSchema).readonly(),
    unimportedFiles: z.array(FormalLeanFilePathSchema).readonly(),
  })
  .strict()
  .readonly();

export type FormalAuditSummary = z.infer<typeof FormalAuditSummarySchema>;

export const FormalConformanceSummarySchema = FormalConformanceRunReportSchema;

export type FormalConformanceSummary = z.infer<typeof FormalConformanceSummarySchema>;

export const ProveOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
  })
  .strict()
  .readonly();

export type ProveOptions = z.infer<typeof ProveOptionsSchema>;

export const ProveReportSchema = z
  .object({
    command: z.literal('prove'),
    ok: z.boolean(),
    checks: z.array(CheckResultSchema).readonly(),
    audit: FormalAuditSummarySchema.nullable(),
    conformance: FormalConformanceSummarySchema.nullable(),
  })
  .strict()
  .readonly();

export type ProveReport = z.infer<typeof ProveReportSchema>;

export const FormalOracleBinPathSchema = z.string().min(1).brand<'FormalOracleBinPath'>();

export type FormalOracleBinPath = z.infer<typeof FormalOracleBinPathSchema>;

export const FormalOraclePayloadSchema = z.string().min(1).brand<'FormalOraclePayload'>();

export type FormalOraclePayload = z.infer<typeof FormalOraclePayloadSchema>;

export const ProveOracleRequestSchema = z
  .object({
    oracleBinPath: FormalOracleBinPathSchema,
    payload: FormalOraclePayloadSchema,
  })
  .strict()
  .readonly();

export type ProveOracleRequest = z.infer<typeof ProveOracleRequestSchema>;

export type ProveOracleRunner = (request: ProveOracleRequest) => ResultAsync<string, InternalError>;

export type ProveNow = () => number;

export type ProveDeps = {
  readonly exec?: ExecRunner;
  readonly runOracle?: ProveOracleRunner;
  readonly now?: ProveNow;
};

export type ProveError = InvalidArgumentError | InternalError;
