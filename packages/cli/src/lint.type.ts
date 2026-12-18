import { z } from 'zod';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecRunner,
} from './runner.type.js';

export const LintOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
    fix: z.boolean().optional(),
  })
  .readonly();

export type LintOptions = z.infer<typeof LintOptionsSchema>;

export const LintReportSchema = z
  .object({
    command: z.literal('lint'),
    ok: z.boolean(),
    cwd: DirectoryPathSchema,
    checks: z.array(CheckResultSchema).readonly(),
  })
  .readonly();

export type LintReport = z.infer<typeof LintReportSchema>;

export type LintDeps = {
  readonly exec?: ExecRunner;
};
