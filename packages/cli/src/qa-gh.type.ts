import { z } from 'zod';
import type { DirectoryPath, ExecParamsInput, ExecRunner, TimeoutMs } from './runner.type.ts';

export const QaGhCommandSchema = z.enum([
  'api',
  'repo view',
  'release view',
  'release create',
  'release upload',
]);

export type QaGhCommand = z.infer<typeof QaGhCommandSchema>;

export const QaGhIssueCodeSchema = z.enum([
  'gh_unavailable',
  'gh_timed_out',
  'gh_unreachable',
  'gh_unauthenticated',
  'gh_rate_limited',
  'gh_permission_denied',
  'gh_not_found',
  'gh_failed',
  'gh_output_invalid',
]);

export type QaGhIssueCode = z.infer<typeof QaGhIssueCodeSchema>;

export const QaHttpStatusSchema = z.number().int().min(100).max(599).brand<'QaHttpStatus'>();

export type QaHttpStatus = z.infer<typeof QaHttpStatusSchema>;

export type QaGhIssue = {
  readonly code: QaGhIssueCode;
  readonly command: QaGhCommand;
  readonly httpStatus: QaHttpStatus | null;
};

export type QaGhRequest = {
  readonly cwd: DirectoryPath;
  readonly command: QaGhCommand;
  readonly args: ExecParamsInput['args'];
  readonly timeoutMs?: TimeoutMs;
};

export type QaGhDeps = {
  readonly exec: ExecRunner;
};
