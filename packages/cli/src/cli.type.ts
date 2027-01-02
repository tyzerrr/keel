import { z } from 'zod';
import { type ProveDeps } from './prove.type.ts';
import { type QaDeps } from './qa.type.ts';
import { type QaSeedDeps } from './qa-seed.type.ts';
import {
  type DirectoryPath,
  DurationMsSchema,
  type ExecRunner,
  type ExitCode,
} from './runner.type.ts';

export const StreamTextSchema = z.string().brand<'StreamText'>();

export type StreamText = z.infer<typeof StreamTextSchema>;

export const CliArgSchema = z.string().brand<'CliArg'>();

export type CliArg = z.infer<typeof CliArgSchema>;

export const QA_LOCK_WAIT_MAX_SECONDS = 86_400;

export const QaLockWaitSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().max(QA_LOCK_WAIT_MAX_SECONDS))
  .transform((seconds) => seconds * 1_000)
  .pipe(DurationMsSchema);

export type CliIo = {
  readonly stdout: (text: StreamText) => void;
  readonly stderr: (text: StreamText) => void;
  readonly setExitCode: (code: ExitCode) => void;
  readonly cwd?: DirectoryPath;
  readonly exec?: ExecRunner;
  readonly prove?: ProveDeps;
  readonly qa?: QaDeps;
  readonly qaSeed?: QaSeedDeps;
};

export const CliCommandNameSchema = z.enum(['keel', 'lint', 'verify', 'featuremap', 'prove', 'qa']);

export type CliCommandName = z.infer<typeof CliCommandNameSchema>;

export const CliFailureSchema = z
  .object({
    kind: z.enum(['InvalidArgument', 'Internal']),
    message: z.string().min(1),
  })
  .strict()
  .readonly();

export type CliFailure = z.infer<typeof CliFailureSchema>;

export const CliErrorReportSchema = z
  .object({
    command: CliCommandNameSchema,
    ok: z.literal(false),
    error: CliFailureSchema,
  })
  .strict()
  .readonly();

export type CliErrorReport = z.infer<typeof CliErrorReportSchema>;
