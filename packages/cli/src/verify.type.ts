import type { InternalError, InvalidArgumentError, NotFoundError } from '@keel/runtime';
import { z } from 'zod';
import { CheckResultSchema, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';

export const ScriptCommandSchema = z.string().min(1).brand<'ScriptCommand'>();

export type ScriptCommand = z.infer<typeof ScriptCommandSchema>;

export const PackageJsonScriptsSchema = z
  .object({
    scripts: z.record(z.string(), ScriptCommandSchema).readonly().optional(),
  })
  .readonly();

export type PackageJsonScripts = z.infer<typeof PackageJsonScriptsSchema>;

export const VerifyOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
  })
  .readonly();

export type VerifyOptions = z.infer<typeof VerifyOptionsSchema>;

export const VerifyReportSchema = z
  .object({
    command: z.literal('verify'),
    ok: z.boolean(),
    checks: z.array(CheckResultSchema).readonly(),
  })
  .readonly();

export type VerifyReport = z.infer<typeof VerifyReportSchema>;

const FlakeLockNodeSchema = z.object({}).passthrough().readonly();

export const FlakeLockSchema = z
  .object({
    version: z.number().int().positive().safe(),
    root: z.string().min(1),
    nodes: z.record(z.string(), FlakeLockNodeSchema).readonly(),
  })
  .readonly()
  .refine((lock) => Object.hasOwn(lock.nodes, lock.root), {
    message: 'flake.lock の nodes に root ノードが存在しません',
    path: ['root'],
  });

export type FlakeLock = z.infer<typeof FlakeLockSchema>;

export type VerifyDeps = {
  readonly exec?: ExecRunner;
};

export type PackageScriptsError = InternalError | InvalidArgumentError | NotFoundError;

export type VerifyError = InvalidArgumentError | InternalError;
