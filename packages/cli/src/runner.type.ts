import type { InternalError } from '@keel/runtime';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';

export const CheckNameSchema = z.string().min(1).brand<'CheckName'>();

export type CheckName = z.infer<typeof CheckNameSchema>;

export const CommandNameSchema = z.string().min(1).brand<'CommandName'>();

export type CommandName = z.infer<typeof CommandNameSchema>;

export const ToolBinNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/u)
  .brand<'ToolBinName'>();

export type ToolBinName = z.infer<typeof ToolBinNameSchema>;

export const CommandArgSchema = z.string().brand<'CommandArg'>();

export type CommandArg = z.infer<typeof CommandArgSchema>;

export const DirectoryPathSchema = z.string().min(1).brand<'DirectoryPath'>();

export type DirectoryPath = z.infer<typeof DirectoryPathSchema>;

export const DurationMsSchema = z.number().int().min(0).brand<'DurationMs'>();

export type DurationMs = z.infer<typeof DurationMsSchema>;

export const ExitCodeSchema = z.number().int().min(0).brand<'ExitCode'>();

export type ExitCode = z.infer<typeof ExitCodeSchema>;

export const ProcessOutputSchema = z.string().brand<'ProcessOutput'>();

export type ProcessOutput = z.infer<typeof ProcessOutputSchema>;

export const TimeoutMsSchema = z.number().int().positive().brand<'TimeoutMs'>();

export type TimeoutMs = z.infer<typeof TimeoutMsSchema>;

export const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_]\w*$/)
  .brand<'EnvName'>();

export type EnvName = z.infer<typeof EnvNameSchema>;

export const SkipReasonSchema = z
  .string()
  .regex(/[^\s\p{Cc}]/u)
  .brand<'SkipReason'>();

export type SkipReason = z.infer<typeof SkipReasonSchema>;

export const SkipBasisSchema = z.enum(['keel-itself', 'declared', 'unused']);

export type SkipBasis = z.infer<typeof SkipBasisSchema>;

const SuccessExitCodeSchema = z.literal(0).brand<'ExitCode'>();

const FailureExitCodeSchema = z.number().int().positive().brand<'ExitCode'>();

const checkResultFields = {
  name: CheckNameSchema,
  durationMs: DurationMsSchema,
  stdout: ProcessOutputSchema,
  stderr: ProcessOutputSchema,
};

export const CheckResultSchema = z
  .discriminatedUnion('status', [
    z.object({
      status: z.literal('passed'),
      ok: z.literal(true),
      exitCode: SuccessExitCodeSchema,
      ...checkResultFields,
    }),
    z.object({
      status: z.literal('skipped'),
      ok: z.literal(true),
      skipped: z.literal(true),
      reason: SkipReasonSchema,
      basis: SkipBasisSchema,
      exitCode: SuccessExitCodeSchema,
      ...checkResultFields,
    }),
    z.object({
      status: z.literal('failed'),
      ok: z.literal(false),
      exitCode: FailureExitCodeSchema,
      ...checkResultFields,
    }),
  ])
  .readonly();

export type CheckResult = z.infer<typeof CheckResultSchema>;

export const ExecParamsSchema = z
  .object({
    name: CheckNameSchema,
    command: CommandNameSchema,
    args: z.array(CommandArgSchema).readonly(),
    cwd: DirectoryPathSchema,
    timeoutMs: TimeoutMsSchema.default(300_000),
    passEnv: z.array(EnvNameSchema).readonly().optional(),
  })
  .readonly();

export type ExecParams = z.infer<typeof ExecParamsSchema>;

export type ExecParamsInput = z.input<typeof ExecParamsSchema>;

export type ExecRunner = (params: ExecParams) => ResultAsync<CheckResult, InternalError>;
