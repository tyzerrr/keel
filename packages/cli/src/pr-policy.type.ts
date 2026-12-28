import { z } from 'zod';

export const PrTitleSchema = z.string().brand<'PrTitle'>();
export type PrTitle = z.infer<typeof PrTitleSchema>;

export const PrBodySchema = z.string().brand<'PrBody'>();
export type PrBody = z.infer<typeof PrBodySchema>;

export const RepoFilePathSchema = z.string().min(1).brand<'RepoFilePath'>();
export type RepoFilePath = z.infer<typeof RepoFilePathSchema>;

export const GitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/)
  .brand<'GitSha'>();
export type GitSha = z.infer<typeof GitShaSchema>;

export const GitFileStatusSchema = z.enum(['A', 'M', 'D', 'R', 'C', 'T']);
export type GitFileStatus = z.infer<typeof GitFileStatusSchema>;

export const PrChangedFileSchema = z
  .object({
    path: RepoFilePathSchema,
    status: GitFileStatusSchema,
  })
  .strict()
  .readonly();
export type PrChangedFile = z.infer<typeof PrChangedFileSchema>;

export const PrPolicyInputSchema = z
  .object({
    title: PrTitleSchema,
    body: PrBodySchema,
    files: z.array(PrChangedFileSchema).readonly(),
  })
  .strict()
  .readonly();
export type PrPolicyInput = z.infer<typeof PrPolicyInputSchema>;

export const PrPolicyViolationCodeSchema = z.enum([
  'INVALID_TITLE',
  'INVALID_BODY',
  'TOO_MANY_FILES',
  'LOCKFILE_NOT_ISOLATED',
  'MISSING_TEST_FILE',
]);
export type PrPolicyViolationCode = z.infer<typeof PrPolicyViolationCodeSchema>;

export const PrPolicyViolationMessageSchema = z.string().min(1).brand<'PrPolicyViolationMessage'>();
export type PrPolicyViolationMessage = z.infer<typeof PrPolicyViolationMessageSchema>;

export const PrPolicyViolationSchema = z
  .object({
    code: PrPolicyViolationCodeSchema,
    message: PrPolicyViolationMessageSchema,
  })
  .strict()
  .readonly();
export type PrPolicyViolation = z.infer<typeof PrPolicyViolationSchema>;

export const PrPolicyReportSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        violations: z.array(PrPolicyViolationSchema).max(0).readonly(),
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        violations: z.array(PrPolicyViolationSchema).min(1).readonly(),
      })
      .strict(),
  ])
  .readonly();
export type PrPolicyReport = z.infer<typeof PrPolicyReportSchema>;

export const PrPolicyErrorSchema = z
  .object({
    kind: z.literal('InvalidArgument'),
    message: z.string().min(1),
  })
  .strict()
  .readonly();
export type PrPolicyError = z.infer<typeof PrPolicyErrorSchema>;

export const GitHubPullRequestEventPayloadSchema = z
  .object({
    pull_request: z
      .object({
        title: PrTitleSchema,
        body: PrBodySchema.nullable().optional(),
        base: z
          .object({
            sha: GitShaSchema,
          })
          .readonly(),
      })
      .readonly(),
  })
  .readonly();
export type GitHubPullRequestEventPayload = z.infer<typeof GitHubPullRequestEventPayloadSchema>;

export const GitHubPullRequestEventSchema = z
  .object({
    title: PrTitleSchema,
    body: PrBodySchema,
    baseSha: GitShaSchema,
  })
  .strict()
  .readonly();
export type GitHubPullRequestEvent = z.infer<typeof GitHubPullRequestEventSchema>;
