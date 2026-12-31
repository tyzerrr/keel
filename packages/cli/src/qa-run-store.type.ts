import { z } from 'zod';
import {
  type QaRunArgs,
  type QaRunDeps,
  type QaRunId,
  QaRunIdSchema,
  QaShaSchema,
} from './qa.type.ts';
import { QaGitShaSchema, type QaGitState } from './qa-env.type.ts';
import type { DirectoryPath, ExecRunner } from './runner.type.ts';

const REPO_SEGMENT_MAX_LENGTH = 128;

export const QaRepoSegmentSchema = z
  .string()
  .max(REPO_SEGMENT_MAX_LENGTH)
  .regex(/^(?!\.{1,2}$)[a-z0-9._-]+$/)
  .brand<'QaRepoSegment'>();

export type QaRepoSegment = z.infer<typeof QaRepoSegmentSchema>;

export const QaRepoKeySchema = z
  .string()
  .refine((key) => {
    const segments = key.split('/');
    return (
      segments.length === (segments[0] === 'local' ? 2 : 3) &&
      segments.every((segment) => QaRepoSegmentSchema.safeParse(segment).success)
    );
  }, '<host>/<owner>/<name> か local/<name> の形にしてください')
  .brand<'QaRepoKey'>();

export type QaRepoKey = z.infer<typeof QaRepoKeySchema>;

export const QaProjectPathSchema = z
  .string()
  .min(1)
  .refine(
    (path) => !path.startsWith('/') && !path.split('/').includes('..'),
    'リポジトリのルートからの相対パスにしてください',
  )
  .brand<'QaProjectPath'>();

export type QaProjectPath = z.infer<typeof QaProjectPathSchema>;

export const QaStartedAtSchema = z.string().datetime().brand<'QaStartedAt'>();

export type QaStartedAt = z.infer<typeof QaStartedAtSchema>;

export const QaRunStartSchema = z
  .object({
    schema: z.literal('keel.qa.start/v1'),
    runId: QaRunIdSchema,
    startedAt: QaStartedAtSchema,
    headSha: QaGitShaSchema.nullable(),
    dirty: z.boolean(),
    qaSha: QaShaSchema.nullable(),
    spec: z.string().min(1).nullable(),
    grep: z.string().min(1).nullable(),
    projectPath: QaProjectPathSchema,
  })
  .strict()
  .readonly();

export type QaRunStart = z.infer<typeof QaRunStartSchema>;

export const QaRemoteListingSchema = z.string().brand<'QaRemoteListing'>();

export type QaRemoteListing = z.infer<typeof QaRemoteListingSchema>;

export type QaRepoSource = {
  readonly remoteListing: QaRemoteListing;
  readonly identityDir: DirectoryPath;
};

export const QaGitCommonDirSchema = z.string().min(1).brand<'QaGitCommonDir'>();

export type QaGitCommonDir = z.infer<typeof QaGitCommonDirSchema>;

export const QaGitLocationSchema = z
  .object({
    commonDir: QaGitCommonDirSchema,
    projectPath: QaProjectPathSchema,
  })
  .strict()
  .readonly();

export type QaGitLocation = z.infer<typeof QaGitLocationSchema>;

export type QaRunDirRequest = {
  readonly args: QaRunArgs;
  readonly runId: QaRunId;
  readonly git: QaGitState;
};

export type QaRunStoreDeps = Pick<QaRunDeps, 'now' | 'env' | 'homeDir'> & {
  readonly exec: ExecRunner;
};
