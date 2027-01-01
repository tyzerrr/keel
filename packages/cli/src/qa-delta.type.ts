import { z } from 'zod';
import { type QaFilePath, QaFilePathSchema, type QaSha } from './qa.type.ts';
import type { DirectoryPath, ExecRunner } from './runner.type.ts';

export const QaFileModeSchema = z
  .string()
  .regex(/^[0-7]{6}$/)
  .brand<'QaFileMode'>();

export type QaFileMode = z.infer<typeof QaFileModeSchema>;

export const QaChangedFileSchema = z
  .object({
    path: QaFilePathSchema,
    oldMode: QaFileModeSchema,
    newMode: QaFileModeSchema,
  })
  .strict()
  .readonly();

export type QaChangedFile = z.infer<typeof QaChangedFileSchema>;

export type QaCommitComparison =
  | { readonly relation: 'same' }
  | { readonly relation: 'ahead'; readonly changes: readonly QaChangedFile[] }
  | { readonly relation: 'not_descendant' };

export type QaDelta =
  | { readonly kind: 'none' }
  | { readonly kind: 'suite' }
  | { readonly kind: 'other'; readonly reason: 'not_descendant' }
  | {
      readonly kind: 'other';
      readonly reason: 'not_suite_file';
      readonly paths: readonly [QaFilePath, ...QaFilePath[]];
    };

export type QaDeltaRequest = {
  readonly cwd: DirectoryPath;
  readonly prHeadSha: QaSha;
  readonly testedSha: QaSha;
};

export type QaCheckedDelta = Pick<QaDeltaRequest, 'prHeadSha' | 'testedSha'> & {
  readonly delta: QaDelta;
};

export type QaDeltaDeps = {
  readonly exec: ExecRunner;
};

export type QaDeltaIssue = {
  readonly code:
    | 'git_unavailable'
    | 'commits_not_comparable'
    | 'diff_unavailable'
    | 'diff_malformed';
};
